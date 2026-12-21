/**
 * Netlify build command (netlify.toml) for both LifeOS sites.
 *
 *  - The website (LIFEOS_SITE_ROLE unset): the normal Angular production build.
 *  - The API-only site (LIFEOS_SITE_ROLE=api): no app at all. The publish folder
 *    gets only a placeholder page and robots.txt, so that public site serves
 *    nothing but the AI functions — never the LifeOS frontend.
 *
 * LifeOS keeps financial data on the user's device (IndexedDB), so no build
 * contains any; the API site doesn't even contain the code that reads it.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
export const PUBLISH_DIR = join(PROJECT_ROOT, 'dist', 'demo', 'browser');

export const API_PLACEHOLDER_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>LifeOS AI service</title>
</head>
<body>
<p>This is the LifeOS AI service used by the LifeOS Android app. There is nothing to see here.</p>
</body>
</html>
`;

export const API_ROBOTS_TXT = 'User-agent: *\nDisallow: /\n';

/** The private website's Netlify site name (lifeos-ssv.netlify.app). */
export const WEBSITE_SITE_NAME = 'lifeos-ssv';

export function isApiRole(env = process.env) {
  return env.LIFEOS_SITE_ROLE?.trim() === 'api';
}

/**
 * What to build. On Netlify (NETLIFY=true, SITE_NAME set by Netlify) the full
 * app is built only for the private website; any other site must be the API
 * role, so a new site whose LIFEOS_SITE_ROLE wasn't set yet fails its build
 * instead of publishing LifeOS publicly. Local builds are unaffected.
 */
export function buildPlan(env = process.env) {
  if (isApiRole(env)) return 'api';
  if (env.NETLIFY !== 'true') return 'app';
  const website = env.LIFEOS_WEBSITE_SITE_NAME?.trim() || WEBSITE_SITE_NAME;
  return env.SITE_NAME === website ? 'app' : 'refuse';
}

/** Replaces `dir` with only the placeholder page and robots.txt. */
export function writeApiPlaceholder(dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), API_PLACEHOLDER_HTML);
  writeFileSync(join(dir, 'robots.txt'), API_ROBOTS_TXT);
}

function main() {
  const plan = buildPlan();

  if (plan === 'api') {
    writeApiPlaceholder(PUBLISH_DIR);
    console.log('LIFEOS_SITE_ROLE=api: published the API placeholder only (no app build).');
    return;
  }

  if (plan === 'refuse') {
    console.error(
      `Refusing to build the LifeOS app on Netlify site "${process.env.SITE_NAME ?? ''}": only "${process.env.LIFEOS_WEBSITE_SITE_NAME?.trim() || WEBSITE_SITE_NAME}" may publish it. ` +
        'For the API-only site set LIFEOS_SITE_ROLE=api (Builds and Functions scopes) and redeploy.',
    );
    process.exit(1);
  }

  const result = spawnSync('npx', ['ng', 'build', '--configuration', 'production'], {
    cwd: PROJECT_ROOT,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  process.exit(result.status ?? 1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
