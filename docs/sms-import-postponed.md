# SMS transaction import: postponed

SMS import is switched off in the active release. Google Play Protect blocks
sideloaded apps that request `READ_SMS` (see [android-sms-install.md](android-sms-install.md)),
and Google Play needs an approved SMS permission declaration first
(see [google-play-sms.md](google-play-sms.md)).

The finished feature is kept in the project, unchanged, so it can come back in
a later release.

## What the active release contains

- **Android:** only the `standard` APK is built (`LifeOS-standard-*.apk`). Its
  merged manifest has no SMS permission. The GitHub workflow checks this on
  every build and fails if an SMS permission appears.
- **App:** no SMS screens, prompts or background scans. The Home setup prompt,
  the Settings → SMS Transaction Import card and the scan at app start are not
  wired in. The Info page says LifeOS doesn't read SMS.
- **Data:** nothing is deleted. Transactions imported by an earlier SMS build
  stay as ordinary transactions, and keep their "SMS" badge and receipt
  details. The `smsImportState` and `smsMessages` tables stay in the database
  (schema v3, unchanged). Settings → Delete all data still clears them.

## What is kept, and where

| Part | Location |
|---|---|
| Parser, de-duplication, scan planning, import engine, store, service | `src/app/features/sms-import/` |
| Disclosure, Settings card, Home prompt, review list components | `src/app/features/sms-import/components/` |
| Unit tests (still run in `npm run test:ai`) | `src/app/features/sms-import/tests/sms-import.test.ts` |
| Native SMS inbox plugin and `READ_SMS` permission | `android/app/src/smsImport/` (the `smsImport` product flavor) |
| No-op stand-in for the standard APK | `android/app/src/standard/` |
| Flavor definition | `android/app/build.gradle` → `productFlavors.smsImport` |
| Play Protect and Google Play guidance | `docs/android-sms-install.md`, `docs/google-play-sms.md` |

## Bringing it back

The last commit with SMS import switched on is `b0cb4e8`. `git show b0cb4e8:<path>`
prints each file as it was.

1. `src/app/app.ts`: inject `SmsImportService` again and, after the data has
   loaded, call `init()` and then `scanOnAppOpen()`, catching errors.
2. `src/app/features/home/home.component.ts` and `.html`: import
   `SmsSetupPromptComponent` and put `<app-sms-setup-prompt />` above the hero.
3. `src/app/features/settings/settings.component.ts` and `.html`: import
   `SmsImportCardComponent` and restore the "SMS Transaction Import" section
   (`id="sms-import"`), which holds `<app-sms-import-card />`.
4. `src/app/features/info/info.component.html`: restore the SMS privacy text
   ("SMS are read only if you turn it on").
5. `scripts/build-android.mjs`: let `apkFlavorsFor('sms')` return
   `['sms']` again (the `FLAVOR_TASKS.sms` task and `apkPath('sms')` are still
   there).
6. `.github/workflows/android-apk.yml`: build `assembleSmsImportDebug` and
   upload `LifeOS-SMS-debug.apk`. Keep the SMS-permission check for the
   standard APK only.
7. Run `npm test` and `npm run build:android -- --apk=standard`. Then confirm
   that the standard APK still has no SMS permission and the SMS APK has only
   `READ_SMS`.

Distribute the SMS APK only through one of the routes in
`docs/android-sms-install.md`. Never ask users to turn off Play Protect.
