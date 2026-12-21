import { handleAiRequest, readBackendEnv, safeConsoleLog } from '../ai/handlers';

// Every LifeOS AI route: POST /api/ai/{connect,test,models,chat,extract}, and GET/POST /api/ai/health.
export default (request: Request): Promise<Response> =>
  handleAiRequest(request, { env: readBackendEnv(process.env), fetch, log: safeConsoleLog });

/**
 * One function so that one rate-limit rule covers every AI route (the Free plan
 * allows 2 code-based rules per project). With `path` set, Netlify serves the
 * function only at these paths — not at /.netlify/functions/ai — so the limit
 * can't be bypassed. Netlify reads this block statically: literals only.
 * https://docs.netlify.com/manage/security/secure-access-to-sites/rate-limiting/
 */
export const config = {
  path: ['/api/ai/health', '/api/ai/connect', '/api/ai/test', '/api/ai/models', '/api/ai/chat', '/api/ai/extract'],
  rateLimit: {
    windowLimit: 30,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
