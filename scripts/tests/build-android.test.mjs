/** scripts/build-android.mjs: the AI service address reaches native builds, validated. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { backendUrlFromEnvFile, ngBuildArgs, normalizeBackendUrl, resolveBackendSetting } from '../build-android.mjs';

test('address from the environment wins; .env is the fallback; only that key is read', () => {
  const envFile = 'AI_CREDENTIAL_SECRET=do-not-read-me\nLIFEOS_AI_BACKEND_URL="https://from-file.example/"\n';
  assert.deepEqual(resolveBackendSetting({ LIFEOS_AI_BACKEND_URL: 'https://from-env.example' }, envFile), { url: 'https://from-env.example', problem: null });
  assert.deepEqual(resolveBackendSetting({}, envFile), { url: 'https://from-file.example', problem: null });
  assert.equal(backendUrlFromEnvFile('AI_CREDENTIAL_SECRET=x\n'), '');
});

test('missing → reported (build continues, phone asks); invalid → refused', () => {
  assert.deepEqual(resolveBackendSetting({}, null), { url: null, problem: 'missing' });
  assert.deepEqual(resolveBackendSetting({ LIFEOS_AI_BACKEND_URL: 'http://192.168.1.5:8888' }, null), { url: null, problem: 'invalid' });
  assert.equal(normalizeBackendUrl('https://x.example/api'), null);
});

test('ng build gets the define only when there is an address; never a secret', () => {
  assert.deepEqual(ngBuildArgs(null), ['ng', 'build', '--configuration', 'production']);
  const args = ngBuildArgs('https://lifeos-api.example');
  assert.deepEqual(args.slice(-2), ['--define', "LIFEOS_AI_BACKEND_URL='https://lifeos-api.example'"]);
  assert.ok(!args.join(' ').includes('SECRET'));
});
