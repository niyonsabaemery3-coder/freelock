# FreeLock

Lock apps / folders / websites on many devices at once, and open any connected device remotely.
No login: every device is identified by its **Device ID + Secret key**.

| Part | Tech |
|---|---|
| Web app (mobile-first, light/dark) | Next.js 14 + Tailwind CSS (static export) |
| Server | Node.js, Express, WebSocket relay, Mongoose |
| Database | MongoDB (devices + hashed keys + lock policies) |
| Agent (runs on the managed PC) | Python: screen capture, input, app/website locking |

## Run locally
```bash
docker compose up -d          # MongoDB (or use a free Atlas M0 URI in .env)
cp .env.example .env          # then: export MONGODB_URI=...   (Windows: set MONGODB_URI=...)
npm install && npm run build  # installs server + web, builds the UI
npm start                     # http://localhost:4000
```
### Installing the app on a device (what you give to people)
Give them the link **`https://YOUR-SERVER/download`**. They download one file and open it:
- Windows: `FreeLock-Setup.bat` (double-click) - installs Python by itself if missing, installs libraries, makes Desktop + Startup shortcuts, opens FreeLock.
- macOS / Linux: `bash freelock-setup.sh` (installs Python via brew/apt/dnf/pacman if missing).

The FreeLock window shows **Device ID** and **Secret key** (Copy / Show buttons) and the connection status.

### Connecting from the web app (Devices > Add)
| You enter | What happens |
|---|---|
| ID + Secret key | Direct connection (like a password) |
| ID only | You press **Send request**; a popup appears on the device; when they press **Accept** you are connected |

The device owner can tick *Always ask me to Accept* so even the key needs approval, and can press **Disconnect** at any time.
Manual run (developers): `pip install -r agent/requirements.txt && python agent/agent.py --server http://localhost:4000`
Set `PUBLIC_URL=https://your-app.onrender.com` on the server if the download scripts show a wrong address behind a proxy.
Run the agent as Administrator/root if you want website blocking (it edits the hosts file).

### Android app (phone as a managed device)
Source: `android/` (Kotlin, no UI libraries). Same flow as the PC: it shows **Device ID** + **Secret key**; you add it in the web app.
- **Build the APK without Android Studio:** push this folder to GitHub > Actions > *Build Android APK* > Run workflow > enter your server URL > download `FreeLock-apk` > save it as `agent/android/FreeLock.apk` and redeploy. `https://YOUR-SERVER/download` then offers it (Android phones get it as the main button).
  Or open `android/` in Android Studio and run *Build > Build APK* (set `freelockServer=https://...` in `android/gradle.properties`).
- On the phone: open the APK (allow "install unknown apps"), tap Start, then turn on **Accessibility > FreeLock** (needed for remote tap/type and app locking).
- **Always on the phone's owner:** Android shows its own "Start now" screen-sharing dialog every session. This cannot be skipped, even with the secret key.
- Remote control: tap/swipe/long-press/scroll/type, plus Back / Home / Recent buttons in the web Remote tab. App locking matches app name or package (`chrome`, `whatsapp`, `com.android.settings`). Website blocking is stored but **not enforced on Android yet**.

### Using it from anywhere
Everything goes through your server, so the manager and the device can be on different networks/countries; both only need internet. Phones and PCs can all manage each other through the web app (Chrome/Safari > Share > *Add to Home screen* installs it like an app).

## Free deployment
1. MongoDB Atlas free M0 cluster, copy the connection string.
2. Render (free Web Service) from your GitHub repo: Build `npm install && npm run build`, Start `npm start`, env `MONGODB_URI`.
3. Agents use `--server https://your-app.onrender.com`. (Free Render sleeps after idle; first load takes ~30s.)

## How the pieces work
- **Devices**: search, filter, select many; groups are selections (tap = select all members, expand to pick some).
- **Lock**: Apps / Folders / Websites with Locked/Unlocked filter. Applies to all selected devices; select one device or a group for different permissions. Agent enforces apps (kills the process) and websites (hosts file).
- **Remote**: pick an online device > connect with the key, or send a request and wait for **Accept** > you see the screen live and control mouse/keyboard (touch works on phones). Closing the page ends the session.
- Secret keys are stored hashed (SHA-256). Locking and policy changes always need the key; an ID alone can only send a connection request.

## Not included yet
- iOS agent (iOS does not allow remote control of the device by third-party apps). iPhones can still manage other devices through the web app.
- Android: website blocking; folder locking.
- Folder locking enforcement in the agent (policy is stored and delivered).
- C/C++ (not needed for this version).
