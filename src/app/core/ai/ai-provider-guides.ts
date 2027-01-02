import type { AiProviderChoice, AiProviderId } from './ai-contract';
import { AI_PROVIDER_IDS, OLLAMA_PROVIDER, isAiProviderId } from './ai-contract';

/** Where AI setup lives. Deep links: /info#ai-connect and /info#ai-key-guide. */
export const AI_SETUP_ROUTE = '/info';

/** Opens "Connect AI to LifeOS" on the Info page. */
export const AI_CONNECT_FRAGMENT = 'ai-connect';

/** Opens "How to Get Your AI API Key" (the carousel) on the Info page. */
export const AI_KEY_GUIDE_FRAGMENT = 'ai-key-guide';

/** Which picture a setup step shows. Illustrations are drawn by the carousel (no real screenshots or keys). */
export type GuideIllustration = 'open-site' | 'find-keys' | 'create-key' | 'copy-key' | 'paste-key';

/** One visual-first step: a short title and its picture, plus an optional link. */
export interface GuideStep {
  title: string;
  illustration: GuideIllustration;
  /** Text shown in the illustration's address bar / highlight, if any. */
  illustrationText?: string;
  link?: { label: string; url: string };
}

export interface AiProviderInfo {
  id: AiProviderId;
  /** Full name, e.g. "Google Gemini API". */
  label: string;
  /** Used in "Connected to …". */
  shortName: string;
  company: string;
  keyPlaceholder: string;
  keysUrl: string;
  /** Official billing / usage-credits page. The only URL "Open Usage Credits" may open. */
  billingUrl: string;
  steps: GuideStep[];
}

// Official provider URLs only — checked against each provider's documentation.
// ai.google.dev → API keys / Billing.
const GEMINI_STUDIO = 'https://aistudio.google.com/';
const GEMINI_KEYS = 'https://aistudio.google.com/apikey';
const GEMINI_BILLING = 'https://aistudio.google.com/billing';
// console.anthropic.com now redirects (301) to platform.claude.com.
const ANTHROPIC_CONSOLE = 'https://platform.claude.com/';
const ANTHROPIC_KEYS = 'https://platform.claude.com/settings/keys';
const ANTHROPIC_BILLING = 'https://platform.claude.com/settings/billing';

const PASTE_STEP: GuideStep = { title: 'Paste it in LifeOS and tap Save & Test', illustration: 'paste-key' };

export const AI_PROVIDERS: AiProviderInfo[] = [
  {
    id: 'gemini',
    label: 'Google Gemini API',
    shortName: 'Google Gemini',
    company: 'Google',
    keyPlaceholder: 'AIza...',
    keysUrl: GEMINI_KEYS,
    billingUrl: GEMINI_BILLING,
    steps: [
      {
        title: 'Open Google AI Studio and sign in',
        illustration: 'open-site',
        illustrationText: 'aistudio.google.com',
        link: { label: 'Open Google AI Studio', url: GEMINI_STUDIO },
      },
      {
        title: 'Open "Get API key"',
        illustration: 'find-keys',
        illustrationText: 'Get API key',
        link: { label: 'Go to API keys', url: GEMINI_KEYS },
      },
      { title: 'Create an API key', illustration: 'create-key', illustrationText: '+ Create API key' },
      { title: 'Copy the key', illustration: 'copy-key', illustrationText: 'AIza••••••••••' },
      PASTE_STEP,
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude API',
    shortName: 'Anthropic Claude',
    company: 'Anthropic',
    keyPlaceholder: 'sk-ant-...',
    keysUrl: ANTHROPIC_KEYS,
    billingUrl: ANTHROPIC_BILLING,
    steps: [
      {
        title: 'Open the Claude Console and sign in',
        illustration: 'open-site',
        illustrationText: 'platform.claude.com',
        link: { label: 'Open Claude Console', url: ANTHROPIC_CONSOLE },
      },
      {
        title: 'Open API keys',
        illustration: 'find-keys',
        illustrationText: 'API keys',
        link: { label: 'Go to API keys', url: ANTHROPIC_KEYS },
      },
      { title: 'Create a key', illustration: 'create-key', illustrationText: '+ Create Key' },
      { title: 'Copy the key', illustration: 'copy-key', illustrationText: 'sk-ant-••••••••••' },
      PASTE_STEP,
    ],
  },
];

export function getProviderInfo(id: AiProviderId): AiProviderInfo {
  return AI_PROVIDERS.find((p) => p.id === id) ?? AI_PROVIDERS[0];
}

export const OLLAMA_INFO = {
  label: 'Ollama (local)',
  shortName: 'Ollama',
  downloadUrl: 'https://ollama.com/download',
  libraryUrl: 'https://ollama.com/library',
} as const;

/** Full display name for any selectable provider, e.g. "Google Gemini API" or "Ollama (local)". */
export function providerLabel(id: AiProviderChoice): string {
  return id === OLLAMA_PROVIDER ? OLLAMA_INFO.label : getProviderInfo(id).label;
}

/** Short display name, e.g. "Google Gemini" or "Ollama". */
export function providerShortName(id: AiProviderChoice): string {
  return id === OLLAMA_PROVIDER ? OLLAMA_INFO.shortName : getProviderInfo(id).shortName;
}

/** True when requests go to a cloud provider (so financial context leaves the device). */
export function isCloudProvider(id: AiProviderChoice | null): id is AiProviderId {
  return isAiProviderId(id);
}

/**
 * The official billing page for a provider. Looked up from the fixed list
 * above only — never built from user input or key values.
 */
export function getBillingUrl(id: AiProviderChoice): string | null {
  return isAiProviderId(id) && AI_PROVIDER_IDS.includes(id) ? getProviderInfo(id).billingUrl : null;
}
