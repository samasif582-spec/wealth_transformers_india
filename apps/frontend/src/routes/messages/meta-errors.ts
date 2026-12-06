export interface FriendlyMetaError {
  message: string;
  code?: string;
  requiresTemplateWindow?: boolean;
}

const FRONTEND_META_ERROR_MAP: Record<
  string,
  { message: string; requiresTemplateWindow?: boolean }
> = {
  '131026': {
    message: 'Message undeliverable (number not on WhatsApp or unreachable).',
  },
  '131047': {
    message: '24h Customer Service Window closed. Send an approved template.',
    requiresTemplateWindow: true,
  },
  '131049': {
    message: 'Blocked by Meta policy / marketing frequency limit.',
    requiresTemplateWindow: true,
  },
  '131056': {
    message: 'Pair rate limit hit — too many messages to this recipient.',
  },
  '133016': {
    message: 'Account rate limit hit — slow down outbound throughput.',
  },
  '132000': { message: 'Template parameter count mismatch.' },
  '132001': { message: 'Template not found or unapproved for this language.' },
  '132005': { message: 'Template text exceeds Meta length limit.' },
  '132007': { message: 'Template format violates Meta content policy.' },
  '132012': { message: 'Template parameter format mismatch.' },
  '132015': { message: 'Template paused by Meta due to quality feedback.' },
  '132016': { message: 'Template disabled by Meta.' },
  '130429': { message: 'Throughput rate limit exceeded; retry shortly.' },
  AMBIGUOUS_TIMEOUT: {
    message: 'Meta API request timed out; awaiting webhook confirmation.',
  },
};

export function formatMetaFailure(
  errorMessage?: string,
  errorCode?: string,
): FriendlyMetaError {
  const code = errorCode?.trim() || undefined;
  if (code && FRONTEND_META_ERROR_MAP[code]) {
    return {
      message: FRONTEND_META_ERROR_MAP[code].message,
      code,
      requiresTemplateWindow: FRONTEND_META_ERROR_MAP[code].requiresTemplateWindow,
    };
  }
  return {
    message: errorMessage || 'Delivery failed',
    code,
  };
}
