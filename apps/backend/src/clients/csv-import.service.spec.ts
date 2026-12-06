import { BadRequestException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { CsvImportService } from './csv-import.service';

describe('CsvImportService (streaming XLSX & batched persistence)', () => {
  const createMocks = () => {
    const upsert = jest.fn(async ({ create }: any) => ({ id: create.id }));
    const findMany = jest.fn(async () => []);
    const createMany = jest.fn(async ({ data }: any) => ({ count: data.length }));
    const tx = {
      client: { findMany, upsert },
      whatsappConsent: { createMany },
    };
    const prisma = {
      $transaction: jest.fn(async (cb: any, _opts?: any) => cb(tx)),
    } as any;
    const audit = { log: jest.fn().mockResolvedValue(undefined) } as any;
    return { prisma, audit, upsert, findMany, createMany };
  };

  it('rejects legacy .xls files with BadRequestException', async () => {
    const { prisma, audit } = createMocks();
    const service = new CsvImportService(prisma, audit);
    await expect(
      service.processImport({ buffer: Buffer.from('fake-xls'), filename: 'clients.xls' }, 'user-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects malformed .xlsx files without ZIP magic bytes cleanly', async () => {
    const { prisma, audit } = createMocks();
    const service = new CsvImportService(prisma, audit);
    await expect(
      service.processImport({ buffer: Buffer.from('not-a-zip'), filename: 'clients.xlsx' }, 'user-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('streams valid .xlsx workbook and batches findMany + createMany per chunk', async () => {
    const { prisma, audit, findMany, upsert, createMany } = createMocks();
    const service = new CsvImportService(prisma, audit);

    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Clients');
    ws.addRow(['full_name', 'whatsapp_number', 'category_tier', 'email']);
    ws.addRow(['Aarav Mehta', '+919876543210', 'HNI', 'aarav@example.com']);
    ws.addRow(['Diya Sharma', '+919876543211', 'RETAIL', 'diya@example.com']);
    const buffer = Buffer.from(await wb.xlsx.writeBuffer());

    const result = await service.processImport({ buffer, filename: 'clients.xlsx' }, 'user-1');

    expect(result.success).toBe(true);
    expect(result.imported).toBe(2);
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(createMany).toHaveBeenCalledTimes(1);
    expect(createMany.mock.calls[0][0].data).toHaveLength(2);
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), {
      maxWait: 10_000,
      timeout: 60_000,
    });
  });
});
