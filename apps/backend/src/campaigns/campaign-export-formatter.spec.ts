import ExcelJS from 'exceljs';
import {
  buildCampaignExcelWorkbook,
  buildCampaignSummaryPdf,
  CampaignExportData,
  resolveTemplateHeaderImage,
} from './campaign-export-formatter';

// Valid 1x1 transparent PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const SAMPLE_PNG_DATA_URL = `data:image/png;base64,${SAMPLE_PNG_BASE64}`;

function makeSampleExportData(rowCount: number, withImage: boolean): CampaignExportData {
  const logRows = Array.from({ length: rowCount }, (_, i) => {
    const n = i + 1;
    return {
      messageLogId: `log-${n}`,
      clientName: `Recipient Client ${n}`,
      whatsappNumber: `+91980000${String(n).padStart(4, '0')}`,
      tier: n % 2 === 0 ? 'HNI' : 'RETAIL',
      deliveryStatus: n % 3 === 0 ? 'READ' : n % 2 === 0 ? 'DELIVERED' : 'SENT',
      metaMessageId: `wamid.test.${n}`,
      costInr: '0.92',
      errorMessage: '',
      dispatchedAt: '2026-12-06T08:00:00.000Z',
      deliveredAt: n % 2 === 0 || n % 3 === 0 ? '2026-12-06T08:00:05.000Z' : '',
      readAt: n % 3 === 0 ? '2026-12-06T08:01:00.000Z' : '',
    };
  });

  const pngBuf = Buffer.from(SAMPLE_PNG_BASE64, 'base64');

  return {
    id: 'camp-test-123',
    name: 'Diwali Wealth Offer 2026',
    campaignType: 'PROMOTIONAL',
    status: 'COMPLETED',
    resolvedRecipientCount: rowCount,
    estimatedCostInr: '55.20',
    createdAt: '2026-12-06T07:55:00.000Z',
    dispatchedAt: '2026-12-06T08:00:00.000Z',
    completedAt: '2026-12-06T08:05:00.000Z',
    template: {
      name: 'diwali_offer_2026',
      category: 'MARKETING',
      language: 'en',
      headerType: 'IMAGE',
      headerText: 'Exclusive Festive Offer',
      headerMediaUrl: withImage ? SAMPLE_PNG_DATA_URL : null,
      bodyText:
        'Dear {{1}}, enjoy 0% brokerage on delivery trades this festive season with Wealth Transformers.',
      footerText: 'Wealth Transformers India Pvt Ltd | SEBI Reg: INZ000123456 | AMFI: ARN-98765',
    },
    counts: {
      sent: rowCount,
      delivered: logRows.filter((r) => ['DELIVERED', 'READ'].includes(r.deliveryStatus)).length,
      read: logRows.filter((r) => r.deliveryStatus === 'READ').length,
      failed: 0,
      notDispatched: 0,
    },
    logRows,
    headerImage: withImage
      ? {
          buffer: pngBuf,
          extension: 'png',
          base64DataUrl: SAMPLE_PNG_DATA_URL,
        }
      : null,
  };
}

describe('campaign-export-formatter', () => {
  describe('resolveTemplateHeaderImage', () => {
    it('parses valid PNG data URI', async () => {
      const resolved = await resolveTemplateHeaderImage(SAMPLE_PNG_DATA_URL);
      expect(resolved).not.toBeNull();
      expect(resolved?.extension).toBe('png');
      expect(resolved?.buffer.length).toBeGreaterThan(0);
    });

    it('returns null gracefully for empty or invalid image strings', async () => {
      expect(await resolveTemplateHeaderImage(null)).toBeNull();
      expect(await resolveTemplateHeaderImage('')).toBeNull();
      expect(await resolveTemplateHeaderImage('data:image/png;base64,not-a-png')).toBeNull();
      expect(await resolveTemplateHeaderImage('ftp://example.com/img.png')).toBeNull();
    });
  });

  describe('buildCampaignExcelWorkbook', () => {
    it('exports all 60 recipients (no 25-row cap) and embeds template image & description', async () => {
      const data = makeSampleExportData(60, true);
      const buffer = await buildCampaignExcelWorkbook(data);

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(buffer as any);

      const summaryWs = wb.getWorksheet('Summary & Template');
      const logsWs = wb.getWorksheet('Delivery Logs');
      expect(summaryWs).toBeDefined();
      expect(logsWs).toBeDefined();

      // Embedded template image
      expect(summaryWs!.getImages().length).toBe(1);

      // Verify template description & footer are present in Summary & Template
      const summaryTexts: string[] = [];
      summaryWs!.eachRow((row) => {
        row.eachCell((cell) => {
          if (cell.value) summaryTexts.push(String(cell.value));
        });
      });
      const joinedSummary = summaryTexts.join('\n');
      expect(joinedSummary).toContain('0% brokerage on delivery trades');
      expect(joinedSummary).toContain('SEBI Reg: INZ000123456');

      // Verify all 60 rows + 1 header row = 61 rows in Delivery Logs
      expect(logsWs!.rowCount).toBe(61);
      expect(logsWs!.getRow(61).getCell(2).value).toBe('Recipient Client 60');
      expect(logsWs!.getRow(61).getCell(10).value).toBe('wamid.test.60');
    });
  });

  describe('buildCampaignSummaryPdf', () => {
    it('renders all 60 recipients across multiple pages with template preview and image', () => {
      const data = makeSampleExportData(60, true);
      const pdfBuf = buildCampaignSummaryPdf(data);
      const pdfText = pdfBuf.toString('latin1');

      expect(pdfText.startsWith('%PDF-')).toBe(true);
      // Verify template preview text
      expect(pdfText).toContain('DISPATCHED TEMPLATE PREVIEW');
      expect(pdfText).toContain('Wealth Transformers India Pvt Ltd');
      // Verify rows beyond the old 25-row cap are included
      expect(pdfText).toContain('Recipient Client 1');
      expect(pdfText).toContain('Recipient Client 26');
      expect(pdfText).toContain('Recipient Client 60');
      // Multi-page pagination footer
      expect(pdfText).toContain('Page 2 of');
    });

    it('renders cleanly when template has no header image', () => {
      const data = makeSampleExportData(30, false);
      const pdfBuf = buildCampaignSummaryPdf(data);
      const pdfText = pdfBuf.toString('latin1');

      expect(pdfText.startsWith('%PDF-')).toBe(true);
      expect(pdfText).toContain('Recipient Client 30');
    });
  });
});
