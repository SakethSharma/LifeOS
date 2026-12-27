/** scripts/build-android.mjs: the AI service address reaches native builds, validated. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apkFlavorsFor, apkPath, backendUrlFromEnvFile, fileSha256, ngBuildArgs, normalizeBackendUrl, resolveBackendSetting } from '../build-android.mjs';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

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

test('APK names are clear and match the Gradle output names', () => {
  assert.equal(apkPath('standard'), 'android/app/build/outputs/apk/standard/debug/LifeOS-standard-debug.apk');
  assert.equal(apkPath('sms'), 'android/app/build/outputs/apk/smsImport/debug/LifeOS-SMS-debug.apk');
});

test('SHA-256 for the Play Protect appeal is the plain file hash', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'lifeos-sha-')), 'x.apk');
  writeFileSync(file, 'abc');
  assert.equal(fileSha256(file), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('only the standard APK is built while SMS import is postponed', () => {
  assert.deepEqual(apkFlavorsFor(''), { flavors: [] });
  assert.deepEqual(apkFlavorsFor('standard'), { flavors: ['standard'] });
  assert.deepEqual(apkFlavorsFor('all'), { flavors: ['standard'] });
  assert.match(apkFlavorsFor('sms').error ?? '', /postponed.*docs\/sms-import-postponed\.md/);
  assert.match(apkFlavorsFor('nope').error ?? '', /Unknown --apk=nope/);
});
