# ClipSnap – YouTube Video Clipping & Recording Assistant

Record a browser tab, trim a clip and crop away the surrounding page. ClipSnap uses Chrome Manifest V3 and a local FastAPI service with FFmpeg. Use it only with content you have permission to record.

![Illustrative ClipSnap demo](preview.png)

*Interactive example from my portfolio.*

> **DRM / Content Protection**: ClipSnap never bypasses DRM or downloads protected streams.

---

## Installation

### 1. Install the Chrome Extension
1. Open `chrome://extensions` in Chrome.
2. Enable **Developer mode** → click **Load unpacked**.
3. Select `the extracted ClipSnap folder containing manifest.json`.
4. Open any YouTube video — click the **purple scissors icon** next to YouTube's player controls (or press **`Alt+Shift+C`**).

### 2. Install Full FFmpeg (required for trimming / MP4 conversion / cropping)
This machine currently only has a stripped BlueStacks `ffmpeg.exe` (`--disable-decoders`), which ClipSnap intentionally rejects. Install full FFmpeg:
```powershell
winget install Gyan.FFmpeg
```
(ClipSnap auto-detects `ffmpeg` from `PATH`, WinGet packages, `C:\ffmpeg\bin\ffmpeg.exe`, or `CLIPSNAP_FFMPEG_PATH` in `backend/.env`.)

### 3. Start the Local Backend (Port 8766)
```powershell
cd backend
pip install -r requirements.txt
Copy-Item .env.example .env
# Optional: set CLIPSNAP_AUTH_TOKEN in .env (auto-generated into backend/.clipsnap-token otherwise)

# One-time silent start:
powershell -ExecutionPolicy Bypass -File start-backend.ps1

# Optional Windows logon autostart (10s delay, least privilege):
powershell -ExecutionPolicy Bypass -File install-autostart.ps1

# Status / Stop / Uninstall:
powershell -ExecutionPolicy Bypass -File check-status.ps1
powershell -ExecutionPolicy Bypass -File stop-backend.ps1
powershell -ExecutionPolicy Bypass -File uninstall-autostart.ps1 -StopNow
```

Copy your auth token from `backend/.clipsnap-token` (or `backend/.env`) into **ClipSnap toolbar popup → Settings → Backend Auth Token**.

---

## Keyboard Shortcuts
- `Alt+Shift+C`: Toggle floating ClipSnap panel
- `Alt+Shift+A`: Set start time from playback
- `Alt+Shift+E`: Set end time from playback
- `Alt+Shift+R`: Start / Stop tab recording
