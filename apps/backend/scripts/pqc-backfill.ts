/**
 * Phase 3 — Separate Idempotent Batched PQC Column-Encryption Backfill Script
 *
 * Run manually (NEVER inside container CMD):
 *   npx ts-node --project tsconfig.json -r tsconfig-paths/register scripts/pqc-backfill.ts [--batch-size=100] [--dry-run]
 *
 * Features:
 *   - Idempotent: only processes rows where *_enc IS NULL (or *_hash IS NULL for clients)
 *   - Batched with configurable chunk size (default 100)
 *   - Logs per-batch progress & SHA-256 checksum of processed IDs
 *   - Verifies round-trip decryption on every encrypted row before committing
 *   - Key custody: reads KEM + HMAC keys from env/secrets manager only
 *   - Multi-instance safe: uses `SELECT id FROM ... WHERE ... ORDER BY id ASC LIMIT $1 FOR UPDATE SKIP LOCKED`
 *     inside `prisma.$transaction` per batch so concurrent workers claim disjoint rows with minimal lock scope
 */
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PqcColumnService } from '../src/crypto/pqc-column.service';

export type BackfillTable = 'users' | 'clients' | 'chat_messages';

/**
 * Claims a disjoint batch of row IDs for multi-instance PQC backfill using
 * `SELECT id FROM ... WHERE ... ORDER BY id ASC LIMIT $1 FOR UPDATE SKIP LOCKED`
 * inside an active `prisma.$transaction`. Lock scope is bounded to `batchSize` rows
 * and released as soon as the batch transaction commits.
 */
export async function claimBackfillBatchIds(
  tx: Pick<PrismaClient, '$queryRawUnsafe'>,
  table: BackfillTable,
  whereClause: string,
  batchSize: number,
): Promise<Array<{ id: string }>> {
  const allowedTables: ReadonlySet<BackfillTable> = new Set([
    'users',
    'clients',
    'chat_messages',
  ]);
  if (!allowedTables.has(table)) {
    throw new Error(`Unsupported backfill table: ${table}`);
  }
  const limit = Math.max(1, Math.min(1000, Math.floor(batchSize)));
  const sql = `SELECT id FROM "${table}" WHERE ${whereClause} ORDER BY id ASC LIMIT $1 FOR UPDATE SKIP LOCKED`;
  return tx.$queryRawUnsafe<Array<{ id: string }>>(sql, limit);
}

function parseArg(name: string, fallback: string): string {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
}

async function main(): Promise<void> {
  const batchSize = Math.max(1, Math.min(1000, Number(parseArg('batch-size', '100')) || 100));
  const dryRun = process.argv.includes('--dry-run');
  const reindexBlindIndexes = process.argv.includes('--reindex-blind-indexes');

  const prisma = new PrismaClient();
  const pqc = new PqcColumnService(new ConfigService());

  if (!pqc.isEnabled()) {
    throw new Error(
      'PQC_COLUMN_ENCRYPTION_ENABLED=true with valid PQC_KEM_* and PQC_BLIND_INDEX_KEY is required to run backfill.',
    );
  }

  console.log(
    `🔐 Starting PQC column backfill (kid=${pqc.getActiveKid()}, batchSize=${batchSize}, dryRun=${dryRun}, reindexBlindIndexes=${reindexBlindIndexes})`,
  );

  // 1. Backfill users.totpSecret -> totpSecretEnc
  let userBatches = 0;
  let userTotal = 0;
  while (true) {
    const ids: string[] = [];
    const count = await prisma.$transaction(async (tx) => {
      const claimed = dryRun
        ? await tx.user.findMany({
            where: { totpSecret: { not: null }, totpSecretEnc: null },
            select: { id: true },
            take: batchSize,
            orderBy: { id: 'asc' },
          })
        : await claimBackfillBatchIds(
            tx,
            'users',
            '"totp_secret" IS NOT NULL AND "totp_secret_enc" IS NULL',
            batchSize,
          );
      if (claimed.length === 0) return 0;
      const users = await tx.user.findMany({
        where: { id: { in: claimed.map((r) => r.id) } },
        select: { id: true, totpSecret: true },
        orderBy: { id: 'asc' },
      });

      for (const u of users) {
        if (!u.totpSecret) continue;
        const enc = pqc.encryptColumn(u.totpSecret, 'users', u.id)!;
        if (pqc.decryptColumn(enc.ciphertext, 'users', u.id) !== u.totpSecret) {
          throw new Error(`Verification failed for users:${u.id}`);
        }
        if (!dryRun) {
          await tx.user.update({
            where: { id: u.id },
            data: { totpSecretEnc: enc.ciphertext, totpSecretKid: enc.kid },
          });
        }
        ids.push(u.id);
      }
      return users.length;
    });
    if (count === 0) break;
    userBatches++;
    userTotal += ids.length;
    const checksum = crypto.createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 16);
    console.log(`[users] batch=${userBatches} count=${ids.length} total=${userTotal} checksum=${checksum}`);
    if (dryRun) break;
  }

  // 2. Backfill clients PII (whatsappNumber, email, dateOfBirth) + blind indexes
  let clientBatches = 0;
  let clientTotal = 0;
  let clientCursor: string | undefined;
  while (true) {
    const batchDigestTokens: string[] = [];
    const processedCount = await prisma.$transaction(async (tx) => {
      const clients =
        dryRun || reindexBlindIndexes
          ? await tx.client.findMany({
              where: reindexBlindIndexes
                ? {}
                : {
                    OR: [{ whatsappNumberEnc: null }, { whatsappNumberHash: null }],
                  },
              ...(clientCursor ? { cursor: { id: clientCursor }, skip: 1 } : {}),
              select: {
                id: true,
                whatsappNumber: true,
                whatsappNumberEnc: true,
                email: true,
                dateOfBirth: true,
              },
              take: batchSize,
              orderBy: { id: 'asc' },
            })
          : await (async () => {
              const claimed = await claimBackfillBatchIds(
                tx,
                'clients',
                '("whatsapp_number_enc" IS NULL OR "whatsapp_number_hash" IS NULL)',
                batchSize,
              );
              if (claimed.length === 0) return [];
              return tx.client.findMany({
                where: { id: { in: claimed.map((r) => r.id) } },
                select: {
                  id: true,
                  whatsappNumber: true,
                  whatsappNumberEnc: true,
                  email: true,
                  dateOfBirth: true,
                },
                orderBy: { id: 'asc' },
              });
            })();
      if (clients.length === 0) return 0;
      clientCursor = clients[clients.length - 1].id;

      for (const c of clients) {
        const waHash = pqc.computePhoneBlindIndex(c.whatsappNumber)!;
        const emailHash = c.email ? pqc.computeBlindIndex(c.email) : null;

        if (reindexBlindIndexes && c.whatsappNumberEnc) {
          if (!dryRun) {
            await tx.client.update({
              where: { id: c.id },
              data: {
                whatsappNumberHash: waHash,
                emailHash,
              },
            });
          }
        } else {
          const waEnc = pqc.encryptColumn(c.whatsappNumber, 'clients', c.id)!;
          const emailEnc = c.email ? pqc.encryptColumn(c.email, 'clients', c.id) : null;
          const dobIso = c.dateOfBirth ? c.dateOfBirth.toISOString().slice(0, 10) : null;
          const dobEnc = dobIso ? pqc.encryptColumn(dobIso, 'clients', c.id) : null;

          if (pqc.decryptColumn(waEnc.ciphertext, 'clients', c.id) !== c.whatsappNumber) {
            throw new Error(`Verification failed for clients:${c.id}`);
          }

          if (!dryRun) {
            await tx.client.update({
              where: { id: c.id },
              data: {
                whatsappNumberHash: waHash,
                whatsappNumberEnc: waEnc.ciphertext,
                emailHash,
                emailEnc: emailEnc?.ciphertext ?? null,
                dateOfBirthEnc: dobEnc?.ciphertext ?? null,
                piiKid: waEnc.kid,
              },
            });
          }
        }
        batchDigestTokens.push(`${c.id}:${waHash}`);
      }
      return clients.length;
    });
    if (processedCount === 0) break;
    clientBatches++;
    clientTotal += batchDigestTokens.length;
    const checksum = crypto
      .createHash('sha256')
      .update(batchDigestTokens.join('|'))
      .digest('hex')
      .slice(0, 16);
    console.log(
      `[clients] batch=${clientBatches} count=${batchDigestTokens.length} total=${clientTotal} checksum=${checksum}`,
    );
    if (dryRun) break;
  }

  // 3. Backfill chat_messages.body -> body_enc
  let msgBatches = 0;
  let msgTotal = 0;
  while (true) {
    const ids: string[] = [];
    const processedCount = await prisma.$transaction(async (tx) => {
      const msgs = dryRun
        ? await tx.chatMessage.findMany({
            where: { bodyEnc: null },
            select: { id: true, body: true },
            take: batchSize,
            orderBy: { id: 'asc' },
          })
        : await (async () => {
            const claimed = await claimBackfillBatchIds(
              tx,
              'chat_messages',
              '"body_enc" IS NULL',
              batchSize,
            );
            if (claimed.length === 0) return [];
            return tx.chatMessage.findMany({
              where: { id: { in: claimed.map((r) => r.id) } },
              select: { id: true, body: true },
              orderBy: { id: 'asc' },
            });
          })();
      if (msgs.length === 0) return 0;

      for (const m of msgs) {
        const enc = pqc.encryptColumn(m.body, 'chat_messages', m.id)!;
        if (pqc.decryptColumn(enc.ciphertext, 'chat_messages', m.id) !== m.body) {
          throw new Error(`Verification failed for chat_messages:${m.id}`);
        }
        if (!dryRun) {
          await tx.chatMessage.update({
            where: { id: m.id },
            data: { bodyEnc: enc.ciphertext, bodyKid: enc.kid },
          });
        }
        ids.push(m.id);
      }
      return msgs.length;
    });
    if (processedCount === 0) break;
    msgBatches++;
    msgTotal += ids.length;
    const checksum = crypto.createHash('sha256').update(ids.join(',')).digest('hex').slice(0, 16);
    console.log(`[chat_messages] batch=${msgBatches} count=${ids.length} total=${msgTotal} checksum=${checksum}`);
    if (dryRun) break;
  }

  console.log(
    `✅ Backfill finished (users=${userTotal}, clients=${clientTotal}, chat_messages=${msgTotal}, dryRun=${dryRun})`,
  );
  await prisma.$disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('❌ PQC backfill failed:', err);
    process.exit(1);
  });
}
