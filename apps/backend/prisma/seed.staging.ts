import {
  PrismaClient,
  UserRole,
  AccountStatus,
  CategoryTier,
  ConsentStatus,
  ConsentSource,
  TemplateCategory,
  TemplateStatus,
  QualityRating,
} from '@prisma/client';
import { hashPassword } from '../src/crypto/password-hash';

const prisma = new PrismaClient();

const STAGING_PASSWORD = process.env.STAGING_SEED_PASSWORD || 'StagingPass!2026';

interface StagingUserSeed {
  email: string;
  fullName: string;
  role: UserRole;
}

const STAGING_USERS: StagingUserSeed[] = [
  {
    email: 'staging.superadmin@example.com',
    fullName: 'Staging Super Admin',
    role: UserRole.Super_Admin,
  },
  {
    email: 'staging.admin@example.com',
    fullName: 'Staging Operations Admin',
    role: UserRole.Admin,
  },
];

interface StagingClientSeed {
  fullName: string;
  whatsappNumber: string;
  email: string;
  categoryTier: CategoryTier;
  communicationConsent: ConsentStatus;
  preferredLanguage: string;
}

const STAGING_CLIENTS: StagingClientSeed[] = [
  {
    fullName: 'Staging Client 1',
    whatsappNumber: '+919900000001',
    email: 'staging.client1@example.com',
    categoryTier: CategoryTier.HNI,
    communicationConsent: ConsentStatus.OPTED_IN,
    preferredLanguage: 'en',
  },
  {
    fullName: 'Staging Client 2',
    whatsappNumber: '+919900000002',
    email: 'staging.client2@example.com',
    categoryTier: CategoryTier.CORPORATE,
    communicationConsent: ConsentStatus.OPTED_IN,
    preferredLanguage: 'en',
  },
  {
    fullName: 'Staging Client 3',
    whatsappNumber: '+919900000003',
    email: 'staging.client3@example.com',
    categoryTier: CategoryTier.RETAIL,
    communicationConsent: ConsentStatus.OPTED_OUT,
    preferredLanguage: 'en',
  },
  {
    fullName: 'Staging Client 4',
    whatsappNumber: '+919900000004',
    email: 'staging.client4@example.com',
    categoryTier: CategoryTier.PROSPECT,
    communicationConsent: ConsentStatus.PENDING,
    preferredLanguage: 'en',
  },
  {
    fullName: 'Staging Client 5',
    whatsappNumber: '+919900000005',
    email: 'staging.client5@example.com',
    categoryTier: CategoryTier.RETAIL,
    communicationConsent: ConsentStatus.OPTED_IN,
    preferredLanguage: 'en',
  },
];

interface StagingTemplateSeed {
  name: string;
  category: TemplateCategory;
  metaTemplateId: string;
  bodyText: string;
  footerText: string;
  variableSchema: Record<string, string>;
}

const STAGING_TEMPLATES: StagingTemplateSeed[] = [
  {
    name: 'staging_welcome_utility',
    category: TemplateCategory.UTILITY,
    metaTemplateId: 'meta_staging_welcome_utility_v1',
    bodyText:
      'Hello {{1}}, your staging account onboarding is complete. Reply STOP at any time to opt out.',
    footerText: 'Staging Verification Utility',
    variableSchema: { '1': 'client.full_name' },
  },
  {
    name: 'staging_market_update',
    category: TemplateCategory.MARKETING,
    metaTemplateId: 'meta_staging_market_update_v1',
    bodyText:
      'Hello {{1}}, your synthetic staging market summary for {{2}} is ready to review.',
    footerText: 'Staging Verification Marketing',
    variableSchema: { '1': 'client.full_name', '2': 'period' },
  },
];

async function seedUsers(): Promise<Record<UserRole, string>> {
  const passwordHash = await hashPassword(STAGING_PASSWORD);
  const userIds = {} as Record<UserRole, string>;

  for (const u of STAGING_USERS) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {
        passwordHash,
        fullName: u.fullName,
        role: u.role,
        accountStatus: AccountStatus.ACTIVE,
        deletedAt: null,
      },
      create: {
        email: u.email,
        passwordHash,
        fullName: u.fullName,
        role: u.role,
        accountStatus: AccountStatus.ACTIVE,
      },
    });
    userIds[u.role] = user.id;
    console.log(`Seeded staging user (${user.role}): ${user.email}`);
  }

  return userIds;
}

async function seedClients(recordedByUserId: string): Promise<void> {
  for (const c of STAGING_CLIENTS) {
    const client = await prisma.client.upsert({
      where: { whatsappNumber: c.whatsappNumber },
      update: {
        fullName: c.fullName,
        email: c.email,
        categoryTier: c.categoryTier,
        communicationConsent: c.communicationConsent,
        preferredLanguage: c.preferredLanguage,
        accountStatus: AccountStatus.ACTIVE,
        deletedAt: null,
      },
      create: {
        fullName: c.fullName,
        whatsappNumber: c.whatsappNumber,
        email: c.email,
        categoryTier: c.categoryTier,
        communicationConsent: c.communicationConsent,
        preferredLanguage: c.preferredLanguage,
        accountStatus: AccountStatus.ACTIVE,
      },
    });

    const existingConsent = await prisma.whatsappConsent.findFirst({
      where: { clientId: client.id },
    });
    if (!existingConsent) {
      await prisma.whatsappConsent.create({
        data: {
          clientId: client.id,
          consentStatus: c.communicationConsent,
          consentSource: ConsentSource.IMPORT,
          reason: 'Staging seed baseline',
          recordedByUserId,
        },
      });
    }
  }

  console.log(`Seeded ${STAGING_CLIENTS.length} synthetic staging clients.`);
}

async function seedTemplates(createdByUserId: string): Promise<void> {
  for (const tpl of STAGING_TEMPLATES) {
    const template = await prisma.messageTemplate.upsert({
      where: { name: tpl.name },
      update: {
        category: tpl.category,
        language: 'en',
        status: TemplateStatus.APPROVED,
        qualityRating: QualityRating.GREEN,
        metaTemplateId: tpl.metaTemplateId,
        deletedAt: null,
      },
      create: {
        name: tpl.name,
        category: tpl.category,
        language: 'en',
        status: TemplateStatus.APPROVED,
        qualityRating: QualityRating.GREEN,
        metaTemplateId: tpl.metaTemplateId,
        createdByUserId,
      },
    });

    await prisma.templateVersion.upsert({
      where: {
        templateId_versionNumber: {
          templateId: template.id,
          versionNumber: 1,
        },
      },
      update: {
        status: TemplateStatus.APPROVED,
        bodyText: tpl.bodyText,
        footerText: tpl.footerText,
        variableSchema: tpl.variableSchema,
      },
      create: {
        templateId: template.id,
        versionNumber: 1,
        status: TemplateStatus.APPROVED,
        bodyText: tpl.bodyText,
        footerText: tpl.footerText,
        variableSchema: tpl.variableSchema,
      },
    });

    console.log(`Seeded approved staging template: ${template.name}`);
  }
}

async function main(): Promise<void> {
  console.log('Starting idempotent staging database seed (synthetic non-PII)...');

  const userIds = await seedUsers();
  const adminId = userIds[UserRole.Admin];

  await seedClients(adminId);
  await seedTemplates(adminId);

  console.log('Staging database seed complete.');
}

main()
  .catch((err) => {
    console.error('Staging seed failed:', err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
