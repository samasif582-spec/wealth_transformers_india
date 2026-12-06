export interface MappedMetaError {
  code: string;
  friendlyMessage: string;
  requiresTemplateWindow?: boolean;
}

const META_ERROR_CATALOG: Record<string, { friendlyMessage: string; requiresTemplateWindow?: boolean }> = {
  '131026': {
    friendlyMessage: 'Message undeliverable: recipient number is not on WhatsApp or cannot receive messages.',
  },
  '131047': {
    friendlyMessage: '24h Customer Service Window closed. Send an approved WhatsApp template to re-engage.',
    requiresTemplateWindow: true,
  },
  '131049': {
    friendlyMessage: 'Blocked by Meta ecosystem policy limit to protect user engagement.',
    requiresTemplateWindow: true,
  },
  '131056': {
    friendlyMessage: 'Pair rate limit reached: too many messages sent to this recipient recently.',
  },
  '133016': {
    friendlyMessage: 'Account rate limit reached: too many requests sent in a short window.',
  },
  '132000': {
    friendlyMessage: 'Template parameter count mismatch.',
  },
  '132001': {
    friendlyMessage: 'WhatsApp template does not exist or is not approved in this language.',
  },
  '132005': {
    friendlyMessage: 'Template translated text exceeds maximum length.',
  },
  '132007': {
    friendlyMessage: 'Template format violates Meta content policy.',
  },
  '132012': {
    friendlyMessage: 'Template parameter format mismatch (invalid variable value).',
  },
  '132015': {
    friendlyMessage: 'Template is currently paused by Meta due to quality feedback.',
  },
  '132016': {
    friendlyMessage: 'Template is disabled by Meta.',
  },
  '130429': {
    friendlyMessage: 'Throughput rate limit exceeded; retry shortly.',
  },
};

export function mapMetaStatusError(rawError?: {
  code?: string | number;
  title?: string;
  message?: string;
  error_data?: { details?: string };
}): MappedMetaError | null {
  if (!rawError) return null;
  const code = rawError.code !== undefined && rawError.code !== null ? String(rawError.code) : 'META_ERROR';
  const catalog = META_ERROR_CATALOG[code];
  const fallback =
    rawError.error_data?.details ||
    rawError.message ||
    rawError.title ||
    'Message delivery failed';
  return {
    code,
    friendlyMessage: catalog ? catalog.friendlyMessage : fallback,
    requiresTemplateWindow: catalog?.requiresTemplateWindow,
  };
}
