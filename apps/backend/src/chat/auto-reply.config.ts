export interface FaqRule {
  id: string;
  title: string;
  keywords: string[];
  response: string;
  enabled: boolean;
}

export interface AutoReplyConfig {
  enabled: boolean;
  greetingTriggers: string[];
  greetingMessage: string;
  fallbackMessage: string;
  maxUnescortedTurns: number;
  escalationKeywords: string[];
  escalationMessage: string;
  stopConfirmationMessage: string;
  startConfirmationMessage: string;
  faqRules: FaqRule[];
}

export const AUTO_REPLY_SETTING_KEY = 'auto_reply_config';

export const DEFAULT_AUTO_REPLY_CONFIG: AutoReplyConfig = {
  enabled: true,
  greetingTriggers: ['hi', 'hello', 'hey', 'namaste', 'good morning', 'good evening'],
  greetingMessage:
    'Hello! Welcome to Wealth Transformers India Pvt Ltd. 🌟\n\nHow can we assist you with your investment journey today? You can ask about our account opening process, research reports, wealth solutions, or customer services.',
  fallbackMessage:
    'Thank you for reaching out to Wealth Transformers India Pvt Ltd! We have received your message.\n\nYou can ask about account opening, market timings, or research reports, or reply "AGENT" if you would like to speak with our support desk.',
  maxUnescortedTurns: 3,
  escalationKeywords: [
    'STOCK TIP',
    'CALL OPTION',
    'PUT OPTION',
    'FNO',
    'F&O',
    'SURE SHOT',
    'GUARANTEED RETURN',
    'PROFIT SHARING',
    'LOSS',
    'COMPLAINT',
    'DISPUTE',
    'SEBI COMPLAINT',
    'SCORES',
    'REFUND',
    'LEGAL',
    'FRAUD',
    'CHEATING',
    'HUMAN',
    'AGENT',
    'TALK TO PERSON',
    'MANAGER',
    'AUTHORITY',
    'ESCALATE',
    'PORTFOLIO REVIEW',
    'DIRECTOR',
  ],
  escalationMessage: `Dear Client,

Thank you for reaching out to Wealth Transformers India Pvt Ltd.

For personalized investment advisory, SEBI compliance queries, or detailed account support, please connect directly with our designated authority desk:

📞 **Support Desk:** ${process.env.SUPPORT_PHONE || '+91 22 6987 5400'}
📧 **Compliance & Support:** ${process.env.SUPPORT_EMAIL || 'support@wealthtransformers.in'}
🕒 **Hours:** Monday – Friday, 9:00 AM – 6:00 PM IST

A senior representative will review your message and assist you shortly.`,
  stopConfirmationMessage:
    'You have been unsubscribed from Wealth Transformers WhatsApp updates. Reply START anytime to re-subscribe.',
  startConfirmationMessage:
    'Thank you! You are now subscribed to Wealth Transformers WhatsApp updates. Reply STOP anytime to opt out.',
  faqRules: [
    {
      id: 'faq-account-opening',
      title: 'Account Opening & KYC',
      keywords: ['account', 'open', 'demat', 'kyc'],
      response:
        'To open an investment or demat account with Wealth Transformers, please keep your PAN, Aadhaar, and bank details ready. Our onboarding team will guide you through e-KYC verification. Reply "AGENT" to have an onboarding specialist call you.',
      enabled: true,
    },
    {
      id: 'faq-market-hours',
      title: 'Market & Desk Hours',
      keywords: ['timing', 'hours', 'holiday', 'market open'],
      response:
        'Our Wealth Desk operates Monday through Friday from 9:00 AM to 6:00 PM IST (aligned with NSE/BSE trading hours).',
      enabled: true,
    },
    {
      id: 'faq-research-reports',
      title: 'Research Reports & Newsletters',
      keywords: ['research', 'report', 'newsletter', 'recommendation'],
      response:
        'We publish SEBI-compliant weekly market insights and portfolio newsletters for our clients. Please note that specific stock recommendations or personalized portfolio reviews require connecting with our registered advisory desk.',
      enabled: true,
    },
  ],
};

function sanitizeStringArray(value: unknown, fallback: string[], uppercase = false): string[] {
  if (!Array.isArray(value)) return fallback;
  const cleaned = value
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)
    .map((item) => (uppercase ? item.toUpperCase() : item));
  return cleaned.length > 0 ? Array.from(new Set(cleaned)) : fallback;
}

export function normalizeAutoReplyConfig(raw: unknown): AutoReplyConfig {
  if (!raw || typeof raw !== 'object') {
    return DEFAULT_AUTO_REPLY_CONFIG;
  }
  const input = raw as Partial<AutoReplyConfig>;
  const faqRules: FaqRule[] = Array.isArray(input.faqRules)
    ? input.faqRules
        .filter((rule): rule is FaqRule => Boolean(rule && typeof rule === 'object'))
        .map((rule, idx) => ({
          id: typeof rule.id === 'string' && rule.id.trim() ? rule.id.trim() : `faq-${idx + 1}`,
          title: typeof rule.title === 'string' && rule.title.trim() ? rule.title.trim() : `FAQ Rule ${idx + 1}`,
          keywords: sanitizeStringArray(rule.keywords, []),
          response: typeof rule.response === 'string' ? rule.response.trim() : '',
          enabled: typeof rule.enabled === 'boolean' ? rule.enabled : true,
        }))
        .filter((rule) => rule.keywords.length > 0 && rule.response.length > 0)
    : DEFAULT_AUTO_REPLY_CONFIG.faqRules;

  const maxTurns =
    typeof input.maxUnescortedTurns === 'number' &&
    Number.isFinite(input.maxUnescortedTurns) &&
    input.maxUnescortedTurns >= 1 &&
    input.maxUnescortedTurns <= 15
      ? Math.floor(input.maxUnescortedTurns)
      : DEFAULT_AUTO_REPLY_CONFIG.maxUnescortedTurns;

  return {
    enabled: typeof input.enabled === 'boolean' ? input.enabled : DEFAULT_AUTO_REPLY_CONFIG.enabled,
    greetingTriggers: sanitizeStringArray(
      input.greetingTriggers,
      DEFAULT_AUTO_REPLY_CONFIG.greetingTriggers,
    ),
    greetingMessage:
      typeof input.greetingMessage === 'string' && input.greetingMessage.trim()
        ? input.greetingMessage.trim()
        : DEFAULT_AUTO_REPLY_CONFIG.greetingMessage,
    fallbackMessage:
      typeof input.fallbackMessage === 'string' && input.fallbackMessage.trim()
        ? input.fallbackMessage.trim()
        : DEFAULT_AUTO_REPLY_CONFIG.fallbackMessage,
    maxUnescortedTurns: maxTurns,
    escalationKeywords: sanitizeStringArray(
      input.escalationKeywords,
      DEFAULT_AUTO_REPLY_CONFIG.escalationKeywords,
      true,
    ),
    escalationMessage:
      typeof input.escalationMessage === 'string' && input.escalationMessage.trim()
        ? input.escalationMessage.trim()
        : DEFAULT_AUTO_REPLY_CONFIG.escalationMessage,
    stopConfirmationMessage:
      typeof input.stopConfirmationMessage === 'string' && input.stopConfirmationMessage.trim()
        ? input.stopConfirmationMessage.trim()
        : DEFAULT_AUTO_REPLY_CONFIG.stopConfirmationMessage,
    startConfirmationMessage:
      typeof input.startConfirmationMessage === 'string' && input.startConfirmationMessage.trim()
        ? input.startConfirmationMessage.trim()
        : DEFAULT_AUTO_REPLY_CONFIG.startConfirmationMessage,
    faqRules,
  };
}
