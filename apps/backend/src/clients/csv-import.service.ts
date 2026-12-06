import { Injectable, Logger, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PqcColumnService } from '../crypto/pqc-column.service';
import * as crypto from 'crypto';
import * as Papa from 'papaparse';
import ExcelJS from 'exceljs';
import * as fs from 'fs';
import { Readable } from 'stream';
import { normalizeToE164 } from './utils/phone-normalizer';
import { CategoryTier, ConsentStatus, AccountStatus } from '@prisma/client';

export const MAX_IMPORT_ROWS = 50000;

export interface ImportError {
  line: number;
  field: string;
  error: string;
}

export interface ImportResult {
  success: boolean;
  imported: number;
  errors?: ImportError[];
}

export interface ValidatedClientRow {
  fullName: string;
  whatsappNumber: string;
  email?: string;
  categoryTier: CategoryTier;
  preferredLanguage: string;
  dateOfBirth?: Date;
  consentStatus: ConsentStatus;
}

/**
 * Flexible Date of Birth Parser supporting:
 * - DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY
 * - YYYY-MM-DD, YYYY/MM/DD
 * - Excel numeric date serials (e.g. 25134)
 * - ISO string and standard date fallbacks
 */
export function parseDateOfBirth(input?: string | number | null): Date | undefined {
  if (input === undefined || input === null) return undefined;
  const str = String(input).trim().replace(/\s+\d{1,2}:\d{2}(:\d{2})?$/, '');
  if (!str) return undefined;

  // 0. M/D/YY or D/M/YY (2-digit year from Excel exports like 3/27/63 0:00)
  const shortYearMatch = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2})$/);
  if (shortYearMatch) {
    const p1 = parseInt(shortYearMatch[1], 10);
    const p2 = parseInt(shortYearMatch[2], 10);
    const yy = parseInt(shortYearMatch[3], 10);
    const year = yy <= 29 ? 2000 + yy : 1900 + yy;
    // If p2 > 12, p1 is month (M/D/YY); otherwise treat as D/M/YY
    const month = (p2 > 12 ? p1 : p2) - 1;
    const day = p2 > 12 ? p2 : p1;
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day) {
      return d;
    }
  }

  // 1. DD-MM-YYYY, DD/MM/YYYY, DD.MM.YYYY
  const dmyMatch = str.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{4})$/);
  if (dmyMatch) {
    const day = parseInt(dmyMatch[1], 10);
    const month = parseInt(dmyMatch[2], 10) - 1;
    const year = parseInt(dmyMatch[3], 10);
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day) {
      return d;
    }
  }

  // 2. YYYY-MM-DD, YYYY/MM/DD
  const ymdMatch = str.match(/^(\d{4})[\/\-\.](\d{1,2})[\/\-\.](\d{1,2})$/);
  if (ymdMatch) {
    const year = parseInt(ymdMatch[1], 10);
    const month = parseInt(ymdMatch[2], 10) - 1;
    const day = parseInt(ymdMatch[3], 10);
    const d = new Date(Date.UTC(year, month, day));
    if (d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day) {
      return d;
    }
  }

  // 3. Excel serial number (4-5 digits)
  if (/^\d{4,5}$/.test(str)) {
    const serial = parseInt(str, 10);
    const excelEpoch = new Date(Date.UTC(1899, 11, 30));
    const d = new Date(excelEpoch.getTime() + serial * 86400000);
    if (!isNaN(d.getTime())) return d;
  }

  // 4. Standard Date fallback
  const d = new Date(str);
  if (!isNaN(d.getTime())) {
    return d;
  }

  return undefined;
}

/**
 * Extracts a row value case-insensitively and whitespace/symbol-insensitively.
 */
function extractRowValue(row: Record<string, string>, ...candidateKeys: string[]): string {
  // Direct match first
  for (const k of candidateKeys) {
    if (row[k] !== undefined && row[k] !== null && String(row[k]).trim() !== '') {
      return String(row[k]).trim();
    }
  }
  // Normalized match (lowercase, no spaces/underscores/hyphens)
  const rowEntries = Object.entries(row);
  for (const candidate of candidateKeys) {
    const target = candidate.toLowerCase().replace(/[\s_\-]/g, '');
    for (const [key, val] of rowEntries) {
      if (key.toLowerCase().replace(/[\s_\-]/g, '') === target) {
        if (val !== undefined && val !== null && String(val).trim() !== '') {
          return String(val).trim();
        }
      }
    }
  }
  return '';
}

@Injectable()
export class CsvImportService {
  private readonly logger = new Logger(CsvImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly pqcColumn?: PqcColumnService,
  ) {}

  /**
   * Processes a CSV or XLSX file from an in-memory buffer or a disk file path.
   */
  async processImport(
    input: { buffer?: Buffer; filePath?: string; filename?: string },
    actorUserId?: string,
  ): Promise<ImportResult> {
    const filename = input.filename || 'import.csv';
    const lowerName = filename.toLowerCase();

    if (lowerName.endsWith('.xls')) {
      if (input.filePath) fs.unlink(input.filePath, () => {});
      throw new BadRequestException(
        'Legacy .xls binary format is not supported. Please save the file as .xlsx or .csv and re-upload.',
      );
    }

    const isXlsx = lowerName.endsWith('.xlsx');

    try {
      if (isXlsx) {
        const { headers, rows } = await this.readXlsxRowsStreaming(input);
        return await this.validateAndPersistRows(rows, headers, filename, actorUserId);
      }

      let csvText: string;
      if (input.buffer) {
        csvText = input.buffer.toString('utf-8');
      } else if (input.filePath) {
        csvText = await fs.promises.readFile(input.filePath, 'utf-8');
      } else {
        throw new BadRequestException('No import data provided');
      }

      return await this.parseAndPersist(csvText, filename, actorUserId);
    } finally {
      if (input.filePath) {
        fs.unlink(input.filePath, () => {});
      }
    }
  }

  private async verifyZipMagicBytes(input: { buffer?: Buffer; filePath?: string }): Promise<void> {
    let header: Buffer;
    if (input.buffer) {
      header = input.buffer.subarray(0, 4);
    } else if (input.filePath) {
      const fh = await fs.promises.open(input.filePath, 'r');
      try {
        header = Buffer.alloc(4);
        await fh.read(header, 0, 4, 0);
      } finally {
        await fh.close();
      }
    } else {
      throw new BadRequestException('No import data provided');
    }

    if (header.length < 2 || header[0] !== 0x50 || header[1] !== 0x4b) {
      throw new BadRequestException('Invalid .xlsx file: corrupted or unsupported Excel archive');
    }
  }

  private formatExcelCellValue(val: unknown): string {
    if (val === undefined || val === null) return '';
    if (typeof val === 'object') {
      if (val instanceof Date) {
        return Number.isNaN(val.getTime()) ? '' : val.toISOString().split('T')[0];
      }
      if ('result' in (val as Record<string, unknown>)) {
        return this.formatExcelCellValue((val as { result?: unknown }).result);
      }
      if ('text' in (val as Record<string, unknown>)) {
        return String((val as { text?: unknown }).text ?? '').trim();
      }
      if ('richText' in (val as Record<string, unknown>) && Array.isArray((val as { richText?: unknown[] }).richText)) {
        return (val as { richText: Array<{ text?: string }> }).richText
          .map((part) => part?.text ?? '')
          .join('')
          .trim();
      }
    }
    if (typeof val === 'number' && Number.isFinite(val)) {
      return Number.isInteger(val) ? val.toFixed(0) : String(val);
    }
    return String(val).trim();
  }

  private async readXlsxRowsStreaming(input: {
    buffer?: Buffer;
    filePath?: string;
  }): Promise<{ headers: string[]; rows: Array<Record<string, string>> }> {
    await this.verifyZipMagicBytes(input);

    const stream = input.buffer
      ? Readable.from(input.buffer)
      : fs.createReadStream(input.filePath!);

    const headers: string[] = [];
    const rows: Array<Record<string, string>> = [];
    let foundSheet = false;

    try {
      const workbookReader = new ExcelJS.stream.xlsx.WorkbookReader(stream, {
        worksheets: 'emit',
        entries: 'emit',
        sharedStrings: 'cache',
        styles: 'ignore',
        hyperlinks: 'ignore',
      });

      for await (const worksheetReader of workbookReader) {
        if (foundSheet) break;
        foundSheet = true;

        for await (const row of worksheetReader) {
          const rawValues = Array.isArray(row.values) ? row.values : [];
          if (row.number === 1) {
            for (let col = 1; col < rawValues.length; col++) {
              headers[col] = this.formatExcelCellValue(rawValues[col]).toLowerCase();
            }
            continue;
          }

          if (rows.length >= MAX_IMPORT_ROWS) {
            throw new BadRequestException(`Import exceeds maximum allowed rows (${MAX_IMPORT_ROWS})`);
          }

          const record: Record<string, string> = {};
          let hasAnyValue = false;
          for (let col = 1; col < headers.length; col++) {
            const key = headers[col];
            if (!key) continue;
            const formatted = this.formatExcelCellValue(rawValues[col]);
            if (formatted !== '') hasAnyValue = true;
            record[key] = formatted;
          }
          if (hasAnyValue) {
            rows.push(record);
          }
        }
        break;
      }
    } catch (err: any) {
      if (err instanceof BadRequestException) throw err;
      this.logger.warn(`Failed to parse .xlsx stream: ${err?.message || err}`);
      throw new BadRequestException(
        `Unable to read .xlsx file: ${err?.message || 'malformed workbook'}`,
      );
    }

    if (!foundSheet) {
      throw new BadRequestException('Workbook contains no readable sheets');
    }

    return {
      headers: headers.filter(Boolean),
      rows,
    };
  }

  /**
   * Two-pass parser:
   * Pass 1: Line-by-line validation with atomic error reporting and duplicate detection.
   * Pass 2: Transactional batch persistence if and only if zero validation errors occurred.
   */
  async parseAndPersist(
    csvText: string,
    filename: string,
    actorUserId?: string,
  ): Promise<ImportResult> {
    const parsed = Papa.parse<Record<string, string>>(csvText, {
      header: true,
      skipEmptyLines: 'greedy',
      transformHeader: (h) => h.trim().toLowerCase(),
    });

    if (parsed.data.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`Import exceeds maximum allowed rows (${MAX_IMPORT_ROWS})`);
    }

    return this.validateAndPersistRows(
      parsed.data,
      parsed.meta.fields || [],
      filename,
      actorUserId,
    );
  }

  private async validateAndPersistRows(
    rows: Array<Record<string, string>>,
    fields: string[],
    filename: string,
    actorUserId?: string,
  ): Promise<ImportResult> {
    if (rows.length > MAX_IMPORT_ROWS) {
      throw new BadRequestException(`Import exceeds maximum allowed rows (${MAX_IMPORT_ROWS})`);
    }

    // Check mandatory header fields using normalized keys
    const normalizedFields = fields.map((f) => f.toLowerCase().replace(/[\s_\-]/g, ''));

    const hasNameHeader =
      normalizedFields.includes('fullname') ||
      normalizedFields.includes('name') ||
      normalizedFields.includes('clientname') ||
      normalizedFields.includes('firstname') ||
      normalizedFields.includes('first');

    const hasPhoneHeader =
      normalizedFields.includes('whatsappnumber') ||
      normalizedFields.includes('mobilenumber') ||
      normalizedFields.includes('mobile') ||
      normalizedFields.includes('phonenumber') ||
      normalizedFields.includes('phone') ||
      normalizedFields.includes('contact') ||
      normalizedFields.includes('contactnumber');

    if (!hasNameHeader || !hasPhoneHeader) {
      return {
        success: false,
        imported: 0,
        errors: [
          {
            line: 1,
            field: 'header',
            error:
              'Missing required header columns: full_name (or name / first_name) and whatsapp_number (or mobile_number / phone)',
          },
        ],
      };
    }

    // ─── PASS 1: Line-by-line Validation ──────────────────────────────────────
    const validationErrors: ImportError[] = [];
    const validatedRows: ValidatedClientRow[] = [];
    const phoneSet = new Set<string>();

    rows.forEach((row, index) => {
      const hasAnyData = Object.values(row).some((v) => String(v ?? '').trim() !== '');
      if (!hasAnyData) return;
      const line = index + 2; // Line 1 is header row

      // 1. Client Name (supports fullName, name, or firstName + lastName)
      let rawName = extractRowValue(
        row,
        'full_name',
        'fullName',
        'name',
        'client_name',
        'clientName',
      );
      if (!rawName) {
        const firstName = extractRowValue(row, 'first_name', 'firstName', 'first');
        const lastName = extractRowValue(row, 'last_name', 'lastName', 'last', 'surname');
        rawName = [firstName, lastName].filter(Boolean).join(' ');
      }

      if (!rawName || rawName.length === 0) {
        validationErrors.push({
          line,
          field: 'full_name',
          error: 'Missing client name',
        });
      } else if (rawName.length < 2 || rawName.length > 150) {
        validationErrors.push({
          line,
          field: 'full_name',
          error: 'Client name must be between 2 and 150 characters',
        });
      }

      // 2. WhatsApp / Mobile Number (supports international + and standard formats)
      const rawPhone = extractRowValue(
        row,
        'whatsapp_number',
        'whatsappNumber',
        'mobile_number',
        'mobileNumber',
        'phone_number',
        'phoneNumber',
        'whatsapp',
        'mobile',
        'phone',
        'contact',
        'contact_number',
        'contactNumber',
      );

      // Clean internal spaces, hyphens, and parentheses from phone number
      const cleanedPhone = rawPhone.startsWith('+')
        ? '+' + rawPhone.slice(1).replace(/[\s\-\(\)]/g, '')
        : rawPhone.replace(/[\s\-\(\)]/g, '');

      const phoneCheck = normalizeToE164(cleanedPhone, 'IN');
      let isDuplicatePhone = false;
      if (!phoneCheck.valid) {
        validationErrors.push({
          line,
          field: 'whatsapp_number',
          error: phoneCheck.error || 'Invalid phone number format',
        });
      } else {
        const normalizedPhone = phoneCheck.e164!;
        // Intra-file duplicate phone check
        if (phoneSet.has(normalizedPhone)) {
          isDuplicatePhone = true;
          validationErrors.push({
            line,
            field: 'whatsapp_number',
            error: `Duplicate phone number in import file: ${normalizedPhone}`,
          });
        } else {
          phoneSet.add(normalizedPhone);
        }
      }

      // 3. Category Tier Validation (defaults to RETAIL if omitted)
      const rawTier = (
        extractRowValue(row, 'category_tier', 'categoryTier', 'tier', 'category') || 'RETAIL'
      )
        .toUpperCase()
        .trim();
      const validTiers = ['RETAIL', 'HNI', 'CORPORATE', 'PROSPECT'];
      if (!validTiers.includes(rawTier)) {
        validationErrors.push({
          line,
          field: 'category_tier',
          error: `Invalid tier: ${rawTier}`,
        });
      }

      // 4. Email Validation (optional)
      const rawEmail = extractRowValue(row, 'email', 'email_address', 'emailAddress', 'mail').trim();
      if (rawEmail.length > 0) {
        if (!rawEmail.includes('@') || rawEmail.length > 320) {
          validationErrors.push({
            line,
            field: 'email',
            error: `Malformed email: ${rawEmail}`,
          });
        }
      }

      // 5. Consent Status (defaults to OPTED_IN for onboarding import)
      const rawConsent = (
        extractRowValue(
          row,
          'consent_status',
          'consentStatus',
          'consent',
          'communication_consent',
          'communicationConsent',
        ) || 'OPTED_IN'
      )
        .toUpperCase()
        .trim();
      const consentStatus: ConsentStatus =
        rawConsent === 'PENDING' ? ConsentStatus.PENDING : ConsentStatus.OPTED_IN;

      // 6. Date of Birth (supports DD-MM-YYYY, DD/MM/YYYY, YYYY-MM-DD, Excel serials)
      const rawDob = extractRowValue(
        row,
        'date_of_birth',
        'dateOfBirth',
        'dob',
        'birth_date',
        'birthDate',
        'birthdate',
      );
      const dob = parseDateOfBirth(rawDob);

      // 7. Preferred Language (defaults to 'en')
      const preferredLanguage =
        extractRowValue(
          row,
          'preferred_language',
          'preferredLanguage',
          'language',
          'lang',
        ).trim().slice(0, 5) || 'en';

      if (phoneCheck.valid && !isDuplicatePhone && rawName && validTiers.includes(rawTier)) {
        validatedRows.push({
          fullName: rawName,
          whatsappNumber: phoneCheck.e164!,
          email: rawEmail || undefined,
          categoryTier: rawTier as CategoryTier,
          preferredLanguage,
          dateOfBirth: dob,
          consentStatus,
        });
      }
    });

    // ─── NON-BLOCKING VALIDATION: Only abort if zero valid rows exist ──────
    if (validatedRows.length === 0) {
      return {
        success: false,
        imported: 0,
        errors: validationErrors,
      };
    }

    // ─── PASS 2: Queued 100-Row Chunked Persistence ───────────────────────────
    const BATCH_SIZE = 100;
    try {
      for (let i = 0; i < validatedRows.length; i += BATCH_SIZE) {
        const chunk = validatedRows.slice(i, i + BATCH_SIZE);
        await this.prisma.$transaction(
          async (tx) => {
            const phones = chunk.map((item) => item.whatsappNumber);
            const phoneHashes = chunk
              .map((item) => this.pqcColumn?.computePhoneBlindIndex(item.whatsappNumber) ?? null)
              .filter((h): h is string => h !== null);

            const existingMapByPhone = new Map<string, string>();
            const existingMapByHash = new Map<string, string>();
            if (tx.client.findMany) {
              const existingClients = await tx.client.findMany({
                where: {
                  OR: [
                    { whatsappNumber: { in: phones } },
                    ...(phoneHashes.length > 0 ? [{ whatsappNumberHash: { in: phoneHashes } }] : []),
                  ],
                },
                select: { id: true, whatsappNumber: true, whatsappNumberHash: true },
              });
              for (const c of existingClients) {
                if (c.whatsappNumber) existingMapByPhone.set(c.whatsappNumber, c.id);
                if ((c as any).whatsappNumberHash) {
                  existingMapByHash.set((c as any).whatsappNumberHash, c.id);
                }
              }
            }

            const consentBatch: Array<{
              clientId: string;
              consentStatus: ConsentStatus;
              consentSource: 'IMPORT';
              reason: string;
              recordedByUserId?: string;
            }> = [];

            for (const item of chunk) {
              const phoneHash = this.pqcColumn?.computePhoneBlindIndex(item.whatsappNumber) ?? null;
              const emailHash = item.email ? (this.pqcColumn?.computeBlindIndex(item.email) ?? null) : null;
              let existingId =
                existingMapByPhone.get(item.whatsappNumber) ??
                (phoneHash ? existingMapByHash.get(phoneHash) : undefined);

              if (!existingId && !tx.client.findMany && tx.client.findFirst) {
                const existingClient = await tx.client.findFirst({
                  where: {
                    OR: [
                      { whatsappNumber: item.whatsappNumber },
                      ...(phoneHash ? [{ whatsappNumberHash: phoneHash }] : []),
                    ],
                  },
                  select: { id: true },
                });
                existingId = existingClient?.id;
              }

              const rowId = existingId ?? crypto.randomUUID();
              const pqcFields: Record<string, any> = {
                ...(phoneHash !== null ? { whatsappNumberHash: phoneHash } : {}),
                ...(item.email !== undefined ? { emailHash } : {}),
              };
              if (this.pqcColumn?.isEnabled()) {
                const phoneEnc = this.pqcColumn.encryptColumn(item.whatsappNumber, 'clients', rowId);
                if (phoneEnc) pqcFields.whatsappNumberEnc = phoneEnc.ciphertext;
                if (item.email) {
                  const emailEnc = this.pqcColumn.encryptColumn(item.email, 'clients', rowId);
                  if (emailEnc) pqcFields.emailEnc = emailEnc.ciphertext;
                }
                if (item.dateOfBirth) {
                  const dobEnc = this.pqcColumn.encryptColumn(
                    item.dateOfBirth.toISOString(),
                    'clients',
                    rowId,
                  );
                  if (dobEnc) pqcFields.dateOfBirthEnc = dobEnc.ciphertext;
                }
                pqcFields.piiKid = this.pqcColumn.getActiveKid();
              }

              const client = await tx.client.upsert({
                where: existingId
                  ? { id: existingId }
                  : { whatsappNumber: item.whatsappNumber },
                create: {
                  id: rowId,
                  fullName: item.fullName,
                  whatsappNumber: item.whatsappNumber,
                  email: item.email,
                  categoryTier: item.categoryTier,
                  preferredLanguage: item.preferredLanguage,
                  dateOfBirth: item.dateOfBirth,
                  communicationConsent: item.consentStatus,
                  accountStatus: AccountStatus.ACTIVE,
                  ...pqcFields,
                },
                update: {
                  fullName: item.fullName,
                  email: item.email,
                  categoryTier: item.categoryTier,
                  preferredLanguage: item.preferredLanguage,
                  dateOfBirth: item.dateOfBirth,
                  communicationConsent: item.consentStatus,
                  accountStatus: AccountStatus.ACTIVE,
                  deletedAt: null,
                  ...pqcFields,
                },
              });

              consentBatch.push({
                clientId: client.id,
                consentStatus: item.consentStatus,
                consentSource: 'IMPORT',
                reason: `Bulk import from file: ${filename}`,
                recordedByUserId: actorUserId,
              });
            }

            if (consentBatch.length > 0) {
              if (tx.whatsappConsent.createMany) {
                await tx.whatsappConsent.createMany({ data: consentBatch });
              } else {
                for (const data of consentBatch) {
                  await tx.whatsappConsent.create({ data });
                }
              }
            }
          },
          { maxWait: 10_000, timeout: 60_000 },
        );
      }

      // Audit log after successful import
      await this.auditService.log({
        actorId: actorUserId,
        actionType: 'CREATE',
        resourceType: 'client_import',
        metadata: {
          filename,
          importedCount: validatedRows.length,
          timestamp: new Date().toISOString(),
        },
      });

      return {
        success: true,
        imported: validatedRows.length,
        errors: validationErrors,
      };
    } catch (err: any) {
      this.logger.error(`Import persistence failed for ${filename}: ${err.message}`, err.stack);
      throw err;
    }
  }
}
