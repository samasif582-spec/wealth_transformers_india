import { ConflictException, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

@Injectable()
export class SettingsService implements OnModuleInit {
  private readonly logger = new Logger(SettingsService.name);
  private readonly cache = new Map<string, unknown>();
  private readonly versions = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.loadAllSettings();
    } catch {
      this.logger.warn('Could not load application settings on init (DB may not be ready yet)');
    }
  }

  async loadAllSettings(): Promise<void> {
    const settings = await this.prisma.applicationSetting.findMany();
    for (const setting of settings) {
      this.cache.set(setting.key, setting.value);
      this.versions.set(setting.key, setting.version);
    }
    this.logger.log(`✅ Loaded ${settings.length} application settings into memory cache`);
  }

  async getAll() {
    return this.prisma.applicationSetting.findMany({
      orderBy: { key: 'asc' },
    });
  }

  get<T>(key: string): T | undefined {
    return this.cache.get(key) as T | undefined;
  }

  getVersion(key: string): number {
    return this.versions.get(key) ?? 1;
  }

  getMetaPricing(): {
    utilityInr: number;
    marketingInr: number;
    authenticationInr: number;
    serviceInr: number;
    gstRatePercent: number;
  } {
    const pricingList = this.get<Array<{ category: string; rate_inr: number }>>('meta_pricing') || [];
    const findRate = (cat: string, fallback: number) => {
      const found = pricingList.find((p) => p.category?.toUpperCase() === cat);
      return typeof found?.rate_inr === 'number' ? found.rate_inr : fallback;
    };
    const gstFraction = this.get<number>('gst_rate');
    const gstRatePercent =
      typeof gstFraction === 'number'
        ? gstFraction <= 1
          ? Math.round(gstFraction * 100)
          : gstFraction
        : 18;
    return {
      utilityInr: findRate('UTILITY', 0.1258),
      marketingInr: findRate('MARKETING', 0.7854),
      authenticationInr: findRate('AUTHENTICATION', 0.1258),
      serviceInr: findRate('SERVICE', 0),
      gstRatePercent,
    };
  }

  async update(key: string, value: any, actorId?: string, expectedVersion?: number) {
    const existing = await this.prisma.applicationSetting.findUnique({ where: { key } });

    let updated;
    if (expectedVersion !== undefined) {
      if (!existing) {
        if (expectedVersion !== 1) {
          throw new ConflictException(
            'Record was modified by another operator. Reload and retry.',
          );
        }
        try {
          updated = await this.prisma.applicationSetting.create({
            data: {
              key,
              value,
              version: 2,
              ...(actorId ? { updatedByUserId: actorId } : {}),
            },
          });
        } catch (err: any) {
          if (err?.code === 'P2002') {
            throw new ConflictException(
              'Record was modified by another operator. Reload and retry.',
            );
          }
          throw err;
        }
      } else {
        const result = await this.prisma.applicationSetting.updateMany({
          where: { key, version: expectedVersion },
          data: {
            value,
            updatedAt: new Date(),
            ...(actorId ? { updatedByUserId: actorId } : {}),
            version: { increment: 1 },
          },
        });
        if (result.count === 0) {
          throw new ConflictException(
            'Record was modified by another operator. Reload and retry.',
          );
        }
        updated = (await this.prisma.applicationSetting.findUnique({ where: { key } }))!;
      }
    } else {
      updated = await this.prisma.applicationSetting.upsert({
        where: { key },
        create: {
          key,
          value,
          version: 1,
          ...(actorId ? { updatedByUserId: actorId } : {}),
        },
        update: {
          value,
          updatedAt: new Date(),
          ...(actorId ? { updatedByUserId: actorId } : {}),
          version: { increment: 1 },
        },
      });
    }

    this.cache.set(key, value);
    this.versions.set(key, updated.version);

    await this.auditService.log({
      actorId,
      actionType: 'UPDATE',
      resourceType: 'ApplicationSetting',
      resourceId: key,
      beforeState: existing ? { value: existing.value, version: existing.version } : undefined,
      afterState: { value, version: updated.version },
    });

    return updated;
  }
}
