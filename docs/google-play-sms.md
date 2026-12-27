# LifeOS SMS Transaction Import: Google Play submission pack

> **Postponed.** SMS import is not part of the active release; see
> [sms-import-postponed.md](sms-import-postponed.md). This pack is kept for
> when it returns.

Status: **not submitted, not approved.** This is preparation for the Play
Console Permissions Declaration. Until Google approves it, don't publish the
`smsImport` flavor on Google Play. Publish the `standard` flavor, which has no
SMS permission.

Policy pages checked on 2026-12-21:

- Use of SMS or Call Log permission groups:
  https://support.google.com/googleplay/android-developer/answer/10208820
- Permissions and APIs that Access Sensitive Information:
  https://support.google.com/googleplay/android-developer/answer/16558241
- User Data (prominent disclosure):
  https://support.google.com/googleplay/android-developer/answer/10144311
- Declare permissions for your app:
  https://support.google.com/googleplay/android-developer/answer/9214102

## 1. Eligibility assessment

- **Exception:** "SMS-based money management (apps that track and manage
  budget)" is in the table of *temporary exceptions* for apps that aren't the
  default SMS handler. Each eligible permission is "subject to Google Play
  review and approval". Being a finance app does not guarantee approval.
- **Conditions:** the use must enable the app's core functionality. There must
  be no alternative method to provide that functionality. SMS-derived data must
  not be used for advertising or marketing. Budgeting apps "may not exfiltrate
  or share non-financial or personal SMS history".
- **Unresolved wording:** the general sensitive-permissions page says apps
  without default-handler capability "may not declare" SMS permissions. That is
  stricter than the exception table. The exception table is the more specific
  rule. Confirm the result through the declaration review itself.
- **Fit:** LifeOS is a personal finance tracker. SMS import is how it records
  transactions without manual entry. There is no Android API that gives
  access to only transaction messages:
  - The SMS Retriever and User Consent APIs cover one-time codes only.
  - Notification access is a different restricted capability and is not
    equivalent.

  The claim "core functionality" is reasonable but not certain, because LifeOS
  also works with manual entry. Expect review to decide this.

## 2. Permissions

| Permission | Requested | Why |
| --- | --- | --- |
| `READ_SMS` | Yes, `smsImport` flavor only | Read the inbox to find transaction alerts. |
| `RECEIVE_SMS` | **No** | Not needed. New messages are read when the app opens or resumes, and while it's open, through a `ContentObserver` on the SMS provider, under `READ_SMS`. |
| `SEND_SMS`, `WRITE_SMS`, default SMS role | **No** | LifeOS never sends or edits SMS and is not an SMS app. |

The `standard` flavor merges no SMS permission and contains no SMS plugin
code. Check with `aapt dump permissions` on each APK.

## 3. Prominent disclosure

The disclosure is shown in the normal flow of the app, not only in a settings
menu:

- once, on **Home**, until the user agrees or taps "Not now";
- and in **Settings → SMS Transaction Import**.

The source is `src/app/features/sms-import/components/sms-disclosure/`. The
Android permission request comes immediately after the user taps **Agree &
continue**. Leaving the screen, Back, or "Not now" is never treated as
consent. Consent is recorded as `consentAt` and `consentVersion`. A material
change to the text bumps `SMS_DISCLOSURE_VERSION`, and the user is asked again.

Disclosure text, verbatim:

> **Import transactions from your SMS**
> LifeOS can read the SMS messages on this phone to find bank, UPI and card
> transaction alerts and add them to your transactions automatically.
>
> **What LifeOS accesses:** Android's SMS permission lets LifeOS read **all**
> SMS in your inbox. Android has no "transaction messages only" permission.
> LifeOS then checks each message on this phone and uses only genuine
> transaction alerts. OTPs, offers, reminders, failed payments and personal
> messages are skipped.
>
> **What is saved:** For each transaction: amount, date and time, debit or
> credit, payment mode, bank, payee or sender, the last 4 digits of the account
> or card, and the bank reference. The message text itself is not saved.
>
> **Where it goes:** Nowhere. SMS messages and the details above stay on this
> phone. They are not sent to LifeOS servers, AI providers, advertisers or
> analytics. If you use AI features, they receive only totals and amounts as
> described on the Info page, never SMS text, payees, references or account
> numbers.
>
> **When:** When you open LifeOS and while it is open. LifeOS does not read
> messages while it is closed.
>
> **Your control:** Turn it off, or delete every imported transaction, any
> time in Settings → SMS Transaction Import. Without SMS access everything else
> in LifeOS works as usual.
>
> [Agree & continue] [Not now]

## 4. Permissions Declaration Form (Play Console)

- **Core functionality:** SMS-based money management: tracking and budgeting
  of the user's own bank, UPI and card transactions.
- **Description for reviewers:** "LifeOS is a personal finance tracker. With
  the user's consent it reads SMS on the device to detect bank, UPI and card
  transaction alerts and records them as transactions (amount, date, mode,
  bank, payee, reference). Classification is rule-based and runs entirely on
  the device. Message text is never stored or transmitted. OTPs, promotions
  and personal messages are discarded. The user can disable the feature or
  delete all imported transactions at any time. Manual entry remains
  available when the permission is denied."
- **Video demonstration:** a YouTube link or an mp4. Record on a test device
  with synthetic bank SMS:
  1. Fresh install. Home shows the disclosure. Scroll through it.
  2. Tap **Agree & continue**. The Android "Allow LifeOS to send and view SMS
     messages?" dialog appears. Tap Allow.
  3. Import runs. Transactions shows the imported entries, marked "SMS" and
     "Needs note". Open one to show the extracted fields.
  4. An OTP and a promotional SMS in the inbox are **not** imported. Show
     Settings → "Ignored messages" counting them.
  5. Settings → SMS Transaction Import: status, permission, counts, Sync now,
     the Privacy section, then **Delete SMS-imported transactions**.
  6. Deny the permission on a second run. Show that the app still works with
     manual entry.
- **Test credentials:** none. LifeOS has no accounts.

## 5. Privacy policy (public URL, not a PDF) — the SMS section to include

> **SMS messages (Android app with SMS Transaction Import only).** If you
> enable SMS Transaction Import and grant Android's SMS permission, LifeOS reads
> SMS messages on your device to find bank, UPI and card transaction alerts.
> All processing happens on your device. From transaction alerts, LifeOS stores
> on your device only: amount, date and time, direction, payment mode, bank,
> payee or sender, the last four digits of the account or card, and the bank
> reference. LifeOS does not store message text. Messages it skips are
> recorded only as a one-way fingerprint, deleted after 200 days. SMS content
> and the extracted details are not transmitted to LifeOS or any third party,
> and are not used for advertising, marketing or analytics. Optional AI
> features you start yourself send aggregated amounts, dates and categories as
> described in the app, never SMS text, payees, references or account numbers.
> You can turn the feature off and delete all SMS-imported transactions in
> Settings at any time. Uninstalling the app deletes all its data. Android
> backup is disabled for LifeOS.

The privacy policy must also be linked inside the app. **Open item:** LifeOS
has no hosted privacy-policy URL yet. Create one before submitting.

## 6. Data safety section

- **Data collected:** no. Collection here means data sent off the device, and
  SMS-derived data never leaves the device.
- **Data shared:** no.
- **Financial info and messages:** processed on-device only. Under Google's
  definitions, on-device-only processing is not "collected". Re-check the
  current form wording when you submit.
- **AI features:** these are user-initiated and send aggregate financial
  figures to the user's chosen AI provider through the LifeOS backend.
  Declare these under "Financial info → Other financial info", purpose "App
  functionality", optional, not used for advertising.
- **Encryption in transit:** yes (HTTPS).
- **Deletion:** users can delete data in the app.

## 7. Store listing

The description must name the core feature. Suggested text:

"Automatically records your bank, UPI and card transactions from SMS alerts,
on your phone, privately. LifeOS reads SMS only after you allow it, keeps only
transaction details, and never uploads your messages."

## 8. Outside Google Play (sideloaded APK)

See [android-sms-install.md](android-sms-install.md). In short:

- **Play Protect** blocks apps that declare `READ_SMS` when they are installed
  from a browser, messaging app or file manager, in "select markets". Google
  documents this at
  https://developers.google.com/android/play-protect/warning-dev-guidance. It
  applies to `LifeOS-SMS-*.apk` and not to the `standard` APK.
- **For personal use:** install the APK from a computer with `adb`.
- **For anyone else:** distribute through Google Play after this declaration
  is approved.
- **Appeals:** Google has an appeal form. Its decisions are final and Google
  doesn't reply.
- **Android 13 and later:** the SMS permission may be blocked for sideloaded
  apps until the user opens App info → ⋮ → "Allow restricted settings". The
  in-app Troubleshooting section says this. It hasn't been verified on a
  device yet.
