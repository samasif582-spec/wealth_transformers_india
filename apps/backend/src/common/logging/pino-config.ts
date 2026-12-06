import { randomUUID } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';
import type { Params } from 'nestjs-pino';
import { getRequestContext } from './request-context';

/**
 * Sensitive field paths redacted from all Pino structured logs.
 * Covers HTTP auth/cookie headers as well as top-level and nested PII,
 * credentials, message bodies, and PQC/KEM/blind-index material.
 */
export const SENSITIVE_REDACT_PATHS: string[] = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
  '*.password',
  '*.token',
  '*.accessToken',
  '*.refreshToken',
  '*.secret',
  '*.body',
  '*.whatsappNumber',
  '*.email',
  '*.dateOfBirth',
  '*.pqc*',
  '*.kem*',
  '*.blindIndex*',
  // Top-level & 2-level nested variants for fast-redact compatibility
  'password',
  'token',
  'accessToken',
  'refreshToken',
  'secret',
  'body',
  'whatsappNumber',
  'email',
  'dateOfBirth',
  'pqc',
  'kem',
  'blindIndex',
  'blindIndexKey',
  '*.*.password',
  '*.*.token',
  '*.*.accessToken',
  '*.*.refreshToken',
  '*.*.secret',
  '*.*.body',
  '*.*.whatsappNumber',
  '*.*.email',
  '*.*.dateOfBirth',
  '*.pqcEnvelope',
  '*.kemCiphertext',
  '*.blindIndexKey',
  '*.emailHash',
  '*.whatsappHash',
];

type RequestWithContext = IncomingMessage & {
  id?: string | number | object;
  originalUrl?: string;
  route?: { path?: string };
  user?: { id?: string; sub?: string };
  __startTime?: number;
};

/**
 * Build `nestjs-pino` LoggerModule configuration with JSON output in production,
 * request ID propagation, sensitive field redaction, and structured HTTP metadata.
 */
export function buildPinoHttpConfig(): Params {
  const nodeEnv = process.env['NODE_ENV'] ?? 'development';
  const isProd = nodeEnv === 'production';
  const level = process.env['LOG_LEVEL'] || (isProd ? 'info' : 'debug');

  return {
    pinoHttp: {
      level,
      redact: {
        paths: SENSITIVE_REDACT_PATHS,
        censor: '[REDACTED]',
      },
      genReqId: (req: IncomingMessage): string => {
        const typedReq = req as RequestWithContext;
        if (typeof typedReq.id === 'string' && typedReq.id.trim().length > 0) {
          return typedReq.id.trim();
        }
        const header = req.headers?.['x-request-id'];
        if (typeof header === 'string' && header.trim().length > 0) {
          return header.trim();
        }
        if (Array.isArray(header) && typeof header[0] === 'string' && header[0].trim().length > 0) {
          return header[0].trim();
        }
        return randomUUID();
      },
      customProps: (req: IncomingMessage, res: ServerResponse): Record<string, unknown> => {
        const typedReq = req as RequestWithContext;
        const ctx = getRequestContext();
        const reqId =
          ctx?.reqId ??
          (typeof typedReq.id === 'string' ? typedReq.id : undefined);
        const userId = ctx?.userId ?? typedReq.user?.id ?? typedReq.user?.sub;
        const route = typedReq.route?.path ?? typedReq.originalUrl ?? req.url;
        const durationMs =
          typeof typedReq.__startTime === 'number'
            ? Date.now() - typedReq.__startTime
            : undefined;

        return {
          ...(reqId ? { reqId } : {}),
          ...(userId ? { userId } : {}),
          ...(route ? { route } : {}),
          statusCode: res.statusCode,
          ...(durationMs !== undefined ? { durationMs } : {}),
        };
      },
    },
  };
}
