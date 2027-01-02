/**
 * Builds the Android app the same way on every machine:
 *   production Angular build (with the AI service's access code compiled in)
 *   → `cap sync android` → optionally the APK(s).
 *
 *   npm run build:android                 # web build + sync
 *   npm run build:android -- --apk=standard   # → LifeOS-standard-debug.apk (no SMS permission)
 *
 * SMS import is postponed (docs/sms-import-postponed.md): the app has no SMS
 * screens in this release, so `--apk=sms` is refused and `--apk=all` builds
 * the standard APK only.
 *
 * AI configuration is internal — users never enter it:
 *  - The AI service address is built into the app
 *    (src/app/core/ai/ai-backend.config.ts). LIFEOS_AI_BACKEND_URL may
 *    override it (a public https:// address).
 *  - The API site's access code (LIFEOS_AI_ACCESS_CODE) is compiled in from
 *    the environment or the git-ignored .env. It is never printed or
 *    committed. It is a usage gate, not a server secret: anything inside an
 *    APK can be extracted, so server secrets (AI_CREDENTIAL_SECRET…) never
 *    come near this script. Without it the app builds, but AI requests from
 *    the APK are refused by the API site.
 * Only these two keys are read from .env.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PROJECT_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const FLAVOR_TASKS = {
  standard: 'assembleStandardDebug',
  sms: 'assembleSmsImportDebug',
};

/** Where Gradle writes a debug APK (names set in android/app/build.gradle). */
export function apkPath(flavor) {
  const dir = flavor === 'sms' ? 'smsImport' : 'standard';
  const label = flavor === 'sms' ? 'SMS' : 'standard';
  return `android/app/build/outputs/apk/${dir}/debug/LifeOS-${label}-debug.apk`;
}

/** SHA-256 (hex) of a file: the value the Play Protect appeal form asks for. */
export function fileSha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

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

/** Reads one key from a .env text (nothing else is read). */
function envFileValue(text, key) {
  for (const line of text.split(/\r?\n/)) {
    const m = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=\\s*(.*)\\s*$`).exec(line);
    if (m) return m[1].replace(/^["']|["']$/g, '').trim();
  }
  return '';
}

/** Reads only LIFEOS_AI_BACKEND_URL from a .env text. */
export function backendUrlFromEnvFile(text) {
  return envFileValue(text, 'LIFEOS_AI_BACKEND_URL');
}

/** A generated access code: 32–128 base64url characters (same rule as the app). */
export function isWellFormedAccessCode(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{32,128}$/.test(value);
}

export function resolveAccessCode(env = process.env, envFileText = null) {
  const raw = env.LIFEOS_AI_ACCESS_CODE?.trim() || (envFileText ? envFileValue(envFileText, 'LIFEOS_AI_ACCESS_CODE') : '');
  if (!raw) return { code: null, problem: 'missing' };
  return isWellFormedAccessCode(raw) ? { code: raw, problem: null } : { code: null, problem: 'invalid' };
}

export function resolveBackendSetting(env = process.env, envFileText = null) {
  const raw = env.LIFEOS_AI_BACKEND_URL?.trim() || (envFileText ? backendUrlFromEnvFile(envFileText) : '');
  if (!raw) return { url: null, problem: 'missing' };
  const url = normalizeBackendUrl(raw);
  return url ? { url, problem: null } : { url: null, problem: 'invalid' };
}

export function ngBuildArgs(url, accessCode = null) {
  const args = ['ng', 'build', '--configuration', 'production'];
  if (url) args.push('--define', `LIFEOS_AI_BACKEND_URL='${url}'`);
  if (accessCode && isWellFormedAccessCode(accessCode)) args.push('--define', `LIFEOS_AI_ACCESS_CODE='${accessCode}'`);
  return args;
}

function run(command, args, cwd = PROJECT_ROOT) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    // Never echo the access code.
    const shown = args.map((a) => (a.startsWith('LIFEOS_AI_ACCESS_CODE=') ? 'LIFEOS_AI_ACCESS_CODE=<hidden>' : a));
    console.error(`\n✕ ${command} ${shown.join(' ')} failed (exit ${result.status ?? 'signal'}).`);
    process.exit(result.status ?? 1);
  }
}

/**
 * APKs to build for an --apk= value. The SMS APK is not part of the active
 * release: its screens are switched off in the app, so it would request
 * READ_SMS without using it.
 */
export function apkFlavorsFor(arg) {
  if (!arg) return { flavors: [] };
  if (arg === 'standard' || arg === 'all') return { flavors: ['standard'] };
  if (arg === 'sms') {
    return {
      error:
        'SMS import is postponed in this release (Play Protect / Google Play SMS restrictions). ' +
        'Only the standard APK is built. To bring SMS import back, follow docs/sms-import-postponed.md.',
    };
  }
  return { error: `Unknown --apk=${arg}. Use --apk=standard.` };
}

function main() {
  const apkArg = process.argv.find((a) => a.startsWith('--apk='))?.slice(6) ?? '';
  const choice = apkFlavorsFor(apkArg);
  if (choice.error) {
    console.error(`✕ ${choice.error}`);
    process.exit(1);
  }
  const flavors = choice.flavors;

  const envFile = join(PROJECT_ROOT, '.env');
  const envText = existsSync(envFile) ? readFileSync(envFile, 'utf8') : null;
  const setting = resolveBackendSetting(process.env, envText);

  if (setting.problem === 'invalid') {
    console.error('✕ LIFEOS_AI_BACKEND_URL must be an https:// address with no path, e.g. https://your-api-site.netlify.app');
    process.exit(1);
  }
  console.log(setting.url ? `AI service address override: ${setting.url}` : 'AI service address: the one built into the app.');

  const access = resolveAccessCode(process.env, envText);
  if (access.problem === 'invalid') {
    console.error('✕ LIFEOS_AI_ACCESS_CODE must be the generated code: 32–128 letters, digits, - or _.');
    process.exit(1);
  }
  if (access.problem === 'missing') {
    console.warn(
      '\n⚠ LIFEOS_AI_ACCESS_CODE is not set (environment or .env).\n' +
        '  The app will build, but the AI service will refuse its AI requests.\n',
    );
  } else {
    console.log('AI service access code: compiled in (not shown).');
  }

  run('npx', ngBuildArgs(setting.url, access.code));
  run('npx', ['cap', 'sync', 'android']);

  // Absolute path: Windows' cmd may not search the working directory for programs.
  const gradlew = join(PROJECT_ROOT, 'android', process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
  for (const f of flavors) run(gradlew, [FLAVOR_TASKS[f]], join(PROJECT_ROOT, 'android'));

  for (const f of flavors) {
    const rel = apkPath(f);
    const abs = join(PROJECT_ROOT, rel);
    if (!existsSync(abs)) {
      console.error(`✕ Expected APK not found: ${rel}`);
      process.exit(1);
    }
    console.log(`APK: ${rel}  (${statSync(abs).size} bytes, SHA-256 ${fileSha256(abs)})`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main();
}
