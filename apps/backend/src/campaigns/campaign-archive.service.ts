import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  Optional,
} from '@nestjs/common';
import * as crypto from 'crypto';
import * as XLSX from 'xlsx';
import { stringify } from 'csv-stringify/sync';
import { jsPDF } from 'jspdf';
import JSZip from 'jszip';
import { CampaignStatus, CampaignType, ConsentStatus } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ChatStorageService } from '../clients/chat-storage.service';
import { getISTDateMMDD, getISTYear } from '../common/utils/ist-date.util';

export type CampaignJobType = 'EXPORT' | 'DELETE' | 'BACKUP_DELETE';
export type CampaignJobStatus = 'RUNNING' | 'COMPLETED' | 'FAILED';

export interface CampaignJobState {
  jobId: string;
  type: CampaignJobType;
  status: CampaignJobStatus;
  percent: number;
  currentStep: string;
  processedCount: number;
  totalCount: number;
  freedRows: number;
  downloadReady: boolean;
  filename: string;
  error?: string;
  zipBuffer?: Buffer;
  createdAt: number;
}

@Injectable()
export class CampaignArchiveService {
  private readonly logger = new Logger(CampaignArchiveService.name);
  private readonly jobs = new Map<string, CampaignJobState>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly chatStorage?: ChatStorageService,
  ) {}

  private cleanupExpiredJobs() {
    const now = Date.now();
    const ttlMs = 15 * 60 * 1000; // Keep ZIP buffers at least 15 minutes
    for (const [id, job] of this.jobs.entries()) {
      if (now - job.createdAt > ttlMs) {
        this.jobs.delete(id);
      }
    }
  }

  private sanitizeFolderName(name: string, id: string): string {
    const slug = (name || 'campaign')
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 48);
    return `${slug || 'campaign'}_${id.slice(0, 8)}`;
  }

  private async validateCampaignIds(ids: string[], checkActiveForDelete: boolean) {
    if (!Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException('Select at least one campaign');
    }
    const campaigns = await this.prisma.campaign.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true, status: true },
    });
    if (campaigns.length === 0) {
      throw new NotFoundException('No matching campaigns found');
    }

    if (checkActiveForDelete) {
      const active = campaigns.filter(
        (c) =>
          c.status === CampaignStatus.EXECUTING ||
          String(c.status) === 'SENDING' ||
          String(c.status) === 'QUEUED' ||
          String(c.status) === 'RUNNING',
      );
      if (active.length > 0) {
        throw new BadRequestException(
          `Cannot delete active campaign(s) currently sending/queued: ${active.map((a) => a.name).join(', ')}`,
        );
      }
    }

    return campaigns;
  }

  async startExportJob(ids: string[]) {
    this.cleanupExpiredJobs();
    const campaigns = await this.validateCampaignIds(ids, false);
    const jobId = crypto.randomUUID();
    const dateTag = new Date().toISOString().slice(0, 10);

    const state: CampaignJobState = {
      jobId,
      type: 'EXPORT',
      status: 'RUNNING',
      percent: 5,
      currentStep: 'Preparing campaign export...',
      processedCount: 0,
      totalCount: campaigns.length,
      freedRows: 0,
      downloadReady: false,
      filename: `campaigns-backup-${dateTag}.zip`,
      createdAt: Date.now(),
    };
    this.jobs.set(jobId, state);

    this.runExportFlow(state, campaigns.map((c) => c.id), 5, 100).catch((err: any) => {
      state.status = 'FAILED';
      state.error = err?.message || 'Export failed';
    });
    return { jobId };
  }

  async startDeleteJob(ids: string[]) {
    this.cleanupExpiredJobs();
    const campaigns = await this.validateCampaignIds(ids, true);
    const jobId = crypto.randomUUID();

    const state: CampaignJobState = {
      jobId,
      type: 'DELETE',
      status: 'RUNNING',
      percent: 5,
      currentStep: 'Starting storage cleanup...',
      processedCount: 0,
      totalCount: campaigns.length,
      freedRows: 0,
      downloadReady: false,
      filename: '',
      createdAt: Date.now(),
    };
    this.jobs.set(jobId, state);

    this.runDeleteFlow(state, campaigns.map((c) => c.id), 5, 100).catch((err: any) => {
      state.status = 'FAILED';
      state.error = err?.message || 'Delete failed';
    });
    return { jobId };
  }

  async startBackupAndDeleteJob(ids: string[]) {
    this.cleanupExpiredJobs();
    const campaigns = await this.validateCampaignIds(ids, true);
    const jobId = crypto.randomUUID();
    const dateTag = new Date().toISOString().slice(0, 10);

    const state: CampaignJobState = {
      jobId,
      type: 'BACKUP_DELETE',
      status: 'RUNNING',
      percent: 5,
      currentStep: 'Building ZIP backup before cleanup...',
      processedCount: 0,
      totalCount: campaigns.length,
      freedRows: 0,
      downloadReady: false,
      filename: `campaigns-backup-${dateTag}.zip`,
      createdAt: Date.now(),
    };
    this.jobs.set(jobId, state);

    (async () => {
      const ok = await this.runExportFlow(state, campaigns.map((c) => c.id), 5, 65, true);
      if (!ok) return;
      state.processedCount = 0;
      await this.runDeleteFlow(state, campaigns.map((c) => c.id), 65, 100);
    })().catch((err: any) => {
      state.status = 'FAILED';
      state.error = err?.message || 'Backup & delete failed';
    });

    return { jobId };
  }

  private async runExportFlow(
    state: CampaignJobState,
    ids: string[],
    startPct: number,
    endPct: number,
    keepRunningAfterExport = false,
  ): Promise<boolean> {
    try {
      const zip = new JSZip();
      const buildSpan = (endPct - startPct) * 0.7;
      const compressStart = startPct + buildSpan;

      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const campaign = await this.prisma.campaign.findUnique({
          where: { id },
          include: {
            template: {
              include: {
                versions: { orderBy: { versionNumber: 'desc' }, take: 1 },
              },
            },
            messageLogs: {
              include: {
                client: {
                  select: { fullName: true, whatsappNumber: true, categoryTier: true },
                },
              },
              orderBy: { dispatchedAt: 'asc' },
            },
            recipients: {
              include: {
                client: {
                  select: { fullName: true, whatsappNumber: true, categoryTier: true },
                },
              },
            },
          },
        });

        if (!campaign) continue;

        state.currentStep = `Generating PDF, Excel & CSV for "${campaign.name}" (${i + 1}/${ids.length})...`;
        const folderName = this.sanitizeFolderName(campaign.name, campaign.id);
        const folder = zip.folder(folderName)!;

        // 1. metadata.json
        const latestVer = campaign.template?.versions?.[0];
        folder.file(
          'metadata.json',
          JSON.stringify(
            {
              id: campaign.id,
              name: campaign.name,
              campaignType: campaign.campaignType,
              status: campaign.status,
              resolvedRecipientCount: campaign.resolvedRecipientCount,
              estimatedCostInr: campaign.estimatedCostInr,
              createdAt: campaign.createdAt,
              dispatchedAt: campaign.dispatchedAt,
              completedAt: campaign.completedAt,
              template: {
                id: campaign.template?.id,
                name: campaign.template?.name,
                category: campaign.template?.category,
                language: campaign.template?.language,
                bodyText: latestVer?.bodyText,
                footerText: latestVer?.footerText,
              },
            },
            null,
            2,
          ),
        );

        // 2. delivery_logs.csv (always with headers + pre-dispatch audience fallback)
        const csvColumns = [
          'messageLogId',
          'clientName',
          'whatsappNumber',
          'tier',
          'deliveryStatus',
          'metaMessageId',
          'costInr',
          'errorMessage',
          'dispatchedAt',
          'deliveredAt',
          'readAt',
        ];

        let logRows = campaign.messageLogs.map((l) => ({
          messageLogId: l.id,
          clientName: l.client?.fullName || '',
          whatsappNumber: l.client?.whatsappNumber || '',
          tier: l.client?.categoryTier || '',
          deliveryStatus: String(l.deliveryStatus),
          metaMessageId: l.metaMessageId || '',
          costInr: l.costInr ? String(l.costInr) : '',
          errorMessage: l.errorMessage || '',
          dispatchedAt: l.dispatchedAt.toISOString(),
          deliveredAt: l.deliveredAt ? l.deliveredAt.toISOString() : '',
          readAt: l.readAt ? l.readAt.toISOString() : '',
        }));

        if (logRows.length === 0) {
          let fallbackClients = campaign.recipients.map((r) => r.client).filter(Boolean);
          if (fallbackClients.length === 0) {
            const seg = (campaign.segmentFilter as any) || {};
            const whereClause: any = {
              communicationConsent: ConsentStatus.OPTED_IN,
              deletedAt: null,
              accountStatus: 'ACTIVE',
            };
            if (Array.isArray(seg.category) && seg.category.length > 0) {
              whereClause.categoryTier = { in: seg.category };
            }
            if (Array.isArray(seg.language) && seg.language.length > 0) {
              whereClause.preferredLanguage = { in: seg.language };
            }
            if (campaign.campaignType === CampaignType.BIRTHDAY) {
              const mmdd = getISTDateMMDD();
              const yr = getISTYear();
              const isLeap = (yr % 4 === 0 && yr % 100 !== 0) || yr % 400 === 0;
              const matchDates = mmdd === '02-28' && !isLeap ? ['02-28', '02-29'] : [mmdd];
              const dobRows = await this.prisma.$queryRaw<Array<{ id: string }>>`
                SELECT id FROM clients
                WHERE date_of_birth IS NOT NULL
                  AND TO_CHAR(date_of_birth, 'MM-DD') = ANY(${matchDates})
                  AND communication_consent = 'OPTED_IN'
                  AND deleted_at IS NULL
                  AND account_status = 'ACTIVE'
              `;
              whereClause.id = { in: dobRows.map((d) => d.id) };
            }
            fallbackClients = await this.prisma.client.findMany({
              where: whereClause,
              select: { fullName: true, whatsappNumber: true, categoryTier: true },
              take: 5000,
            });
          }

          logRows = fallbackClients.map((c, idx) => ({
            messageLogId: `PENDING_${idx + 1}`,
            clientName: c.fullName || '',
            whatsappNumber: c.whatsappNumber || '',
            tier: c.categoryTier || '',
            deliveryStatus: 'NOT_DISPATCHED',
            metaMessageId: '',
            costInr: '',
            errorMessage: '',
            dispatchedAt: '',
            deliveredAt: '',
            readAt: '',
          }));
        }

        const csvText = stringify(logRows, { header: true, columns: csvColumns });
        folder.file('delivery_logs.csv', csvText);

        const sentCount = logRows.filter((r) => ['SENT', 'DELIVERED', 'READ'].includes(r.deliveryStatus)).length;
        const deliveredCount = logRows.filter((r) => ['DELIVERED', 'READ'].includes(r.deliveryStatus)).length;
        const readCount = logRows.filter((r) => r.deliveryStatus === 'READ').length;
        const failedCount = logRows.filter((r) => ['FAILED', 'UNDELIVERABLE'].includes(r.deliveryStatus)).length;
        const notDispatchedCount = logRows.filter((r) => r.deliveryStatus === 'NOT_DISPATCHED').length;

        // 3. recipients_and_logs.xlsx
        const wb = XLSX.utils.book_new();
        const summarySheet = XLSX.utils.json_to_sheet([
          {
            Campaign: campaign.name,
            Type: campaign.campaignType,
            Status: campaign.status,
            Template: campaign.template?.name || '',
            ResolvedRecipients: campaign.resolvedRecipientCount,
            ExportedRows: logRows.length,
            Sent: sentCount,
            Delivered: deliveredCount,
            Read: readCount,
            Failed: failedCount,
            NotDispatched: notDispatchedCount,
            EstimatedCostInr: String(campaign.estimatedCostInr || '0'),
            CreatedAt: campaign.createdAt.toISOString(),
          },
        ]);
        XLSX.utils.book_append_sheet(wb, summarySheet, 'Summary');

        const logsSheet = XLSX.utils.json_to_sheet(
          logRows.length > 0
            ? logRows
            : [{ clientName: 'No eligible recipients', deliveryStatus: 'EMPTY' }],
        );
        XLSX.utils.book_append_sheet(wb, logsSheet, 'Delivery Logs');
        const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
        folder.file('recipients_and_logs.xlsx', xlsxBuf);

        // 4. summary.pdf (formatted report + recipient preview table)
        const pdf = new jsPDF();
        pdf.setFillColor(15, 23, 42);
        pdf.rect(0, 0, 210, 26, 'F');
        pdf.setTextColor(255, 255, 255);
        pdf.setFontSize(14);
        pdf.text('Wealth Transformers India - Campaign Backup Report', 14, 16);

        pdf.setTextColor(30, 41, 59);
        pdf.setFontSize(10);
        pdf.text(`Campaign: ${campaign.name}`, 14, 36);
        pdf.text(`ID: ${campaign.id}`, 14, 42);
        pdf.text(`Type: ${campaign.campaignType}   |   Status: ${campaign.status}`, 14, 48);
        pdf.text(`Template: ${campaign.template?.name || 'N/A'} (${campaign.template?.category || '-'})`, 14, 54);
        pdf.text(
          `Recipients: ${campaign.resolvedRecipientCount}   |   Sent: ${sentCount}   |   Delivered: ${deliveredCount}   |   Read: ${readCount}   |   Failed: ${failedCount}`,
          14,
          62,
        );
        pdf.text(`Estimated Cost (INR): Rs. ${String(campaign.estimatedCostInr || '0')} (incl. 18% GST)`, 14, 68);

        const bodyLines = pdf.splitTextToSize(
          `Message Body: ${latestVer?.bodyText || 'N/A'}`,
          182,
        );
        pdf.text(bodyLines, 14, 78);
        let yCursor = 78 + bodyLines.length * 5 + 4;
        if (latestVer?.footerText) {
          pdf.setTextColor(100, 116, 139);
          pdf.setFontSize(8.5);
          const footerLines = pdf.splitTextToSize(`SEBI Footer: ${latestVer.footerText}`, 182);
          pdf.text(footerLines, 14, yCursor);
          yCursor += footerLines.length * 4 + 6;
        }

        pdf.setTextColor(15, 23, 42);
        pdf.setFontSize(10);
        pdf.text(
          `Recipient / Delivery Snapshot (showing ${Math.min(25, logRows.length)} of ${logRows.length} rows):`,
          14,
          yCursor,
        );
        yCursor += 6;
        pdf.setFontSize(8);
        for (const row of logRows.slice(0, 25)) {
          if (yCursor > 280) {
            pdf.addPage();
            yCursor = 16;
          }
          pdf.text(
            `${row.clientName.slice(0, 28)} | ${row.whatsappNumber} | ${row.tier || '-'} | ${row.deliveryStatus}`,
            14,
            yCursor,
          );
          yCursor += 5;
        }

        const pdfArrayBuf = pdf.output('arraybuffer');
        folder.file('summary.pdf', Buffer.from(pdfArrayBuf));

        state.processedCount = i + 1;
        state.percent = Math.round(startPct + ((i + 1) / ids.length) * buildSpan);
      }

      state.currentStep = 'Compressing folders into ZIP archive...';
      const zipBuffer = await zip.generateAsync(
        { type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } },
        (meta) => {
          const compPct = compressStart + (meta.percent / 100) * (endPct - compressStart);
          state.percent = Math.min(endPct, Math.round(compPct));
        },
      );

      state.zipBuffer = zipBuffer;
      state.downloadReady = true;
      state.percent = endPct;
      if (!keepRunningAfterExport) {
        state.status = 'COMPLETED';
        state.currentStep = `ZIP archive ready (${(zipBuffer.length / 1024).toFixed(1)} KB)`;
      }
      return true;
    } catch (err: any) {
      this.logger.error(`Export job ${state.jobId} failed: ${err.message}`);
      state.status = 'FAILED';
      state.error = err.message || 'Export failed';
      return false;
    }
  }

  private async runDeleteFlow(
    state: CampaignJobState,
    ids: string[],
    startPct: number,
    endPct: number,
  ) {
    try {
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        const camp = await this.prisma.campaign.findUnique({
          where: { id },
          select: { id: true, name: true },
        });
        if (!camp) continue;

        state.currentStep = `Cleaning up "${camp.name}" (${i + 1}/${ids.length})...`;

        const logs = await this.prisma.messageLog.findMany({
          where: { campaignId: id },
          select: { clientId: true, metaMessageId: true },
        });
        const clientIds = [...new Set(logs.map((l) => l.clientId))];
        const wamids = logs.map((l) => l.metaMessageId).filter((w): w is string => Boolean(w));

        const freed = await this.prisma.$transaction(async (tx) => {
          const delLogs = await tx.messageLog.deleteMany({ where: { campaignId: id } });
          const delRecips = await tx.campaignRecipient.deleteMany({ where: { campaignId: id } });
          const delTrans = await tx.campaignStateTransition.deleteMany({ where: { campaignId: id } });
          await tx.campaign.delete({ where: { id } });
          return delLogs.count + delRecips.count + delTrans.count + 1;
        });

        if (this.chatStorage && clientIds.length > 0) {
          await this.chatStorage.removeCampaignMessages(clientIds, wamids, camp.name);
        }

        state.freedRows += freed;
        state.processedCount = i + 1;
        state.percent = Math.round(startPct + ((i + 1) / ids.length) * (endPct - startPct));
      }

      state.status = 'COMPLETED';
      state.percent = 100;
      state.currentStep = `Cleanup complete • ${state.freedRows.toLocaleString()} DB records removed`;
    } catch (err: any) {
      this.logger.error(`Delete job ${state.jobId} failed: ${err.message}`);
      state.status = 'FAILED';
      state.error = err.message || 'Delete failed';
    }
  }

  getJobStatus(jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found or expired`);
    }
    const { zipBuffer: _buf, ...publicState } = job;
    return publicState;
  }

  getJobZip(jobId: string): { buffer: Buffer; filename: string } {
    const job = this.jobs.get(jobId);
    if (!job || !job.zipBuffer) {
      throw new NotFoundException(`ZIP backup for job ${jobId} not found or expired`);
    }
    return {
      buffer: job.zipBuffer,
      filename: job.filename || 'campaigns-backup.zip',
    };
  }
}
