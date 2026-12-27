import type { Diagnosis } from './ai-diagnostics';

/**
 * "Is AI ready on this phone?" — the four things the Android app needs, in
 * the order the user sets them up. Pure, so it is tested without Angular.
 *
 *   1. AI service address — the API-only LifeOS AI site (public, not secret).
 *   2. Access code        — the owner's code for that site (secret, on this phone only).
 *   3. Connection check   — the last "Check connection" result, if any.
 *   4. AI provider key    — the user's own OpenAI/Gemini/… key, connected
 *                           through the service (stored here only sealed).
 */
export type ReadinessState = 'ok' | 'todo' | 'fail';

export interface ReadinessItem {
  id: 'address' | 'access-code' | 'connection' | 'provider';
  label: string;
  state: ReadinessState;
  detail: string;
}

export interface Readiness {
  ready: boolean;
  headline: string;
  items: ReadinessItem[];
}

export interface ReadinessInput {
  addressHost: string | null;
  addressFromBuild: boolean;
  accessCodeSaved: boolean;
  providerConnected: boolean;
  providerLabel: string | null;
  lastCheck: Diagnosis | null;
}

export function aiReadiness(input: ReadinessInput): Readiness {
  const address: ReadinessItem = input.addressHost
    ? { id: 'address', label: 'AI service address', state: 'ok', detail: `${input.addressHost}${input.addressFromBuild ? ' (built into this app)' : ''}` }
    : {
        id: 'address',
        label: 'AI service address',
        state: 'todo',
        detail: 'Not set. Enter the address of your API-only LifeOS AI site on Netlify (it ends in .netlify.app).',
      };

  const accessCode: ReadinessItem = input.accessCodeSaved
    ? { id: 'access-code', label: 'Access code', state: 'ok', detail: 'Saved on this phone.' }
    : {
        id: 'access-code',
        label: 'Access code',
        state: 'todo',
        detail: 'Not entered. It is the code you generated when you set AI_ACCESS_CODE_SHA256 on that site — not your provider API key.',
      };

  const check = input.lastCheck;
  // A provider problem is reported on the provider line; the service itself is fine then.
  const serviceOk = !!check && (check.ok || check.code === 'NO_PROVIDER' || check.code === 'PROVIDER_ERROR');
  const connection: ReadinessItem = !check
    ? { id: 'connection', label: 'Connection to the AI service', state: 'todo', detail: 'Not checked yet. Tap "Check connection".' }
    : serviceOk
      ? { id: 'connection', label: 'Connection to the AI service', state: 'ok', detail: 'The service answered and accepted the access code.' }
      : { id: 'connection', label: 'Connection to the AI service', state: 'fail', detail: check.title };

  const providerFailed = !!check && check.code === 'PROVIDER_ERROR';
  const provider: ReadinessItem = input.providerConnected && !providerFailed
    ? { id: 'provider', label: 'AI provider key', state: 'ok', detail: `${input.providerLabel ?? 'Provider'} connected.` }
    : providerFailed
      ? { id: 'provider', label: 'AI provider key', state: 'fail', detail: check.title }
      : {
          id: 'provider',
          label: 'AI provider key',
          state: 'todo',
          detail: 'Not connected on this phone. Paste your OpenAI / Gemini / … key under "AI providers" below. Keys saved on another device don\'t carry over.',
        };

  const items = [address, accessCode, connection, provider];
  const ready = address.state === 'ok' && accessCode.state === 'ok' && provider.state === 'ok' && connection.state !== 'fail';
  const firstOpen = items.find((i) => i.state !== 'ok');
  const headline = ready
    ? connection.state === 'ok'
      ? 'AI is ready to use.'
      : 'Everything is set. Tap "Check connection" to confirm.'
    : `Next: ${firstOpen?.label ?? 'finish setup'}.`;
  return { ready, headline, items };
}
