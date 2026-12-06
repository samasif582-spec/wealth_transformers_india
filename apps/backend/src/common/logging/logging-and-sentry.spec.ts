import { Writable } from 'stream';
import type { ArgumentsHost } from '@nestjs/common';
import pino from 'pino';
import * as Sentry from '@sentry/node';
import { buildPinoHttpConfig, SENSITIVE_REDACT_PATHS } from './pino-config';
import { getRequestContext, runWithRequestContext } from './request-context';
import { GlobalExceptionFilter } from '../filters/global-exception.filter';
import { ChatEventsService, ChatRealtimeEvent } from '../../clients/chat-events.service';

jest.mock('@sentry/node', () => ({
  withScope: jest.fn(),
  captureException: jest.fn(),
}));

describe('B1 Structured Logging & B2 Sentry Integration', () => {
  describe('Pino redaction & config', () => {
    it('strips password, token, authorization, whatsappNumber, email, and body from serialized log JSON', () => {
      const chunks: string[] = [];
      const stream = new Writable({
        write(chunk, _encoding, callback) {
          chunks.push(chunk.toString());
          callback();
        },
      });

      const config = buildPinoHttpConfig();
      const pinoOpts = config.pinoHttp as pino.LoggerOptions;
      const logger = pino(
        {
          level: 'info',
          redact: pinoOpts.redact,
        },
        stream,
      );

      logger.info(
        {
          password: 'top-secret-password',
          token: 'top-secret-token',
          whatsappNumber: '+919876543210',
          email: 'client@example.com',
          body: 'Confidential message body',
          req: {
            headers: {
              authorization: 'Bearer super-secret-jwt',
              cookie: 'session=abc123',
            },
          },
          payload: {
            password: 'nested-password',
            token: 'nested-token',
            accessToken: 'nested-access-token',
            refreshToken: 'nested-refresh-token',
            whatsappNumber: '+919999988888',
            email: 'nested@example.com',
            body: 'Nested message body',
            safeField: 'visible-value',
          },
        },
        'sensitive log test',
      );

      expect(chunks.length).toBe(1);
      const serialized = chunks[0];
      const parsed = JSON.parse(serialized);

      expect(serialized).not.toContain('top-secret-password');
      expect(serialized).not.toContain('top-secret-token');
      expect(serialized).not.toContain('+919876543210');
      expect(serialized).not.toContain('client@example.com');
      expect(serialized).not.toContain('Confidential message body');
      expect(serialized).not.toContain('Bearer super-secret-jwt');
      expect(serialized).not.toContain('session=abc123');
      expect(serialized).not.toContain('nested-password');
      expect(serialized).not.toContain('nested-token');
      expect(serialized).not.toContain('nested-access-token');
      expect(serialized).not.toContain('nested-refresh-token');
      expect(serialized).not.toContain('+919999988888');
      expect(serialized).not.toContain('nested@example.com');
      expect(serialized).not.toContain('Nested message body');

      expect(parsed.password).toBe('[REDACTED]');
      expect(parsed.token).toBe('[REDACTED]');
      expect(parsed.whatsappNumber).toBe('[REDACTED]');
      expect(parsed.email).toBe('[REDACTED]');
      expect(parsed.body).toBe('[REDACTED]');
      expect(parsed.req.headers.authorization).toBe('[REDACTED]');
      expect(parsed.req.headers.cookie).toBe('[REDACTED]');
      expect(parsed.payload.password).toBe('[REDACTED]');
      expect(parsed.payload.token).toBe('[REDACTED]');
      expect(parsed.payload.accessToken).toBe('[REDACTED]');
      expect(parsed.payload.refreshToken).toBe('[REDACTED]');
      expect(parsed.payload.whatsappNumber).toBe('[REDACTED]');
      expect(parsed.payload.email).toBe('[REDACTED]');
      expect(parsed.payload.body).toBe('[REDACTED]');
      expect(parsed.payload.safeField).toBe('visible-value');
      expect(SENSITIVE_REDACT_PATHS).toContain('req.headers.authorization');
    });

    it('generates reqId from x-request-id or randomUUID and populates customProps', () => {
      const config = buildPinoHttpConfig();
      const pinoOpts = config.pinoHttp as {
        genReqId: (req: { headers?: Record<string, string | string[] | undefined> }) => string;
        customProps: (
          req: { url?: string; __startTime?: number },
          res: { statusCode?: number },
        ) => Record<string, unknown>;
      };

      expect(
        pinoOpts.genReqId({ headers: { 'x-request-id': 'req-from-header' } }),
      ).toBe('req-from-header');

      const generated = pinoOpts.genReqId({ headers: {} });
      expect(typeof generated).toBe('string');
      expect(generated.length).toBeGreaterThan(10);

      runWithRequestContext({ reqId: 'ctx-req-123', userId: 'user-456' }, () => {
        expect(getRequestContext()).toEqual({ reqId: 'ctx-req-123', userId: 'user-456' });
        const props = pinoOpts.customProps(
          { url: '/api/v1/clients', __startTime: Date.now() - 15 },
          { statusCode: 200 },
        );
        expect(props.reqId).toBe('ctx-req-123');
        expect(props.userId).toBe('user-456');
        expect(props.route).toBe('/api/v1/clients');
        expect(props.statusCode).toBe(200);
        expect(typeof props.durationMs).toBe('number');
      });
    });
  });

  describe('GlobalExceptionFilter Sentry reqId tagging', () => {
    afterEach(() => {
      jest.clearAllMocks();
    });

    it('tags reqId on Sentry scope when capturing unhandled exceptions', () => {
      const setTagMock = jest.fn();
      const captureSpy = (Sentry.captureException as jest.Mock).mockReturnValue('mock-event-id');
      const withScopeSpy = (Sentry.withScope as jest.Mock).mockImplementation(
        (cb: (scope: { setTag: typeof setTagMock }) => void) => {
          cb({ setTag: setTagMock });
        },
      );

      const filter = new GlobalExceptionFilter('production');
      const jsonMock = jest.fn();
      const statusMock = jest.fn().mockReturnValue({ json: jsonMock });
      const host = {
        switchToHttp: () => ({
          getResponse: () => ({ status: statusMock }),
          getRequest: () => ({ url: '/api/v1/boom' }),
        }),
      } as unknown as ArgumentsHost;

      const err = new Error('Unexpected database failure');

      runWithRequestContext({ reqId: 'req-sentry-999' }, () => {
        filter.catch(err, host);
      });

      expect(withScopeSpy).toHaveBeenCalledTimes(1);
      expect(setTagMock).toHaveBeenCalledWith('reqId', 'req-sentry-999');
      expect(captureSpy).toHaveBeenCalledWith(err);
      expect(statusMock).toHaveBeenCalledWith(500);
    });
  });

  describe('ChatEventsService reqId propagation & graceful shutdown', () => {
    it('attaches reqId from RequestContext in emit() and completes stream on closeAll()', () => {
      const service = new ChatEventsService();
      const received: ChatRealtimeEvent[] = [];
      let completed = false;

      const sub = service.stream().subscribe({
        next: (msg) => received.push(msg.data),
        complete: () => {
          completed = true;
        },
      });

      runWithRequestContext({ reqId: 'sse-req-777' }, () => {
        service.emit({
          type: 'message:new',
          clientId: 'client-1',
        });
      });

      expect(received.some((e) => e.type === 'message:new' && e.reqId === 'sse-req-777')).toBe(
        true,
      );
      expect(completed).toBe(false);

      service.closeAll();
      expect(completed).toBe(true);
      sub.unsubscribe();
    });
  });
});
