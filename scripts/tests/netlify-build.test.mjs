/**
 * The Netlify build script: the API-only site must publish no LifeOS frontend.
 * Run with: npm run test:ai
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { API_PLACEHOLDER_HTML, WEBSITE_SITE_NAME, buildPlan, isApiRole, writeApiPlaceholder } from '../netlify-build.mjs';

test('plan: on Netlify the app is built only for the private website; other sites must be the API role', () => {
  assert.equal(WEBSITE_SITE_NAME, 'lifeos-ssv');
  assert.equal(buildPlan({ NETLIFY: 'true', SITE_NAME: 'lifeos-ssv' }), 'app');
  assert.equal(buildPlan({ NETLIFY: 'true', SITE_NAME: 'lifeos-ssv-api', LIFEOS_SITE_ROLE: 'api' }), 'api');

  // A new site whose role isn't set yet must not publish the app.
  for (const SITE_NAME of ['lifeos-ssv-api', 'someone-else', '', undefined]) {
    assert.equal(buildPlan({ NETLIFY: 'true', SITE_NAME }), 'refuse', String(SITE_NAME));
  }

  assert.equal(buildPlan({ NETLIFY: 'true', SITE_NAME: 'renamed', LIFEOS_WEBSITE_SITE_NAME: 'renamed' }), 'app');
  // Local and CI (APK) builds aren't on Netlify.
  assert.equal(buildPlan({}), 'app');
  assert.equal(buildPlan({ LIFEOS_SITE_ROLE: 'api' }), 'api');
});

test('role: only LIFEOS_SITE_ROLE=api selects the API placeholder', () => {
  assert.equal(isApiRole({ LIFEOS_SITE_ROLE: 'api' }), true);
  assert.equal(isApiRole({ LIFEOS_SITE_ROLE: ' api ' }), true);
  for (const value of [undefined, '', 'app', 'API', 'apis']) {
    assert.equal(isApiRole({ LIFEOS_SITE_ROLE: value }), false, String(value));
  }
});

test('api placeholder: replaces any previous app build with just index.html and robots.txt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'lifeos-api-publish-'));

  try {
    // Pretend an app build was there before.
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'main-ABC.js'), 'app code');
    writeFileSync(join(dir, 'ngsw-worker.js'), 'service worker');
    writeFileSync(join(dir, 'manifest.webmanifest'), '{}');

    writeApiPlaceholder(dir);

    assert.deepEqual(readdirSync(dir).sort(), ['index.html', 'robots.txt']);
    const html = readFileSync(join(dir, 'index.html'), 'utf8');
    assert.equal(html, API_PLACEHOLDER_HTML);
    assert.ok(!/<script|<link|src=|href=/i.test(html), 'loads nothing');
    assert.match(html, /noindex/);
    assert.equal(readFileSync(join(dir, 'robots.txt'), 'utf8'), 'User-agent: *\nDisallow: /\n');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('api placeholder: no financial or personal data, no app strings', () => {
  for (const word of ['transaction', 'salary', 'balance', 'income', 'expense', 'dexie', 'indexeddb', 'credential', 'apiKey']) {
    assert.ok(!API_PLACEHOLDER_HTML.toLowerCase().includes(word.toLowerCase()), word);
  }
});

