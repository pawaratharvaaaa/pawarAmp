# PawarAmp

A local Poweramp-inspired audiophile music player featuring a 64-bit IEEE-754 audio engine (`numpy` / `scipy` / PortAudio WASAPI), strictly offline synchronized lyrics (`.lrc` / `.elrc` / embedded tags), interactive waveform scrubbing (`WaveseekBar`), queue management, Pinterest-style tap-and-hold library actions, and a React + Tailwind v4 interface.

## Prerequisites

- **Python 3.12+** (Desktop / Local Web Mode)
- **Node.js 18+** & **npm**
- **JDK 17** & **Android SDK 35** (only if building Android APK)

## Setup & Run (Desktop / Local Web)

```powershell
# 1. Create and activate Python virtual environment
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 2. Install frontend dependencies and build bundle
cd frontend
npm install
npm run build
cd ..

# 3. Launch the local server (or use Start-PawarAmp.bat)
.\.venv\Scripts\python.exe launch_aetheramp.py --port 8765
```

Then open `http://127.0.0.1:8765/` in your browser (or launch the desktop window via `Start-PawarAmp.bat` or standalone `PawarAmp.exe`).

## Build Windows Standalone EXE

```powershell
.\build_exe.ps1
```

Outputs `PawarAmp.exe` (windowed desktop WebView2 + embedded Python/WASAPI audio engine).

## Build Android APK

The `android/` folder packages the exact PawarAmp UI inside a standalone offline Android app powered by **AndroidX Media3 (`ExoPlayer` + `MediaSessionService`)**, hardware Android `Equalizer`/`BassBoost`/`PresetReverb`, native FLAC tag & cover art parsing, `MediaStore` / SAF local music scanning, song-themed seekable lockscreen/notification media controls, and Pinterest-style tap-and-hold song options:

```powershell
.\build_apk.ps1
```

Outputs `PawarAmp.apk` (and `android\app\build\outputs\apk\debug\app-debug.apk`).
