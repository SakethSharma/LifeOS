# LifeOS
LifeOS – Your all-in-one personal life management app to track finances, health, habits, tasks, and insights in one place.

## Money: ordinary finance and credit card finance

Every figure is worked out from your transactions. The rules live in one place,
`src/app/core/utilities/credit-card.util.ts`, and `calculateSummary` in
`src/app/core/utilities/analytics.util.ts` uses them. LifeOS keeps two separate
sets of figures:

| Transaction | Ordinary income / expenses | Total Balance (bank, UPI, cash) | Card outstanding |
|---|---|---|---|
| Ordinary income | + income | + amount | – |
| Ordinary expense | + expense | − amount | – |
| Card purchase (Credit Card → Making a Credit Card Purchase) | – (card spending) | – | + amount on that card |
| Card bill payment (Credit Card → Paying Credit Card Bill, paid from bank, UPI or cash) | – (never spending) | − amount | − amount on that card |
| Card refund (Credit Card → Refund credited to the card) | – (not income) | – | − amount on that card |

### Cards

- **Registering cards:** in Settings → Credit Cards, enter a name and a credit
  limit only. LifeOS never asks what you owe.
- **Outstanding** = purchases − repayments − refunds recorded in LifeOS. It
  never shows below 0; anything paid beyond that shows as a credit balance.
- **Available credit** = limit − outstanding, between 0 and the limit.
  Utilization = outstanding ÷ limit. Over-limit spending is reported as such.
- **Payments above the outstanding:** the form asks before saving one.
- **Deleting a card that has transactions:** it is archived instead, so its
  history and figures stay. It can be restored.
- **Where the figures show:**
  - Home shows the bank/cash figures and card outstanding side by side.
  - The Dashboard keeps ordinary charts and categories apart from its
    Credit Card Finance section.
  - Trips count card purchases as trip spending without touching the trip's
    cash or online balance.

### Older records

- **Before any card tracking:** a Credit Card expense with no card details
  stays an ordinary expense. LifeOS never reinterprets it.
- **From the previous version (card name, no registered card):** listed as
  "not linked" in Settings until you link it to a card yourself.

## Trips: Active, Upcoming, Completed

A trip's status comes from its dates on this device's local calendar
(`tripLifecycle` in `src/app/core/utilities/trip.util.ts`):

- **Completed**: its end date is before today, or you ended it with End Trip.
- **Upcoming**: it starts after today.
- **Active**: everything else. That includes trips with no end date, and trips
  ending today until the day is over.

Nothing is stored or archived: completed trips stay editable and count in
analytics. Reopen Trip makes a completed trip active again by clearing its end
date.

## AI setup (bring your own key)

AI Insights and the salary document reader use the user's own API keys for the
**OpenAI API**, the **Google Gemini API**, and/or the **Anthropic Claude API**,
or **Ollama** running on the user's own computer (no key, no per-request
charges). LifeOS ships no shared key and never pays for AI usage. ChatGPT,
Claude, and Gemini app subscriptions are separate products and don't include
API access.

Users can connect several providers (each keeps its own key) and choose which
one answers. A failed request is never silently retried through another
provider.

### How it works

```
App (browser / Android)  ──HTTPS──▶  LifeOS AI backend (Netlify Functions)  ──▶  OpenAI / Gemini / Anthropic
                                     netlify/functions/ai.mts
```

- **Connect**: the user pastes a key in **Info → AI Insights → Connect AI to LifeOS**. The app
  sends it once to `/api/ai/connect`. The backend makes a real, free call to
  the provider (a model listing) to check it, then encrypts the key with
  AES-256-GCM using `AI_CREDENTIAL_SECRET` and returns that sealed token plus
  a masked hint (`sk-••••••••1234`).
- **Unverified saves**: if the provider check can't finish (timeout, provider
  down, rate limit), the key is still sealed and saved, but marked "Not
  tested". A key the provider rejects is never saved.
- **Storage**: the device keeps only the sealed tokens (one per provider, each
  bound to its provider) and the active provider choice, in `localStorage`
  (`lifeos.ai.connections.v2`; the old single-provider `…connection.v1` entry is
  migrated automatically). It's kept apart from app settings,
  so data exports never include it. The raw key isn't stored anywhere, logged,
  or sent back to the app.
- **Requests**: `/api/ai/chat`, `/api/ai/extract`, `/api/ai/test` and `/api/ai/models` take the
  sealed token in the `x-lifeos-ai-credential` header. The backend decrypts it
  in memory for that one provider call.
- **Trade-off**: browser storage is not a server-side vault. Someone with
  access to the device's browser profile could use the sealed token *through
  the LifeOS backend* (not directly with the provider) until the user taps
  **Disconnect AI** or you rotate `AI_CREDENTIAL_SECRET`. Rotating the secret
  signs everyone out of AI; they reconnect by pasting their key again.
- **What AI sees**: aggregated numbers LifeOS already calculated: monthly
  totals, category totals, the six-month trend, and the five largest recent
  expenses (date, category, amount). When the calculator has been run, it also
  gets the salary/tax result, plus any images/PDFs the user attaches to a chat
  message. Transaction descriptions, notes, payment
  methods and ids are never sent. The accuracy rules (use only LifeOS numbers,
  never compute tax/PF/EMI) live server-side in `netlify/ai/prompts.ts`.

### Models

Each cloud provider uses the server default below unless the user picks a
model under **Info → Connect AI to LifeOS → Choose Model**. The list comes from
the provider's own free model listing (`/api/ai/models`), filtered to
text-chat models. The choice is stored per provider (not sensitive) and sent
as `model` with each request. The backend accepts only plain ids
(`[A-Za-z0-9._:-]`), so a model id can't change a provider URL.

### Ollama (local AI)

Ollama runs on the user's computer, so the app calls it **directly from the
browser** (`/api/tags` for installed models, `/api/chat` with `stream:false`).
The LifeOS backend can't reach a user's computer and never sees Ollama
traffic. Only the server address and model name are stored.

1. Install Ollama from https://ollama.com/download and start it.
2. Download a model: `ollama pull llama3.2`
3. Check it: `ollama list`
4. In LifeOS: **Info → Ollama → Set Up Ollama**. Keep `http://localhost:11434`,
   tap **Test Connection**, choose the model, then **Save Settings**.

Browser limits, which LifeOS can't work around:

- **Allowed origins**: Ollama allows `localhost` pages by default. When LifeOS
  is opened from a website, start Ollama with that exact origin, for example
  `OLLAMA_ORIGINS=https://your-site.netlify.app`. Never use `*`, which lets
  every website use your Ollama.
- **HTTPS → http://localhost**: Chrome, Edge and Firefox allow it, and newer
  Chrome versions may ask the user to allow the site to reach local apps.
  Safari blocks it. In that case, run LifeOS locally with `npm run serve:local`.
- **localhost is the current device**: on a phone, `localhost` is the phone.
  The Android app can't reach Ollama on a PC. LifeOS accepts plain `http` only
  for localhost/127.0.0.1/::1, and requires `https` for any other host, so
  financial data never crosses a network unencrypted.
- **Attachments**: images need a vision model (for example
  `llama3.2-vision`). Ollama can't read PDFs, and LifeOS says so before
  sending anything.

### ChatGPT

ChatGPT is shown as information only. Its subscriptions (Go, Plus, Pro) don't
include API access. OpenAI's "Sign in with ChatGPT" (announced in September
2026) is limited to approved launch partners, and there's no self-serve way
for an app like LifeOS to use a subscription. LifeOS never asks for ChatGPT
passwords, cookies, or session tokens. To use OpenAI models, add an OpenAI API
key.

### Netlify environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `AI_CREDENTIAL_SECRET` | **Yes** | At least 32 random characters. Encrypts users' keys. Generate one with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`. Never commit it. |
| `AI_OPENAI_MODEL` | No | Defaults to `gpt-4.1-mini`. |
| `AI_GEMINI_MODEL` | No | Defaults to `gemini-flash-latest` (Google's alias for the current Flash model). |
| `AI_ANTHROPIC_MODEL` | No | Defaults to `claude-haiku-4-5-20251001`. |
| `AI_PROVIDER_TIMEOUT_MS` | No | Defaults to `9000`, which keeps provider calls inside Netlify's default 10-second function limit. Raise it only if your site's function timeout is higher. |
| `AI_ALLOWED_ORIGINS` | No | Extra comma-separated CORS origins. `https://localhost` and `capacitor://localhost` (the Android app) are always allowed. |
| `LIFEOS_SITE_ROLE` | API site only | `api` on the API-only site (below). Leave it unset on the website. |
| `AI_ACCESS_CODE_SHA256` | API site only | SHA-256 (hex) of the owner access code. Required when `LIFEOS_SITE_ROLE=api`; without it every AI request fails closed. |
| `AI_CREDENTIAL_MAX_AGE_DAYS` | No | API site only: sealed credentials older than this are refused (default `90`, 1–365); the app then asks for the key again. |

Without `AI_CREDENTIAL_SECRET` the app still works. AI shows "There's an issue
connecting to AI right now" and nothing else is affected.

### Local development

`ng serve` and static servers such as `http-server` don't run the AI backend.
With one of those, Test Connection shows "AI backend isn't running". Use the
local server instead. It serves the production build and runs the same
handlers as Netlify (`netlify/ai/handlers.ts`):

```
# once: create a git-ignored .env with a random secret (the value is not printed)
node -e "require('fs').writeFileSync('.env', 'AI_CREDENTIAL_SECRET=' + require('crypto').randomBytes(48).toString('base64url') + '\n', { flag: 'wx' })"

npm run build
npm run serve:local        # → http://localhost:8080
```

- It listens on `127.0.0.1` only. API keys are sent to it over plain HTTP, so
  don't expose it to other devices. `LIFEOS_HOST` can override this, with a
  warning. Use the deployed HTTPS site for phones.
- `PORT` changes the port. If the port is taken (for example by
  `http-server`), the server stops with a clear message.
- If you change `AI_CREDENTIAL_SECRET`, saved AI connections stop working and
  you'll need to reconnect once.
- The Netlify CLI (`npx netlify-cli dev`) also works.

### Android (Capacitor) app

The Android web view runs from `https://localhost`, so it can't reach the
backend by a relative path, and it can't use the password-protected website
either (its `/api/ai/*` routes answer the app with a login page). The app uses
the **API-only site** below.

How the app learns the address (first match wins):

1. **Entered on the phone**: Info → AI → Backend access → AI service address.
   Takes effect immediately; no rebuild needed.
2. **Compiled in**: `LIFEOS_AI_BACKEND_URL` (a public `https://` origin, not a
   secret) from the environment or the git-ignored `.env`, used by
   `npm run build:android`; the APK workflow passes the repository variable of
   the same name.
3. Neither: AI shows "AI isn't set up in this app yet" with a button to enter it.

Build the Android app (web build with the address → `cap sync` → APK):

```
npm run build:android                  # web build + sync only
npm run build:android -- --apk=standard
```

APK: `android/app/build/outputs/apk/standard/debug/LifeOS-standard-debug.apk`.
It requests no SMS permission. The script prints the file's SHA-256. The GitHub
workflow checks the merged manifest for SMS permissions, then uploads the APK as
`LifeOS-standard-debug-apk`. With signing secrets set, it also uploads a release
APK signed with your own key (`LifeOS-standard-release-apk`, see
[docs/android-sms-install.md](docs/android-sms-install.md) → Signing).

**SMS import is postponed** because Play Protect blocks sideloaded apps that
request `READ_SMS`, and Google Play needs an approved declaration first. The
active release has no SMS screens and no SMS permission. The finished feature
is kept for a later release; see
[docs/sms-import-postponed.md](docs/sms-import-postponed.md).

Don't use plain `npm run build` + `npx cap sync` for the APK: that build has
no AI address compiled in (it then has to be entered on the phone).

**Check connection** (Info → AI → Backend access) tests each step and names
the first failure: no address, offline, DNS, TLS certificate, timeout,
password-protected site, not a LifeOS service, CORS, missing
`AI_CREDENTIAL_SECRET` / `AI_ACCESS_CODE_SHA256` on the server, missing or
wrong access code, and finally the provider key (invalid, expired credential,
quota…). On Android the reachability step uses native HTTP, which reports the
real network error the web view hides. It sends only the access-code header to
the configured HTTPS address. "Recent AI requests" lists route, host, status,
outcome and duration, never headers or bodies.

### Android AI backend

The website can stay private (Netlify site protection), because the Android
app uses a **second, API-only Netlify site** built from the same repository:

| | Website | API-only site |
| --- | --- | --- |
| `LIFEOS_SITE_ROLE` | unset | `api` |
| Publishes | the LifeOS app | a placeholder page and `robots.txt` only (`scripts/netlify-build.mjs`) |
| Called by | the browser, same origin | the Android app |
| Access code | not used | required on every `/api/ai/*` request (`x-lifeos-access`); fails closed without `AI_ACCESS_CODE_SHA256` |
| CORS | `https://localhost`, `capacitor://localhost`, `http://localhost` | `https://localhost` only |
| Sealed credentials | never expire | expire after `AI_CREDENTIAL_MAX_AGE_DAYS` (90) |
| `AI_CREDENTIAL_SECRET` | its own | a **different** one |

Both sites rate-limit the AI routes to 30 requests per minute per IP
(`netlify/functions/ai.mts`, Netlify code-based rate limiting, one rule —
the Free plan allows two per project). Over the limit, Netlify answers 429
and the app shows "Too many requests".

The **owner access code** is a random code only you know. You type it into
the Android app once (Info → AI → Backend access); it's saved only on that
phone and sent only to the API site's HTTPS address. It's never part of the
APK, the repository, GitHub variables or the workflow, and the API site
stores only its SHA-256. Create one in your own terminal (it's printed there
once — store it in your password manager):

```
node -e "const c=require('crypto');const code=c.randomBytes(32).toString('base64url');console.log('Access code (for the phone): '+code);console.log('AI_ACCESS_CODE_SHA256 (for Netlify): '+c.createHash('sha256').update(code).digest('hex'))"
```

To replace it, generate a new pair, update `AI_ACCESS_CODE_SHA256` on the API
site, and enter the new code on the phone.

Setting up the API-only site (once):

1. Netlify → Add new project → Import from Git → this repository, branch
   `main`. Name it, for example `lifeos-ssv-api`, which gives
   `https://lifeos-ssv-api.netlify.app`. Leave the build settings empty:
   `netlify.toml` already sets the build command
   (`node scripts/netlify-build.mjs`), the publish folder
   (`dist/demo/browser`) and the functions folder. On this site the build
   publishes only a placeholder page.
2. Site configuration → Environment variables:
   `LIFEOS_SITE_ROLE=api`, `AI_CREDENTIAL_SECRET=<a new random secret>`
   (not the website's; generate it with
   `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`),
   `AI_ACCESS_CODE_SHA256=<hash from the command above>`. Mark the secret
   and the hash as secret values in Netlify.
3. Do **not** enable password protection on this site (the app can't log in;
   the access code protects it). Deploy.
4. Check it: `curl https://lifeos-ssv-api.netlify.app/api/ai/health` should
   answer `{"success":true,"service":"lifeos-ai","siteRole":"api",…}` with
   `credentialSecretConfigured` and `accessConfigured` both `true`.
5. Give the app the address: GitHub repository variable
   `LIFEOS_AI_BACKEND_URL` (for the workflow), `.env` (for
   `npm run build:android`), or type it on the phone.
6. On the phone: Info → AI → Backend access → address and access code →
   Check connection → connect your provider key. Keys saved on the website
   don't carry over (different secret), so connect the key once in the app.

### SMS Transaction Import (Android, `smsImport` flavor) — postponed

**Not in the active release.** It is switched off and not built; see
[docs/sms-import-postponed.md](docs/sms-import-postponed.md) for what is kept
and how to bring it back. The description below is how it works when restored.

Imports bank, UPI and card transactions from SMS, on the phone only. Only the
`smsImport` build flavor contains the native plugin and declares `READ_SMS`;
the default `standard` flavor, the website and iOS have no SMS code path.

- **Consent**: a prominent in-app disclosure (Home, once, and Settings → SMS
  Transaction Import) explains what is accessed, what is kept and that nothing
  leaves the phone. Android's permission dialog is shown only after the user
  taps "Agree & continue". Consent is recorded with a version number.
- **Permissions**: `READ_SMS` only. No `RECEIVE_SMS`, no background receiver,
  not the default SMS app. New messages are picked up when LifeOS opens or
  resumes, and while it's open (a `ContentObserver` signals "inbox changed",
  with no content).
- **Pipeline** (`src/app/features/sms-import/`): native query (date window,
  paged) → rule-based classification (`utils/sms-parser.util.ts`, no AI): OTPs,
  promotions, reminders, failed/pending, balance-only, self-transfers and
  personal phone numbers are ignored. A transaction needs a money-movement word,
  a valid amount and an account/card/UPI/reference; otherwise it goes to Review.
  Then extraction (amount, direction, date and time from the text with the
  receive time kept, mode, bank, payee/sender, reference), dedup (message hash,
  bank reference, re-sent identical alerts, same amount ±1 day → Review), and
  one atomic write through the normal transaction table with its sort key,
  automatic trip tagging, `notes: NOTES_NEEDED` and a description such as
  "UPI payment of ₹450 to Swiggy".
- **Stored**: only extracted fields (`importDetails`), never message text.
  Skipped messages leave a one-way hash for 200 days.
- **User control**: on/off, Sync now, Review, delete all SMS-imported
  transactions (which also turns import off), reset scan history.
- **Distribution**: see [docs/google-play-sms.md](docs/google-play-sms.md).
  Google Play requires an approved Permissions Declaration. Play Protect
  blocks the SMS APK when it is installed from a browser, messaging app or file
  manager. Install it with adb instead
  ([docs/android-sms-install.md](docs/android-sms-install.md)). Android 13+
  may also hold back the permission until "Allow restricted settings" is
  enabled for LifeOS.

### Tests

```
npm test          # tax engine + AI app/backend tests + functions type-check
npm run test:ai   # AI tests only
```

### Providers, errors and billing pages

Provider adapters live in `netlify/ai/providers/` (one file per provider). Each
classifies its own documented error codes, so out-of-credit, billing not set
up, spend or usage caps, rate limits, bad keys, and permission problems reach
the app as distinct codes. When a cause is ambiguous, the app uses cautious
"may be" wording. "Open Usage Credits" opens only the official billing pages
listed in `src/app/core/ai/ai-provider-guides.ts`:

| Provider | Billing page | Keys |
| --- | --- | --- |
| OpenAI API | https://platform.openai.com/settings/organization/billing/overview | https://platform.openai.com/api-keys |
| Google Gemini API | https://aistudio.google.com/billing | https://aistudio.google.com/apikey |
| Anthropic Claude API | https://platform.claude.com/settings/billing | https://platform.claude.com/settings/keys |

Gemini keys are sent in the `x-goog-api-key` header, never in the URL.

LifeOS has no budgets or financial-goals data yet, so AI answers can't cover
them. The prompt tells the model to say that information isn't available,
not to guess.
