import { buildPooledDatabaseUrl } from './prisma.service';

describe('buildPooledDatabaseUrl', () => {
  const origEnv = process.env;

  beforeEach(() => {
    process.env = { ...origEnv };
    delete process.env.PRISMA_CONNECTION_LIMIT;
    delete process.env.PRISMA_POOL_TIMEOUT;
  });

  afterAll(() => {
    process.env = origEnv;
  });

  it('appends default connection_limit=10 and pool_timeout=10 to a bare URL', () => {
    const raw = 'postgresql://user:pass@localhost:5432/whatsapp_db';
    const result = buildPooledDatabaseUrl(raw);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('connection_limit')).toBe('10');
    expect(parsed.searchParams.get('pool_timeout')).toBe('10');
  });

  it('preserves existing query parameters such as sslmode=require', () => {
    const raw = 'postgresql://user:pass@db.example.com:5432/prod?sslmode=require&schema=public';
    const result = buildPooledDatabaseUrl(raw);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('sslmode')).toBe('require');
    expect(parsed.searchParams.get('schema')).toBe('public');
    expect(parsed.searchParams.get('connection_limit')).toBe('10');
    expect(parsed.searchParams.get('pool_timeout')).toBe('10');
  });

  it('does not overwrite existing connection_limit or pool_timeout in the URL', () => {
    const raw =
      'postgresql://user:pass@localhost:5432/db?sslmode=require&connection_limit=25&pool_timeout=30';
    const result = buildPooledDatabaseUrl(raw, 5, 5);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('sslmode')).toBe('require');
    expect(parsed.searchParams.get('connection_limit')).toBe('25');
    expect(parsed.searchParams.get('pool_timeout')).toBe('30');
  });

  it('appends only the missing pool parameter when one is already present', () => {
    const raw = 'postgresql://user:pass@localhost:5432/db?connection_limit=15';
    const result = buildPooledDatabaseUrl(raw, 8, 20);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('connection_limit')).toBe('15');
    expect(parsed.searchParams.get('pool_timeout')).toBe('20');
  });

  it('uses explicit connectionLimit and poolTimeoutSec arguments when provided', () => {
    const raw = 'postgresql://user:pass@localhost:5432/db';
    const result = buildPooledDatabaseUrl(raw, 12, 15);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('connection_limit')).toBe('12');
    expect(parsed.searchParams.get('pool_timeout')).toBe('15');
  });

  it('reads defaults from PRISMA_CONNECTION_LIMIT and PRISMA_POOL_TIMEOUT env vars', () => {
    process.env.PRISMA_CONNECTION_LIMIT = '18';
    process.env.PRISMA_POOL_TIMEOUT = '22';

    const raw = 'postgresql://user:pass@localhost:5432/db';
    const result = buildPooledDatabaseUrl(raw);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('connection_limit')).toBe('18');
    expect(parsed.searchParams.get('pool_timeout')).toBe('22');
  });

  it('falls back to 10 when env vars are invalid or non-positive', () => {
    process.env.PRISMA_CONNECTION_LIMIT = 'not-a-number';
    process.env.PRISMA_POOL_TIMEOUT = '-5';

    const raw = 'postgresql://user:pass@localhost:5432/db';
    const result = buildPooledDatabaseUrl(raw);
    const parsed = new URL(result);

    expect(parsed.searchParams.get('connection_limit')).toBe('10');
    expect(parsed.searchParams.get('pool_timeout')).toBe('10');
  });

  it('returns empty or unparseable URLs unchanged without throwing', () => {
    expect(buildPooledDatabaseUrl('')).toBe('');
    expect(buildPooledDatabaseUrl('   ')).toBe('   ');
    expect(buildPooledDatabaseUrl('not a valid url')).toBe('not a valid url');
  });
});
