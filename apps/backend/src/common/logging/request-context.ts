import { AsyncLocalStorage } from 'async_hooks';

export interface RequestContext {
  reqId: string;
  userId?: string;
}

export const requestContextStorage = new AsyncLocalStorage<RequestContext>();

/**
 * Execute `fn` within an AsyncLocalStorage request context.
 */
export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return requestContextStorage.run(context, fn);
}

/**
 * Retrieve the active request context for the current async execution chain.
 */
export function getRequestContext(): RequestContext | undefined {
  return requestContextStorage.getStore();
}
