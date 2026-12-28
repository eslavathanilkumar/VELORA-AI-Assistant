# VELORA Android Application Guide (Zero Developer Options)

You can use **VELORA as a standalone Android application** immediately without enabling Android Developer Options or USB Debugging:

1. Double-click **VELORA** on your Windows Desktop (`VELORA.lnk`) or run `Launch_VELORA.vbs`.
2. Open the **PC ↔ Mobile Link** tab inside VELORA on your PC.
3. Click **New QR & PIN**.
4. On your Android phone (connected to the same Wi-Fi), open your camera or browser and scan the QR code.
   - If Chrome shows a local HTTPS certificate prompt (`Your connection is not private`), tap **Advanced → Proceed** (this is your own PC's auto-generated local certificate so Chrome allows Microphone Voice Commands and PWA app installation).
5. Your Android phone pairs automatically! Tap **Install App** (or Chrome menu `⋮` → **Add to Home screen / Install app**) to add **VELORA** to your Android app drawer as a full-screen standalone application.

## Optional Native APK Packaging (Capacitor)
If you ever install Node + Android Studio on a build machine, `capacitor.config.json` in this folder is pre-configured to wrap `frontend/` into a native `.apk`.
