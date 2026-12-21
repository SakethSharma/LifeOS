/**
 * Builds the Android app the same way on every machine:
 *   production Angular build (with the AI service address compiled in, when
 *   known) → `cap sync android` → optionally the APK(s).
 *
 *   npm run build:android                 # web build + sync
 *   npm run build:android -- --apk=standard
 *   npm run build:android -- --apk=sms    # the smsImport flavor (READ_SMS)
 *   npm run build:android -- --apk=all
 *
 * The AI service address (LIFEOS_AI_BACKEND_URL) comes from the environment
 * or the git-ignored .env file. It's a public https:// address, not a secret,
 * and the only value read from .env here; no secret is ever compiled in.
 * Without it the APK still works: AI then asks for the address on the phone
 * (Info → AI → Backend access).
 *
 * Why: before this script, only the GitHub workflow passed the address, so a
 * locally built APK had no AI backend at all.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FLAVOR_TASKS = {
  standard: 'assembleStandardDebug',
  sms: 'assembleSmsImportDebug',
};

/** A plain https:// origin (no path, query or credentials), or null. */
export function normalizeBackendUrl(value) {
  const text = (value ?? '').trim().replace(/\/+$/, '');
  if (!text) return null;
  try {
    const url = new URL(text);
    const plain = !url.username && !url.password && !url.search && !url.hash && (url.pathname === '/' || url.pathname === '');
    return url.protocol === 'https:' && plain ? url.origin : null;
  } catch {
    return null;
  }
}

/** Reads only LIFEOS_AI_BACKEND_URL from a .env text. */
export function backendUrlFromEnvFile(text) {
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?LIFEOS_AI_BACKEND_URL\s*=\s*(.*)\s*$/.exec(line);
    if (m) return m[1].replace(/^["']|["']$/g, '').trim();
  }
  return '';
}

export function resolveBackendSetting(env = process.env, envFileText = null) {
  const raw = env.LIFEOS_AI_BACKEND_URL?.trim() || (envFileText ? backendUrlFromEnvFile(envFileText) : '');
  if (!raw) return { url: null, problem: 'missing' };
  const url = normalizeBackendUrl(raw);
  return url ? { url, problem: null } : { url: null, problem: 'invalid' };
}

export function ngBuildArgs(url) {
  const args = ['ng', 'build', '--configuration', 'production'];
  if (url) args.push('--define', `LIFEOS_AI_BACKEND_URL='${url}'`);
  return args;
}

function run(command, args, cwd = PROJECT_ROOT) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`\n✕ ${command} ${args.join(' ')} failed (exit ${result.status ?? 'signal'}).`);
    process.exit(result.status ?? 1);
  }
}

function main() {
  const apkArg = process.argv.find((a) => a.startsWith('--apk='))?.slice(6) ?? '';
  const flavors = apkArg === 'all' ? ['standard', 'sms'] : apkArg ? [apkArg] : [];
  for (const f of flavors) {
    if (!FLAVOR_TASKS[f]) {
      console.error(`Unknown --apk=${f}. Use standard, sms or all.`);
      process.exit(1);
    }
  }

  const envFile = join(PROJECT_ROOT, '.env');
  const setting = resolveBackendSetting(process.env, existsSync(envFile) ? readFileSync(envFile, 'utf8') : null);

  if (setting.problem === 'invalid') {
    console.error('✕ LIFEOS_AI_BACKEND_URL must be an https:// address with no path, e.g. https://lifeos-api.netlify.app');
    process.exit(1);
  }
  if (setting.url) {
    console.log(`AI service address compiled into the app: ${setting.url}`);
  } else {
    console.warn(
      '\n⚠ LIFEOS_AI_BACKEND_URL is not set (environment or .env).\n' +
        '  The app will build, but AI needs the address entered on the phone: Info → AI → Backend access.\n',
    );
  }

  run('npx', ngBuildArgs(setting.url));
  run('npx', ['cap', 'sync', 'android']);

  // Absolute path: Windows' cmd may not search the working directory for programs.
  const gradlew = join(PROJECT_ROOT, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  for (const f of flavors) run(gradlew, [FLAVOR_TASKS[f]], join(PROJECT_ROOT, 'android'));

  for (const f of flavors) {
    const dir = f === 'sms' ? 'smsImport' : 'standard';
    console.log(`APK: android/app/build/outputs/apk/${dir}/debug/app-${dir}-debug.apk`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
