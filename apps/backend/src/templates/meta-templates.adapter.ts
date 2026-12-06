import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { QualityRating, TemplateStatus } from '@prisma/client';

export interface MetaSubmitResult {
  success: boolean;
  metaTemplateId: string;
  status: TemplateStatus;
  error?: string;
}

export interface MetaStatusResult {
  status: TemplateStatus;
  qualityRating: QualityRating;
  rejectionReason?: string;
}

@Injectable()
export class MetaTemplatesAdapter {
  private readonly logger = new Logger(MetaTemplatesAdapter.name);

  constructor(private readonly config: ConfigService) {}

  public get baseGraphUrl(): string {
    if (this.dispatchMode === 'virtualized') {
      const waSim = this.config.get<string>('WA_SIM_URL') || process.env['WA_SIM_URL'];
      if (waSim) return waSim.replace(/\/+$/, '');
    }
    const url =
      this.config.get<string>('META_BASE_GRAPH_URL') ||
      process.env['META_BASE_GRAPH_URL'] ||
      'https://graph.facebook.com';
    return url.replace(/\/+$/, '');
  }

  public get graphApiVersion(): string {
    return this.config.get<string>('META_GRAPH_API_VERSION') || process.env['META_GRAPH_API_VERSION'] || 'v20.0';
  }

  public get dispatchMode(): string {
    const nodeEnv = (this.config.get<string>('NODE_ENV') || process.env['NODE_ENV'] || 'development').toLowerCase();
    const fallbackMode = nodeEnv === 'production' ? 'live' : 'mock';
    return (this.config.get<string>('DISPATCH_MODE') || process.env['DISPATCH_MODE'] || fallbackMode).toLowerCase();
  }

  private get metaToken(): string {
    const token = (this.config.get<string>('META_ACCESS_TOKEN') || process.env['META_ACCESS_TOKEN'] || '').trim();
    if (this.dispatchMode === 'virtualized' && (!token || token.startsWith('dev_'))) {
      return (this.config.get<string>('WA_SIM_API_KEY') || process.env['WA_SIM_API_KEY'] || token).trim();
    }
    return token;
  }

  private get wabaId(): string {
    return this.config.get<string>('META_WABA_ID') || process.env['META_WABA_ID'] || '';
  }

  public get isMockOrVirtualized(): boolean {
    return this.isMockMode || this.dispatchMode === 'virtualized';
  }

  public get isMockMode(): boolean {
    const nodeEnv = (this.config.get<string>('NODE_ENV') || process.env['NODE_ENV'] || 'development').toLowerCase();
    if (nodeEnv === 'production') {
      return false;
    }
    if (this.dispatchMode === 'mock') {
      return true;
    }
    if (this.dispatchMode === 'virtualized') {
      return false;
    }
    return nodeEnv === 'test';
  }

  private enforceZeroLeakageGuard(): void {
    const isSitMode = this.config.get<string>('SIT_MODE') === 'true' || this.dispatchMode === 'virtualized';
    if (isSitMode) {
      const lowerUrl = this.baseGraphUrl.toLowerCase();
      if (lowerUrl.includes('graph.facebook.com') || lowerUrl.includes('facebook.com') || lowerUrl.includes('meta.com')) {
        this.logger.error(
          `[CRITICAL SECURITY] Zero-Leakage Guard Violation: Blocked template operation to ${this.baseGraphUrl} in virtualized SIT mode!`
        );
        throw new Error(
          'Zero-Leakage Guard Violation: Live Meta Graph API cannot be targeted when running in virtualized/SIT mode.'
        );
      }
    }
  }

  private buildHeaders(): Record<string, string> {
    return {
      Authorization: `Bearer ${this.metaToken}`,
      'Content-Type': 'application/json',
    };
  }

  /**
   * Submits a WhatsApp template to Meta Graph API v20.0
   */
  async submitTemplate(templatePayload: {
    name: string;
    language: string;
    category: string;
    components: unknown[];
  }): Promise<MetaSubmitResult> {
    if (this.isMockMode) {
      this.logger.log(
        `[Mock Mode] Simulated Meta submission for template: ${templatePayload.name}`,
      );
      const mockMetaId = `meta_tmpl_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
      return {
        success: true,
        metaTemplateId: mockMetaId,
        status: TemplateStatus.PENDING_APPROVAL,
      };
    }

    this.enforceZeroLeakageGuard();

    try {
      const response = await fetch(
        `${this.baseGraphUrl}/${this.graphApiVersion}/${this.wabaId}/message_templates`,
        {
          method: 'POST',
          headers: this.buildHeaders(),
          body: JSON.stringify(templatePayload),
          signal: AbortSignal.timeout(8000),
        },
      );

      if (response.ok) {
        const data = (await response.json()) as { id?: string; status?: string };
        const metaId = data.id || `meta_${Date.now()}`;
        return {
          success: true,
          metaTemplateId: metaId,
          status: TemplateStatus.PENDING_APPROVAL,
        };
      }

      const errText = await response.text();
      this.logger.warn(`Meta API template creation returned non-200: ${errText}`);
      return {
        success: false,
        metaTemplateId: '',
        status: TemplateStatus.DRAFT,
        error: errText || `HTTP ${response.status}`,
      };
    } catch (err) {
      this.logger.error(`Meta API unreachable during template submit: ${String(err)}`);
      return {
        success: false,
        metaTemplateId: '',
        status: TemplateStatus.DRAFT,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Polls the approval status and quality score of a template from Meta Graph API v20.0
   */
  async getTemplateStatus(metaTemplateId: string): Promise<MetaStatusResult> {
    if (this.isMockMode) {
      return {
        status: TemplateStatus.APPROVED,
        qualityRating: QualityRating.GREEN,
      };
    }

    this.enforceZeroLeakageGuard();

    const response = await fetch(
      `${this.baseGraphUrl}/${this.graphApiVersion}/templates/${metaTemplateId}?fields=status,quality_score,rejected_reason`,
      { headers: this.buildHeaders(), signal: AbortSignal.timeout(8000) },
    );

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Meta template status lookup failed (${response.status}): ${errText}`);
    }

    const data = (await response.json()) as {
      status?: string;
      quality_score?: { score?: string };
      rejected_reason?: string;
    };

    let status: TemplateStatus = TemplateStatus.PENDING_APPROVAL;
    const metaStatus = data.status?.toUpperCase();
    if (metaStatus === 'APPROVED') status = TemplateStatus.APPROVED;
    else if (metaStatus === 'REJECTED') status = TemplateStatus.REJECTED;
    else if (metaStatus === 'PAUSED') status = TemplateStatus.PAUSED;

    let qualityRating: QualityRating = QualityRating.UNKNOWN;
    const score = data.quality_score?.score?.toUpperCase();
    if (score === 'GREEN') qualityRating = QualityRating.GREEN;
    else if (score === 'YELLOW') qualityRating = QualityRating.YELLOW;
    else if (score === 'RED') qualityRating = QualityRating.RED;

    return {
      status,
      qualityRating,
      rejectionReason: data.rejected_reason,
    };
  }

  /**
   * Syncs quality score for a given template from Meta Graph API v20.0
   */
  async syncQualityScore(metaTemplateId: string): Promise<QualityRating> {
    if (this.isMockMode) {
      return QualityRating.GREEN;
    }

    this.enforceZeroLeakageGuard();

    const response = await fetch(
      `${this.baseGraphUrl}/${this.graphApiVersion}/templates/${metaTemplateId}?fields=quality_score`,
      { headers: this.buildHeaders(), signal: AbortSignal.timeout(8000) },
    );

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      throw new Error(`Meta quality score sync failed (${response.status}): ${errText}`);
    }

    const data = (await response.json()) as {
      quality_score?: { score?: string };
    };
    const score = data.quality_score?.score?.toUpperCase();
    if (score === 'GREEN') return QualityRating.GREEN;
    if (score === 'YELLOW') return QualityRating.YELLOW;
    if (score === 'RED') return QualityRating.RED;
    return QualityRating.UNKNOWN;
  }

  /**
   * Fetches official message templates registered on the Meta WABA account.
   */
  async fetchWabaTemplates(): Promise<
    Array<{
      id: string;
      name: string;
      status: string;
      category: string;
      language: string;
      components: any[];
    }>
  > {
    if (this.isMockMode) {
      return [];
    }

    this.enforceZeroLeakageGuard();

    try {
      const response = await fetch(
        `${this.baseGraphUrl}/${this.graphApiVersion}/${this.wabaId}/message_templates?limit=100`,
        { headers: this.buildHeaders(), signal: AbortSignal.timeout(8000) },
      );
      if (response.ok) {
        const data = (await response.json()) as any;
        return data.data || [];
      }
      this.logger.warn(`Failed to fetch WABA templates: HTTP ${response.status}`);
    } catch (err: any) {
      this.logger.error(`Error querying WABA templates from Meta: ${err.message}`);
    }
    return [];
  }
}
