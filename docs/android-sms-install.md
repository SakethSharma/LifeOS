# Installing the LifeOS SMS APK (and why Play Protect blocks it)

> **Postponed.** SMS import is not part of the active release and the SMS APK
> is no longer built. This page applies only if the feature is brought back:
> see [sms-import-postponed.md](sms-import-postponed.md).

Two APKs are built from one codebase (`android/app/build.gradle`):

| File | Permissions | SMS import |
| --- | --- | --- |
| `LifeOS-standard-debug.apk` | `INTERNET` | no |
| `LifeOS-SMS-debug.apk` | `INTERNET`, `READ_SMS` | yes |

Both also list `com.sakethsharma.lifeos.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`,
an app-private permission added by AndroidX that grants nothing.
Checked with `aapt dump badging` on 2026-12-22.

Both use the same application id (`com.sakethsharma.lifeos`). Installing one
over the other is an ordinary update that keeps all LifeOS data, but only if
both were signed with the same key (see "Signing" below).

## Why the SMS APK is blocked

The message "App blocked to protect your device. This app can request access
to sensitive data. This can increase the risk of identity theft or financial
fraud." comes from a Google Play Protect protection described in Google's
developer guidance
(https://developers.google.com/android/play-protect/warning-dev-guidance):

- It applies to apps installed from **Internet-sideloading sources**: "web
  browsers, messaging apps, or file managers".
- It applies when the app declares any of **RECEIVE_SMS, READ_SMS,
  BIND_NOTIFICATION_LISTENER_SERVICE or BIND_ACCESSIBILITY_SERVICE**:
  "Google Play Protect will automatically block the installation."
- It is "active in select markets". Google's page doesn't list them.

LifeOS's SMS APK declares `READ_SMS`, which it needs to read bank SMS. If you
download it from GitHub or open it from Files, WhatsApp, Drive or a browser,
the install comes from one of those sources. So the block is expected and is
not caused by a defect in the APK. Nothing in the code can lift it while
`READ_SMS` stays, and LifeOS keeps `READ_SMS` because SMS import is a core
feature.

What was checked and is in order:

- **Permissions:** only `READ_SMS` is added, with no `RECEIVE_SMS`,
  `SEND_SMS` or `WRITE_SMS`. LifeOS doesn't request the default SMS role,
  notification listener or accessibility service.
- **Signature:** the APKs are validly signed (APK Signature Scheme v2,
  `apksigner verify`).
- **Install compatibility:** minSdk is 24 and targetSdk is 36.
- **Debug signing:** Google's page does not name debug signing as a trigger.

## Route 1: install from your computer with adb (personal use)

Google's page names browsers, messaging apps and file managers as the
sources that are blocked. Installing from a computer with `adb` is none of
those. Google does not say in writing that adb installs are exempt from this
particular protection. Google's developer-verification FAQ
(https://developer.android.com/developer-verification) says "As a developer,
you are free to install apps without verification with ADB", but that is a
different mechanism. Treat this route as the expected-to-work developer path,
and confirm it on your phone.

1. **Back up first** if LifeOS is already installed: Settings → Export backup.
   You need the backup if step 5 asks you to uninstall.
2. **On the phone:** Settings → About phone → tap **Build number** 7 times.
   Then Settings → System → Developer options → turn on **USB debugging**.
3. **Connect the phone by USB** and accept the "Allow USB debugging?" prompt.
4. **On the computer** (in the project folder), check that the phone is
   listed:

   ```
   %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe devices
   ```

5. **Install:**

   ```
   %LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe install -r android\app\build\outputs\apk\smsImport\debug\LifeOS-SMS-debug.apk
   ```

   `INSTALL_FAILED_UPDATE_INCOMPATIBLE` means the installed LifeOS was signed
   with a different key, for example a GitHub-built APK on the phone and an
   APK built on this PC. Uninstall it (your data is in the backup from step 1),
   install again, then import the backup.
6. **Open LifeOS:** Home shows the SMS disclosure → **Agree & continue** →
   Android asks for SMS access → **Allow**.
7. **If Android says "Restricted setting":** open App info → ⋮ → **Allow
   restricted settings**, then allow SMS. Android 13+ applies this to some
   sideloaded apps.
8. **Check that import works:** Settings → SMS Transaction Import → **Sync
   now**. Recent bank, UPI and card alerts should appear in Transactions with
   "SMS" and "Needs note" badges. OTPs and offers should not appear.

Wireless debugging (Android 11+, Developer options → Wireless debugging →
`adb pair`) works too, without a cable.

**Results to note:** whether step 5 is blocked, and whether step 7 appears.
Neither has been tested on a device yet.

## Route 2: Google Play (for anyone other than you)

Installs from Google Play are not Internet-sideloads. However, an app that
declares `READ_SMS` can be published on Play only after Google approves the
**Permissions Declaration** under the "SMS-based money management" exception.
That exception is temporary and reviewed case by case. Google decides; this
repository cannot. The declaration answers, the disclosure text, the video
script, the privacy-policy section and the Data safety answers are in
[google-play-sms.md](google-play-sms.md).

Expect the declaration to be required before releasing the SMS build to any
track, including internal testing. Google's pages don't describe an exemption
for testing tracks, and none has been confirmed.

## Play Protect appeal

Google's guidance: first make sure the app follows the guidelines, then "if
you still feel your app is erroneously blocked, you may request an appeal".

- **Form:** https://support.google.com/googleplay/android-developer/contact/protectappeals
- **Fields:**
  - Email address
  - Developer name
  - Package name: `com.sakethsharma.lifeos`
  - **SHA-256 of the APK as uploaded to VirusTotal**
  - Additional information
- **SHA-256:** `npm run build:android -- --apk=sms` prints it, and so does the
  GitHub workflow log ("Show APK checksums"). Upload exactly that file to
  https://www.virustotal.com and paste the hash. A rebuilt APK has a different
  hash, so submit the file you intend to distribute (ideally a release APK
  signed with your own key).
- **Suggested additional information:**
  - LifeOS is a personal finance app.
  - `READ_SMS` is used only to read bank, UPI and card transaction alerts on
    the device. It is not used for OTP or verification.
  - Message text is never uploaded or stored; only the amount, date, bank,
    reference and payee are kept.
  - There is no RECEIVE_SMS, SEND_SMS or default-SMS role.
  - A prominent disclosure is shown before the permission request.
  - The user can turn import off and delete everything it imported.
- **Expectations:** Google states "All appeal decisions are final and you will
  not receive a response." This protection blocks SMS apps from
  internet-sideloading sources by design. An appeal therefore may not change
  anything for downloaded APKs. Routes 1 and 2 are the dependable ones.

Don't turn off Play Protect to get around the block, and don't ask users to.

## Signing (so updates install over each other)

Debug APKs are signed with the building machine's debug key. GitHub Actions
creates a new one on every run, so an APK from one run can't update an app
installed from another run or from this PC. A long-lived release key avoids
that, and Google Play needs one anyway.

1. **Create a key once**, and keep the file and passwords somewhere safe
   (never in the repository; `*.jks` is git-ignored):

   ```
   keytool -genkeypair -v -keystore lifeos-release.jks -alias lifeos -keyalg RSA -keysize 4096 -validity 10000
   ```

2. **Build locally:** set `LIFEOS_KEYSTORE_FILE` (absolute path),
   `LIFEOS_KEYSTORE_PASSWORD`, `LIFEOS_KEY_ALIAS` and `LIFEOS_KEY_PASSWORD`,
   then run `cd android && gradlew assembleSmsImportRelease`. The output is
   `android/app/build/outputs/apk/smsImport/release/LifeOS-SMS-release.apk`.
3. **Build in GitHub Actions:** add these repository secrets:
   - `LIFEOS_KEYSTORE_BASE64`: the output of `base64 -w0 lifeos-release.jks`,
     or `[Convert]::ToBase64String([IO.File]::ReadAllBytes("lifeos-release.jks"))`
     in PowerShell
   - `LIFEOS_KEYSTORE_PASSWORD`
   - `LIFEOS_KEY_ALIAS`
   - `LIFEOS_KEY_PASSWORD`

   The workflow then also uploads `LifeOS-release-apks`. Without the secrets
   it skips that step.

Switching an installed debug build to a release-signed build needs one
uninstall. Export a backup first.
