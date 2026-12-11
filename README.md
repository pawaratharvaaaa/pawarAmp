# pawarAmp (AetherAmp)

A local Poweramp-inspired audiophile music player featuring a 64-bit IEEE-754 audio engine (`numpy` / `scipy` / PortAudio WASAPI), strictly offline synchronized lyrics (`.lrc` / `.elrc` / embedded tags), interactive waveform scrubbing (`WaveseekBar`), queue management, and a React + Tailwind v4 interface.

## Prerequisites

- **Python 3.12+**
- **Node.js 18+** & **npm**

## Setup & Run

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

# 3. Launch the local server (or use Start-AetherAmp.bat)
.\.venv\Scripts\python.exe launch_aetheramp.py --port 8765
```

Then open `http://127.0.0.1:8765/` in your browser (or launch the desktop window via `Start-AetherAmp.bat`).
