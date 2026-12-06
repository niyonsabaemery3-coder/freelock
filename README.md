# FreeLock

Lock apps / folders / websites on many devices at once, and open any connected device remotely.
Log in once (email + password, or Google). Every phone and PC you log in on joins your account by itself.

| Part | Tech |
|---|---|
| Web app (mobile-first, light/dark) | Next.js 14 + Tailwind CSS (static export) |
| Server | Node.js, Express, WebSocket relay, Mongoose |
| Database | MongoDB (devices + hashed keys + lock policies) |
| Agent (runs on the managed PC) | Python: screen capture, input, app/website locking |

## Run locally
```bash
docker compose up -d          # MongoDB (or use a free Atlas M0 URI in .env)
cp .env.example .env          # then: export MONGODB_URI=... JWT_SECRET=...   (Windows: set ...)
npm install && npm run build  # installs server + web, builds the UI
npm start                     # http://localhost:4000
```
Environment variables on the server:
| Name | What for |
|---|---|
| `MONGODB_URI` | MongoDB (Atlas free M0 works) |
| `JWT_SECRET` | any long random text; signs the logins (set it, or everybody is logged out when you change MONGODB_URI) |
| `GOOGLE_CLIENT_ID` | optional, enables **Continue with Google** (see below) |
| `PUBLIC_URL` | only if the download scripts show a wrong address behind a proxy |

### Continue with Google (optional, 5 minutes)
1. console.cloud.google.com > APIs & Services > Credentials > *Create credentials* > **OAuth client ID** > type **Web application**.
2. *Authorized JavaScript origins*: add your site, e.g. `https://your-app.onrender.com` (and `http://localhost:4000` for tests).
3. Copy the Client ID into the server variable `GOOGLE_CLIENT_ID`. The Google button then appears on the website, in the phone app (opens the browser) and in the PC app (opens the browser).

## How it works for you
1. **Log in** on the website (email + password, or Google). The login is saved on that browser (90 days), so you are not asked again.
2. **Add a device**: install FreeLock on the phone/PC (`https://YOUR-SERVER/download`) and **log in with the same account**. The device appears in *Devices* by itself. No ID or key to type. (Old devices: *Add > ID + key* moves them into your account.)
3. **Settings > Lock code**: choose **PIN, password or pattern** (and fingerprint on phones). Only a salted hash is sent to the devices. Switch on **Always-on protection** and pick when the code is asked again (at once / 15 s / 1 min / 5 min).
4. **Lock tab > Apps / Folders / Websites**: you see every app and folder found on ALL your devices. Tap *WhatsApp* > you get the list of devices that have it > tick the ones to lock > *Apply*. Closing WhatsApp on all of them = tick all.
5. When someone opens a locked app on a phone, a lock screen asks for the code (or fingerprint). On a PC the app is paused and a window asks for the code; wrong code or Cancel = the app is closed.
6. **Remote tab**: open any of your devices from anywhere (no second approval needed for your own account, unless the device owner switched on *Always ask*).
7. **Share invite**: open a device's details in *Devices* and share its invite link (device ID and type only). The recipient can request a connection, but the device must accept it before screen or control access is granted. The secret key is never shared.

## IT admins: let someone manage your devices without giving them your account
- **Settings > IT admins** (owner only): add a person by their email (their own FreeLock login - they sign up or log in as usual) and choose what they may do: **Lock** (lock/unlock apps, folders, websites, rescan) and/or **Remote access** (view/control a screen, open apps). They never see or change your lock code, your other admins, or add/remove devices.
- The desktop agent's **Share admin** button opens Settings with `niyonsabaemery3@gmail.com` and both permissions prefilled. The account owner must review and confirm; the shortcut does not grant access by itself.
- That person logs in to FreeLock with their own account. If they manage more than one account (their own plus any they were added to), an **account switcher** appears at the top of every page; they pick which one to work in. Every screen (Devices, Lock, Remote, Explore) then shows only what their permission allows - the Lock or Remote tab itself is hidden if they were not given that permission.
- Nothing here bypasses a device owner's own control: the owner can remove an admin's access at any time, and an admin only ever uses the normal lock/remote features already described above - never a way to read someone's app data, messages or passwords.

## Always-on protection and rules for every device
- **Lock tab > any app, folder or website > "Every device, now and in the future"**: one rule that every phone/PC of the account follows, including devices that join later. In *Apps*, the small layers button on each row opens the same device chooser (so WhatsApp can be closed on all devices at once).
- **Settings > Always-on protection** (phones): FreeLock protects itself. Its own Settings page, the Accessibility list, and Uninstall / Force-stop screens ask for the lock code first; whoever does not know it is sent to the home screen. Five wrong codes = 30 seconds wait.
- Every device reports its protection status. The *Devices* tab shows **Protected** or **Protection OFF** (e.g. Accessibility switched off, no lock code, PC not running as administrator). With always-on protection a phone also shows a "Protection is OFF" notification until Accessibility is turned back on.

## Updates (phones and computers)
- Build the APK with the GitHub workflow (or Android Studio with `-PversionCode=<higher number>`). Upload **both** `FreeLock.apk` and `version.json` to `agent/android/`, redeploy.
- Phones that already have FreeLock show **"New version ... is ready" > Update now**: a progress bar goes from 0% to 100%, the file is checked (SHA-256), then Android's installer opens. The Devices tab shows **Update available** next to devices that are behind.
- Computers: when you raise `AGENT_VERSION` in `agent/agent.py` and redeploy, the FreeLock window shows **Update now** with a progress bar, then restarts by itself.
- **Important:** Android only accepts an update signed with the same key as the installed app. All builds now use `android/freelock-update.jks`. Keep that file (replace it with your own key once, before you install FreeLock on real phones, and keep the repo private). A phone that has an older FreeLock signed with another key must be uninstalled once.

## Reaching a phone/PC that is asleep or left at home
- **Phone:** FreeLock holds the CPU and Wi-Fi awake while the screen is off (checkbox *Stay reachable while the phone sleeps*, on by default; costs some battery). When you connect from the website the screen is switched on and the lock screen is swiped up, so you see the phone's PIN pad.
- **No "Start now" popup on Android 11+:** the accessibility service takes the screenshots itself (about 3 per second), so nobody has to tap anything at home. Older Android still needs the tap.
- **Remote > Open an app on [device]:** tap an app icon and it opens on the device (a locked app opens for 10 minutes for you, the owner). Needs *Display over other apps* on the phone (item 3 on the main screen) on many brands.
- **PC:** FreeLock keeps the computer from going to sleep while it runs (the screen may still turn off; moving the mouse remotely wakes it).
- Limits: a phone that is switched off, in flight mode, out of battery, or killed by the brand's aggressive battery manager cannot be reached (turn on Autostart / "no restrictions" for FreeLock). A phone with a screen lock still needs its own PIN typed once. Opening one app does not hide the rest of the screen: Android cannot share a single app without special system rights.

## Phone (Android)
Build the APK: push to GitHub > Actions > *Build Android APK* > Run workflow > your server URL > download `FreeLock-apk` > save as `agent/android/FreeLock.apk` > redeploy. Or Android Studio: *Build > Build APK* (`freelockServer=https://...` in `android/gradle.properties`).

On the phone: open the APK, **log in**, then tap *Allow* on the items shown on the main screen (Accessibility, Always running, Display over other apps, Storage):
1. **Accessibility > FreeLock > ON** (locks + remote control). Android does not allow an app to switch this on by itself.
2. **Always running** (battery optimisation off). On Xiaomi / Tecno / Infinix / Oppo / Vivo / Huawei also switch on *Autostart*.
3. **Storage** (All files access): lets FreeLock list your folders.

What runs by itself after that:
- **Starts when the phone turns on** (BOOT_COMPLETED, plus Android restarts the accessibility service itself) and a watchdog alarm revives it every 5 minutes if the system killed it.
- **Locking works while the screen is off or the phone is offline**: the rules and the code hash are stored on the phone.
- It reconnects at once when the network comes back (back-off 1.5 s to 30 s).
- Locks: **apps** (all apps, matched by name or package), **websites** (address bar of Chrome, Firefox, Samsung, Opera, Brave, Edge...), **folders** (when a file manager shows that folder). Websites/folders are *best effort*: they read what is on screen.
- Android always shows its own "Start now" dialog before the screen is shared. This cannot be skipped.

## Computer (Windows / macOS / Linux)
`https://YOUR-SERVER/download` > the file for your system > open it > it installs Python by itself, then asks you to log in. It starts with the computer.
- Apps: paused at once, then the code window; right code = continues, wrong/cancel = closed.
- Websites: blocked through the hosts file (run as Administrator/root).
- Folders on **Windows** (window mode, with a lock code set): paste the folder path on the website (Lock tab > Folders; in File Explorer click the address bar and copy). When someone opens that folder in File Explorer, the window is sent away at once and FreeLock asks for the lock code, or for **Windows Hello** (fingerprint / face / PIN of the PC) when *Fingerprint* is on in Settings and the PC has it. The right answer opens the folder and keeps it open until nobody has been inside it for the "ask again" time. This protects File Explorer windows; other programs (command prompt, Open/Save dialogs) are not asked.
- Files, Linux/macOS, headless mode, or no lock code set: the hard lock is used (Windows `icacls`, macOS/Linux `chmod 000`; nothing can open it and nothing is asked) and restored on unlock.

## Free deployment
1. MongoDB Atlas free M0 cluster, copy the connection string.
2. Render (free Web Service) from your GitHub repo: Build `npm install && npm run build`, Start `npm start`, env `MONGODB_URI`, `JWT_SECRET` (and `GOOGLE_CLIENT_ID`). Free Render sleeps when idle; the first load takes ~30 s. (A free uptime pinger on `/api/health` every 10 minutes keeps it awake.)

## Speed
- The website shows the last data instantly (cached) and asks the server with **one** request every 6 s, only while the tab is visible.
- The lock list loads the apps once (and every minute), the lock action is **one** request for all chosen devices.
- Remote screen: frames are only sent when the screen changed, smaller JPEGs (PC 1100 px, phone 1000 px), encoding on a separate thread, gzip on all API answers.

## Apps list (real apps, real icons)
- The device sends the apps it really has: on the PC the programs and Microsoft Store apps of the Start menu, on the phone every launcher app, each with its own icon. Nothing is typed by hand for apps.
- The website asks for 8 apps first (grey placeholders while loading) and 20 more each time you scroll to the end; typing in the search box searches all apps on the server. A tick = locked on that device.
- Websites: the lock sheet shows the browsers installed on each device. On the phone a locked site shows "This website has been closed"; on the PC plain http sites show the same page (https sites just fail to load).
- A device that disappears without saying goodbye is now marked offline within about 50 s (before, it could stay "online" and the website then said "The device did not answer").

## When something does not show up
The website now says what to do for each problem: device offline (open FreeLock on it, check internet), old FreeLock version (install the new one from `/download`), the device could not read its apps (reason shown + Scan again), or the device did not answer (steps + Try again). Apps go out in small pieces (names first, then icons 20 at a time), so a slow upload cannot cut the connection.

## Honest limits
- A person who owns the phone can still turn off Accessibility or uninstall FreeLock. Android only blocks that for company-managed (Device Owner) phones. Tip: use a **6+ digit PIN**, and FreeLock asks for the lock code before logging out of the phone app.
- iOS does not allow third-party apps to lock other apps or control the device.
- Remote file browsing is not built yet (the app only lists folder names for locking).
