import 'reflect-metadata';
import { AuthController } from '../auth/auth.controller';
import { ClientsController } from '../clients/clients.controller';
import { CampaignsController } from '../campaigns/campaigns.controller';
import { WebhooksController } from '../webhooks/webhooks.controller';

const THROTTLER_LIMIT_KEY = 'THROTTLER:LIMITdefault';
const THROTTLER_TTL_KEY = 'THROTTLER:TTLdefault';
const THROTTLER_SKIP_KEY = 'THROTTLER:SKIPdefault';

function getThrottleMeta(handler: object): { limit: unknown; ttl: unknown } {
  return {
    limit: Reflect.getMetadata(THROTTLER_LIMIT_KEY, handler),
    ttl: Reflect.getMetadata(THROTTLER_TTL_KEY, handler),
  };
}

describe('Throttler Metadata Audit', () => {
  describe('AuthController', () => {
    it('enforces @Throttle on POST /auth/login', () => {
      const meta = getThrottleMeta(AuthController.prototype.login);
      expect(meta.limit).toBe(5);
      expect(meta.ttl).toBe(60000);
    });

    it('enforces @Throttle on POST /auth/refresh', () => {
      const meta = getThrottleMeta(AuthController.prototype.refresh);
      expect(meta.limit).toBe(5);
      expect(meta.ttl).toBe(60000);
    });

    it('enforces @Throttle on POST /auth/totp/setup', () => {
      const meta = getThrottleMeta(AuthController.prototype.setupTotp);
      expect(typeof meta.limit).toBe('number');
      expect(meta.limit as number).toBeGreaterThan(0);
      expect(meta.limit as number).toBeLessThanOrEqual(10);
      expect(meta.ttl).toBe(60000);
    });

    it('enforces @Throttle on POST /auth/totp/verify', () => {
      const meta = getThrottleMeta(AuthController.prototype.verifyTotp);
      expect(typeof meta.limit).toBe('number');
      expect(meta.limit as number).toBeGreaterThan(0);
      expect(meta.limit as number).toBeLessThanOrEqual(10);
      expect(meta.ttl).toBe(60000);
    });
  });

  describe('ClientsController', () => {
    it('enforces @Throttle on POST /clients/import', () => {
      const meta = getThrottleMeta(ClientsController.prototype.importClients);
      expect(meta.limit).toBe(5);
      expect(meta.ttl).toBe(60000);
    });

    it('enforces @Throttle on GET /clients/export', () => {
      const meta = getThrottleMeta(ClientsController.prototype.exportClients);
      expect(meta.limit).toBe(10);
      expect(meta.ttl).toBe(60000);
    });
  });

  describe('CampaignsController', () => {
    it('enforces @Throttle on POST /campaigns (create)', () => {
      const meta = getThrottleMeta(CampaignsController.prototype.create);
      expect(meta.limit).toBe(20);
      expect(meta.ttl).toBe(60000);
    });

    it('enforces @Throttle on POST /campaigns/:id/send (dispatch)', () => {
      const meta = getThrottleMeta(CampaignsController.prototype.dispatch);
      expect(meta.limit).toBe(5);
      expect(meta.ttl).toBe(60000);
    });
  });

  describe('WebhooksController', () => {
    it('does not bypass throttling at the controller class level', () => {
      const classSkip = Reflect.getMetadata(THROTTLER_SKIP_KEY, WebhooksController);
      expect(classSkip).toBeFalsy();
    });

    it('enforces @Throttle on POST /webhooks/meta', () => {
      const meta = getThrottleMeta(WebhooksController.prototype.receiveWebhook);
      expect(meta.limit).toBe(600);
      expect(meta.ttl).toBe(60000);
    });
  });
});
