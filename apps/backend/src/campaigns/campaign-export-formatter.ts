import * as dns from 'dns/promises';
import * as net from 'net';
import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface CampaignExportLogRow {
  messageLogId: string;
  clientName: string;
  whatsappNumber: string;
  tier: string;
  deliveryStatus: string;
  metaMessageId: string;
  costInr: string;
  errorMessage: string;
  dispatchedAt: string;
  deliveredAt: string;
  readAt: string;
}

export interface CampaignExportTemplateInfo {
  name: string;
  category: string;
  language: string;
  headerType?: string | null;
  headerText?: string | null;
  headerMediaUrl?: string | null;
  bodyText: string;
  footerText?: string | null;
}

export interface ResolvedHeaderImage {
  buffer: Buffer;
  extension: 'png' | 'jpeg';
  base64DataUrl: string;
}

export interface CampaignExportData {
  id: string;
  name: string;
  campaignType: string;
  status: string;
  resolvedRecipientCount: number;
  estimatedCostInr: string;
  createdAt: string;
  dispatchedAt: string;
  completedAt: string;
  template: CampaignExportTemplateInfo;
  counts: {
    sent: number;
    delivered: number;
    read: number;
    failed: number;
    notDispatched: number;
  };
  logRows: CampaignExportLogRow[];
  headerImage: ResolvedHeaderImage | null;
}

const MAX_HEADER_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 5000;

/**
 * Formats an ISO timestamp string into a compact `YYYY-MM-DD HH:mm:ss` display value.
 */
export function formatExportTimestamp(iso?: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return d.toISOString().replace('T', ' ').slice(0, 19);
}

/**
 * Detects PNG or JPEG magic bytes from a raw image buffer.
 */
export function detectImageExtension(buf: Buffer): 'png' | 'jpeg' | null {
  if (buf.length < 4) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return 'png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  return null;
}

/**
 * Checks if an IPv4 or IPv6 address falls in loopback, private, link-local, CGNAT, or unspecified ranges.
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const lower = ip.toLowerCase().trim();
  if (!lower) return true;

  // Strip IPv4-mapped IPv6 prefix (::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (lower.startsWith('::ffff:')) {
    const mapped = lower.slice(7);
    if (net.isIPv4(mapped)) {
      return isPrivateOrReservedIp(mapped);
    }
    const hexMatch = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(mapped);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const dotted = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isPrivateOrReservedIp(dotted);
    }
    return true;
  }
  const v4 = lower;
  if (net.isIPv4(v4)) {
    const parts = v4.split('.').map((p) => parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Cloud metadata / link-local
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a >= 224) return true; // Multicast / reserved
    return false;
  }

  if (net.isIPv6(lower)) {
    if (lower === '::' || lower === '::1') return true;
    if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // ULA fc00::/7
    if (lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb')) {
      return true; // Link-local fe80::/10
    }
    if (lower.startsWith('ff')) return true; // Multicast
    return false;
  }

  return true;
}

/**
 * Validates that an external media URL uses http(s), has no embedded credentials,
 * and resolves solely to public non-reserved IP addresses (SSRF protection).
 */
export async function assertSafeExternalImageUrl(rawUrl: string): Promise<URL> {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http/https image URLs are allowed');
  }
  if (parsed.username || parsed.password) {
    throw new Error('URLs with embedded credentials are not allowed');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  if (!hostname || hostname.toLowerCase() === 'localhost') {
    throw new Error('Localhost URLs are not allowed');
  }
  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      throw new Error(`Blocked private/reserved IP: ${hostname}`);
    }
    return parsed;
  }
  const records = await dns.lookup(hostname, { all: true });
  if (!records || records.length === 0) {
    throw new Error(`DNS resolution failed for ${hostname}`);
  }
  for (const rec of records) {
    if (isPrivateOrReservedIp(rec.address)) {
      throw new Error(`Blocked private/reserved resolved IP for ${hostname}`);
    }
  }
  return parsed;
}

/**
 * Resolves a template's header image from a `data:image/*;base64,...` URI or an HTTP(S) URL.
 * Returns `null` gracefully on missing, unsupported, oversized, SSRF-blocked, or unreachable images.
 */
export async function resolveTemplateHeaderImage(
  headerMediaUrl?: string | null,
): Promise<ResolvedHeaderImage | null> {
  if (!headerMediaUrl || typeof headerMediaUrl !== 'string') {
    return null;
  }

  const trimmed = headerMediaUrl.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('data:')) {
    const match = /^data:image\/([a-zA-Z0-9.+-]+);base64,(.+)$/.exec(trimmed);
    if (!match) return null;
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.length === 0 || buffer.length > MAX_HEADER_IMAGE_BYTES) return null;
    const extension = detectImageExtension(buffer);
    if (!extension) return null;
    return {
      buffer,
      extension,
      base64DataUrl: `data:image/${extension};base64,${buffer.toString('base64')}`,
    };
  }

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const safeUrl = await assertSafeExternalImageUrl(trimmed);
      const response = await fetch(safeUrl.toString(), {
        signal: AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS),
        redirect: 'error',
      });
      if (!response.ok) return null;
      const contentLength = Number(response.headers.get('content-length') || '0');
      if (contentLength > MAX_HEADER_IMAGE_BYTES) return null;
      const arrayBuf = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuf);
      if (buffer.length === 0 || buffer.length > MAX_HEADER_IMAGE_BYTES) return null;
      const extension = detectImageExtension(buffer);
      if (!extension) return null;
      return {
        buffer,
        extension,
        base64DataUrl: `data:image/${extension};base64,${buffer.toString('base64')}`,
      };
    } catch {
      return null;
    }
  }

  return null;
}

function getStatusColorHex(status: string): string {
  switch (status.toUpperCase()) {
    case 'READ':
      return 'FF047857';
    case 'DELIVERED':
      return 'FF1D4ED8';
    case 'SENT':
      return 'FF334155';
    case 'FAILED':
    case 'UNDELIVERABLE':
      return 'FFB91C1C';
    default:
      return 'FFB45309';
  }
}

function getStatusRgb(status: string): [number, number, number] {
  switch (status.toUpperCase()) {
    case 'READ':
      return [4, 120, 87];
    case 'DELIVERED':
      return [29, 78, 216];
    case 'SENT':
      return [51, 65, 85];
    case 'FAILED':
    case 'UNDELIVERABLE':
      return [185, 28, 28];
    default:
      return [180, 83, 9];
  }
}

/**
 * Generates `recipients_and_logs.xlsx` using ExcelJS with:
 * - Sheet 1 (`Summary & Template`): Campaign KPIs + WhatsApp template preview with embedded header image.
 * - Sheet 2 (`Delivery Logs`): Full recipient delivery log table with frozen header & auto-filter.
 */
export async function buildCampaignExcelWorkbook(data: CampaignExportData): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Wealth Transformers India';
  wb.created = new Date();

  // ── Sheet 1: Summary & Template ──
  const summaryWs = wb.addWorksheet('Summary & Template', {
    views: [{ showGridLines: true }],
  });
  summaryWs.columns = [
    { key: 'label', width: 28 },
    { key: 'value', width: 76 },
  ];

  // Title banner
  summaryWs.mergeCells('A1:B1');
  const titleCell = summaryWs.getCell('A1');
  titleCell.value = 'Wealth Transformers India — Campaign Backup & Template Report';
  titleCell.font = { bold: true, size: 13, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  summaryWs.getRow(1).height = 28;

  const summaryRows: Array<[string, string | number]> = [
    ['Campaign Name', data.name],
    ['Campaign ID', data.id],
    ['Classification', data.campaignType],
    ['Status', data.status],
    ['Template Name', `${data.template.name} (${data.template.category} / ${data.template.language})`],
    ['Resolved Audience (P1)', data.resolvedRecipientCount],
    ['Exported Log Rows', data.logRows.length],
    ['Dispatched / Sent', data.counts.sent],
    ['Delivered', data.counts.delivered],
    ['Read / Opened', data.counts.read],
    ['Failed / Undeliverable', data.counts.failed],
    ['Not Dispatched', data.counts.notDispatched],
    ['Estimated Cost (INR)', data.estimatedCostInr],
    ['Created At (UTC)', formatExportTimestamp(data.createdAt)],
    ['Dispatched At (UTC)', formatExportTimestamp(data.dispatchedAt)],
    ['Completed At (UTC)', formatExportTimestamp(data.completedAt)],
  ];

  for (const [label, value] of summaryRows) {
    const row = summaryWs.addRow([label, value]);
    row.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    row.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    row.getCell(2).font = { size: 10, color: { argb: 'FF0F172A' } };
    row.getCell(2).alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    row.eachCell((cell) => {
      cell.border = {
        top: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        left: { style: 'thin', color: { argb: 'FFE2E8F0' } },
        right: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
    row.height = 20;
  }

  summaryWs.addRow([]);

  // Template Preview Section Header
  const previewTitleRow = summaryWs.addRow(['Dispatched Template Preview', '']);
  summaryWs.mergeCells(`A${previewTitleRow.number}:B${previewTitleRow.number}`);
  const previewTitleCell = previewTitleRow.getCell(1);
  previewTitleCell.value = 'Dispatched Template Preview';
  previewTitleCell.font = { bold: true, size: 11, color: { argb: 'FFFFFFFF' } };
  previewTitleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF166534' } };
  previewTitleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  previewTitleRow.height = 24;

  // Embedded Header Image row (if image present)
  if (data.headerImage) {
    const imgRow = summaryWs.addRow(['Template Header Image', '']);
    imgRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    imgRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    imgRow.getCell(1).alignment = { vertical: 'top', horizontal: 'left' };
    imgRow.height = 135;

    const imageId = wb.addImage({
      buffer: data.headerImage.buffer as any,
      extension: data.headerImage.extension,
    });
    summaryWs.addImage(imageId, {
      tl: { col: 1, row: imgRow.number - 1 } as any,
      ext: { width: 260, height: 170 },
    });
  } else if (data.template.headerMediaUrl) {
    const imgFallbackRow = summaryWs.addRow([
      'Template Header Image URL',
      data.template.headerMediaUrl.startsWith('data:')
        ? '(Embedded image data unavailable)'
        : data.template.headerMediaUrl,
    ]);
    imgFallbackRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    imgFallbackRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    imgFallbackRow.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
  }

  if (data.template.headerText) {
    const headerRow = summaryWs.addRow(['Template Header Text', data.template.headerText]);
    headerRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    headerRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    headerRow.getCell(2).font = { bold: true, size: 10 };
    headerRow.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
  }

  const bodyRow = summaryWs.addRow(['Template Description / Body', data.template.bodyText || '-']);
  bodyRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
  bodyRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
  bodyRow.getCell(1).alignment = { vertical: 'top', horizontal: 'left' };
  bodyRow.getCell(2).font = { size: 10, color: { argb: 'FF0F172A' } };
  bodyRow.getCell(2).alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
  const estimatedLines = Math.max(2, Math.ceil((data.template.bodyText || '').length / 72) + 1);
  bodyRow.height = Math.min(180, estimatedLines * 16);

  if (data.template.footerText) {
    const footerRow = summaryWs.addRow(['SEBI / AMFI Footer', data.template.footerText]);
    footerRow.getCell(1).font = { bold: true, size: 10, color: { argb: 'FF1E293B' } };
    footerRow.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    footerRow.getCell(2).font = { size: 9, italic: true, color: { argb: 'FF475569' } };
    footerRow.getCell(2).alignment = { wrapText: true, vertical: 'middle' };
  }

  // ── Sheet 2: Delivery Logs ──
  const logsWs = wb.addWorksheet('Delivery Logs', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  logsWs.columns = [
    { header: '#', key: 'rowNum', width: 7 },
    { header: 'Client Name', key: 'clientName', width: 28 },
    { header: 'WhatsApp Number', key: 'whatsappNumber', width: 18 },
    { header: 'Tier', key: 'tier', width: 12 },
    { header: 'Delivery Status', key: 'deliveryStatus', width: 17 },
    { header: 'Sent / Dispatched At', key: 'dispatchedAt', width: 21 },
    { header: 'Delivered At', key: 'deliveredAt', width: 21 },
    { header: 'Read At', key: 'readAt', width: 21 },
    { header: 'Cost (INR)', key: 'costInr', width: 12 },
    { header: 'Meta WAMID', key: 'metaMessageId', width: 32 },
    { header: 'Error Message', key: 'errorMessage', width: 32 },
  ];

  const headerRow = logsWs.getRow(1);
  headerRow.height = 24;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, size: 10, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  if (data.logRows.length === 0) {
    logsWs.addRow({
      rowNum: 1,
      clientName: 'No eligible recipients',
      deliveryStatus: 'EMPTY',
    });
  } else {
    data.logRows.forEach((r, idx) => {
      const row = logsWs.addRow({
        rowNum: idx + 1,
        clientName: r.clientName || '-',
        whatsappNumber: r.whatsappNumber || '-',
        tier: r.tier || '-',
        deliveryStatus: r.deliveryStatus,
        dispatchedAt: formatExportTimestamp(r.dispatchedAt),
        deliveredAt: formatExportTimestamp(r.deliveredAt),
        readAt: formatExportTimestamp(r.readAt),
        costInr: r.costInr || '-',
        metaMessageId: r.metaMessageId || '-',
        errorMessage: r.errorMessage || '-',
      });

      if (idx % 2 === 1) {
        row.eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
        });
      }

      const statusCell = row.getCell('deliveryStatus');
      statusCell.font = { bold: true, size: 10, color: { argb: getStatusColorHex(r.deliveryStatus) } };
    });
  }

  logsWs.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, data.logRows.length + 1), column: 11 },
  };

  const out = await wb.xlsx.writeBuffer();
  return Buffer.from(out);
}

/**
 * Generates `summary.pdf` in A4 Landscape with:
 * - Page 1: Campaign KPI summary + WhatsApp-style Template Preview card (image + body + footer).
 * - Multi-page structured Delivery Logs table for ALL recipients (no row cap).
 */
export function buildCampaignSummaryPdf(data: CampaignExportData): Buffer {
  const pdf = new jsPDF({
    orientation: 'landscape',
    unit: 'mm',
    format: 'a4',
  });

  const pageWidth = pdf.internal.pageSize.getWidth(); // 297mm
  const marginX = 12;
  const contentWidth = pageWidth - marginX * 2; // 273mm

  // ── Header Banner ──
  pdf.setFillColor(15, 23, 42);
  pdf.rect(0, 0, pageWidth, 18, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(13);
  pdf.text('Wealth Transformers India — Campaign Backup Report', marginX, 11.5);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  const generatedLabel = `Generated: ${formatExportTimestamp(new Date().toISOString())} UTC`;
  pdf.text(generatedLabel, pageWidth - marginX, 11.5, { align: 'right' });

  // ── Campaign Metadata & KPI Strip ──
  let y = 24;
  pdf.setTextColor(15, 23, 42);
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(11);
  pdf.text(`${data.name}`, marginX, y);

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(71, 85, 105);
  y += 5;
  pdf.text(
    `ID: ${data.id}   |   Type: ${data.campaignType}   |   Status: ${data.status}   |   Template: ${data.template.name} (${data.template.category} / ${data.template.language})`,
    marginX,
    y,
  );

  y += 4;
  const kpis: Array<{ label: string; value: string; accent: [number, number, number] }> = [
    { label: 'AUDIENCE', value: String(data.logRows.length), accent: [15, 23, 42] },
    { label: 'SENT', value: String(data.counts.sent), accent: [51, 65, 85] },
    { label: 'DELIVERED', value: String(data.counts.delivered), accent: [29, 78, 216] },
    { label: 'READ', value: String(data.counts.read), accent: [4, 120, 87] },
    { label: 'FAILED', value: String(data.counts.failed), accent: [185, 28, 28] },
    { label: 'EST. COST (INR)', value: `Rs. ${data.estimatedCostInr}`, accent: [109, 40, 217] },
  ];

  const boxGap = 3;
  const boxWidth = (contentWidth - boxGap * (kpis.length - 1)) / kpis.length;
  kpis.forEach((kpi, idx) => {
    const bx = marginX + idx * (boxWidth + boxGap);
    pdf.setFillColor(248, 250, 252);
    pdf.setDrawColor(226, 232, 240);
    pdf.roundedRect(bx, y, boxWidth, 13, 1.5, 1.5, 'FD');
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(7);
    pdf.setTextColor(100, 116, 139);
    pdf.text(kpi.label, bx + 3, y + 4.5);
    pdf.setFontSize(10.5);
    pdf.setTextColor(...kpi.accent);
    pdf.text(kpi.value, bx + 3, y + 10.5);
  });

  y += 17;

  // ── WhatsApp-Style Template Preview Card ──
  const hasImage = Boolean(data.headerImage);
  const imgBoxW = hasImage ? 54 : 0;
  const imgBoxH = hasImage ? 38 : 0;
  const textX = hasImage ? marginX + imgBoxW + 8 : marginX + 5;
  const textMaxW = hasImage ? contentWidth - imgBoxW - 13 : contentWidth - 10;

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  const bodyLines = pdf.splitTextToSize(data.template.bodyText || '(No message body)', textMaxW);
  const footerLines = data.template.footerText
    ? pdf.splitTextToSize(data.template.footerText, textMaxW)
    : [];

  const headerTextHeight = data.template.headerText ? 5 : 0;
  const textBlockHeight =
    9 + headerTextHeight + bodyLines.length * 4 + (footerLines.length > 0 ? footerLines.length * 3.5 + 3 : 0);
  const cardHeight = Math.max(hasImage ? imgBoxH + 10 : 24, textBlockHeight + 6);

  pdf.setFillColor(240, 253, 244);
  pdf.setDrawColor(187, 247, 208);
  pdf.roundedRect(marginX, y, contentWidth, cardHeight, 2, 2, 'FD');

  // Left WhatsApp green accent bar
  pdf.setFillColor(22, 163, 74);
  pdf.rect(marginX, y, 2.2, cardHeight, 'F');

  if (data.headerImage) {
    try {
      const format = data.headerImage.extension === 'png' ? 'PNG' : 'JPEG';
      pdf.addImage(data.headerImage.base64DataUrl, format, marginX + 5, y + 5, imgBoxW, imgBoxH);
    } catch {
      pdf.setFontSize(7.5);
      pdf.setTextColor(100, 116, 139);
      pdf.text('[Template Image]', marginX + 10, y + 22);
    }
  }

  let ty = y + 6.5;
  pdf.setFont('helvetica', 'bold');
  pdf.setFontSize(8.5);
  pdf.setTextColor(22, 101, 52);
  pdf.text(
    `DISPATCHED TEMPLATE PREVIEW — ${data.template.name} (${data.template.category})`,
    textX,
    ty,
  );
  ty += 5;

  if (data.template.headerText) {
    pdf.setFont('helvetica', 'bold');
    pdf.setFontSize(8.5);
    pdf.setTextColor(15, 23, 42);
    pdf.text(data.template.headerText, textX, ty);
    ty += 4.5;
  }

  pdf.setFont('helvetica', 'normal');
  pdf.setFontSize(8.5);
  pdf.setTextColor(30, 41, 59);
  pdf.text(bodyLines, textX, ty);
  ty += bodyLines.length * 4 + 1.5;

  if (footerLines.length > 0) {
    pdf.setFont('helvetica', 'italic');
    pdf.setFontSize(7.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(footerLines, textX, ty);
  }

  y += cardHeight + 5;

  // ── Full Delivery Logs Table (ALL rows, no 25-row cap) ──
  const tableRows =
    data.logRows.length > 0
      ? data.logRows.map((r, idx) => [
          String(idx + 1),
          r.clientName || '-',
          r.whatsappNumber || '-',
          r.tier || '-',
          r.deliveryStatus,
          formatExportTimestamp(r.dispatchedAt),
          formatExportTimestamp(r.deliveredAt),
          formatExportTimestamp(r.readAt),
          r.costInr || '-',
          r.errorMessage ? `${r.metaMessageId ? r.metaMessageId + ' | ' : ''}ERR: ${r.errorMessage}` : r.metaMessageId || '-',
        ])
      : [['1', 'No eligible recipients', '-', '-', 'EMPTY', '-', '-', '-', '-', '-']];

  autoTable(pdf, {
    startY: y,
    margin: { left: marginX, right: marginX, bottom: 14 },
    showHead: 'everyPage',
    theme: 'grid',
    head: [
      [
        '#',
        'Client Name',
        'WhatsApp Number',
        'Tier',
        'Status',
        'Sent At',
        'Delivered At',
        'Read At',
        'Cost (INR)',
        'Meta WAMID / Error',
      ],
    ],
    body: tableRows,
    styles: {
      fontSize: 7.5,
      cellPadding: 1.8,
      textColor: [30, 41, 59],
      lineColor: [226, 232, 240],
      lineWidth: 0.1,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: [15, 23, 42],
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 7.5,
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 10, halign: 'right' },
      1: { cellWidth: 42 },
      2: { cellWidth: 28 },
      3: { cellWidth: 18 },
      4: { cellWidth: 22, fontStyle: 'bold' },
      5: { cellWidth: 30 },
      6: { cellWidth: 30 },
      7: { cellWidth: 30 },
      8: { cellWidth: 16, halign: 'right' },
      9: { cellWidth: 47 },
    },
    didParseCell: (hookData) => {
      if (hookData.section === 'body' && hookData.column.index === 4) {
        const statusText = String(hookData.cell.raw || '');
        hookData.cell.styles.textColor = getStatusRgb(statusText);
      }
    },
  });

  // ── Page Numbers Footer ──
  const totalPages = pdf.getNumberOfPages();
  const pageHeight = pdf.internal.pageSize.getHeight();
  for (let p = 1; p <= totalPages; p++) {
    pdf.setPage(p);
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(7.5);
    pdf.setTextColor(100, 116, 139);
    pdf.text(
      `Wealth Transformers India • ${data.name} • Total Recipients: ${data.logRows.length}`,
      marginX,
      pageHeight - 6,
    );
    pdf.text(`Page ${p} of ${totalPages}`, pageWidth - marginX, pageHeight - 6, { align: 'right' });
  }

  return Buffer.from(pdf.output('arraybuffer'));
}
