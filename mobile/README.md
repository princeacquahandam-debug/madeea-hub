# MadeEA mobile apps

Two apps, one MadeEA company account (call with Abder, 21 Dec 2026):

| Folder | App name | App ID (permanent once published) | Opens |
|---|---|---|---|
| `eos/` | MadeEA | `io.madeea.eos` | https://hub.madeea.io |
| `academy/` | MadeEA Academy | `io.madeea.academy` | https://academy.madeea.io |

Each app is a native shell (Capacitor 9) that loads the live site. A fix pushed to
the website reaches both apps straight away, with no new store review.

Why the live site and not a copy bundled inside the app: every server function
only answers hub.madeea.io and academy.madeea.io, so a bundled copy would fail on
every AI, email and calendar call.

## Android test build (APK)

GitHub builds both APKs whenever `mobile/` changes, or by hand:
GitHub > Actions > "Mobile: Android test builds" > Run workflow.
Download them from the run's **Artifacts**. To install on a phone: open the .apk,
allow "Install unknown apps" for the browser or Files app when asked.

On a PC with Android Studio instead: `cd mobile/eos && npm ci && npm run android:apk`
(the file is in `android/app/build/outputs/apk/debug/`).

## Android release build (Google Play)

GitHub > Actions > "Mobile: Android release (Google Play)" > Run workflow, enter
the version (e.g. `1.0`). Each app gets a signed `.aab` (upload this to Play
Console) and a signed release `.apk` (install it on a phone first to check it).

Both apps are signed with one upload key (alias `upload`, PKCS12). The key and
its password are kept outside the repo, in the team's secrets folder
(`madeea-android-upload-key.p12` / `.txt`), and in two repository secrets:
`MADEEA_UPLOAD_KEYSTORE_B64` (the .p12 as base64) and `MADEEA_UPLOAD_PASSWORD`.
Turn on **Play App Signing** when creating each app in Play Console (it is the
default), so Google holds the final signing key and this upload key can be
reset through Play support if it is ever lost.

## iPhone test build (TestFlight)

Needs a Mac with Xcode, and the company Apple Developer account approved.

1. `cd mobile/eos && npm ci && npx cap sync ios` (sets up the Swift packages)
2. `npx cap open ios`, then in Xcode: Signing & Capabilities > Team = the company account.
3. Product > Archive > Distribute App > TestFlight. Add testers in App Store Connect.

Repeat in `mobile/academy` for the Academy app.

## Icons and splash screens

Made from `assets/icon.png` (the MadeEA mark). To regenerate: `npm run icons`.

## Before submitting to the stores

- [x] Account deletion inside the app (Settings / Profile), and a web page:
      https://hub.madeea.io/delete-account
- [x] Privacy policy: https://hub.madeea.io/privacy
- [x] Offline screen instead of a blank page
- [x] Microphone / camera / photos permission texts (iOS)
- [ ] Sign in with Apple: only required by Apple when an app offers sign-in with
      Google or another outside account. Both apps sign in with email and
      password only, so it is not required today.
- [x] Release signing: Android upload key (done 23 Dec, see "Android release build").
      Still to do: the Apple distribution certificate (made in Xcode on the Mac)
- [ ] Store listings: screenshots, description, support URL, privacy answers
- [x] A reviewer test login for Apple and Google (App Review test account, made 22 Dec;
      password in the team's secrets folder)
