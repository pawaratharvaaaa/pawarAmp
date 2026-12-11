# Product Requirements Document (PRD)

## Project: **AetherAmp** — Personal Cross-Platform Poweramp-Grade Audiophile Music Player

- **Document Version**: `1.0.0`
- **Status**: Approved for Engineering Specification
- **Date**: December 2026
- **Target Platforms**: **Windows Desktop** (Windows 10/11 x64 & ARM64) & **Android** (Android 10 / API 29+ ARM64-v8a & ARMv7)
- **Companion Spec**: [REQUIREMENTS.md](REQUIREMENTS.md)

---

## 1. Executive Summary & Product Vision

### 1.1 Problem Statement
Poweramp v3 is the gold standard for local-file audiophile music playback on Android—famed for its fluid gesture-driven dark UI, tactile Waveseek waveform scrubber, rotary Bass/Treble knobs, 64-bit internal DSP engine, and clean synchronized lyrics view. However, Poweramp does not run natively on Windows Desktop, leaving personal local FLAC/Hi-Res collections fragmented between desktop and mobile experiences without consistent sound signature, preset profiles, or UI ergonomics.

### 1.2 Vision & Core Goals
Build a personal, zero-compromise, **100% offline-capable**, bit-perfect local music player that faithfully replicates **Poweramp v3's iconic visual identity, gesture ergonomics, DSP clarity, and lyrics experience** natively across both **Windows** and **Android**:

1. **Unmistakable Poweramp v3 Visual & Tactile Fidelity**: Exact dark obsidian aesthetic, dynamic album-art ambient blur backdrop, physical swipe-to-skip / swipe-to-browse gestures, interactive **Waveseek** waveform seekbar, circular rotary **Tone (Bass/Treble)** dials, and persistent morphing mini-player.
2. **Reference-Grade 64-bit Audiophile Audio Pipeline**: Custom shared native **Rust** audio engine processing all internal DSP in **64-bit IEEE-754 floating point (`f64`)**, feeding bit-perfect exclusive hardware outputs (**WASAPI Exclusive / ASIO** on Windows; **AAudio / Hi-Res Direct USB DAC** on Android).
3. **Comprehensive Local Format Playback**: Native lossless & Hi-Res playback for **FLAC** (up to 32-bit/384kHz+), **ALAC**, **WAV/RF64**, **AIFF**, **WavPack (`.wv`)**, **APE**, **DSD (`.dsf`/`.dff`)**, plus **Opus**, **Ogg Vorbis**, **AAC**, and **MP3**—complete with gapless playback, ReplayGain, and CUE sheet splitting.
4. **Strictly Offline Poweramp-Style Lyrics Section**: Zero network calls. Automatically resolves embedded metadata lyrics (`SYLT`, `USLT`, Vorbis `LYRICS`/`SYNCEDLYRICS`, MP4 `©lyr`, APEv2) and sidecar `.lrc`/`.elrc`/`.txt` files, presenting a translucent synchronized lyrics view with active-line spotlighting, tap-to-seek, enhanced word-level timestamps, and live timing offset adjustment.

---

## 2. Recommended Cross-Platform Architecture

To satisfy the dual mandate of **maximum audiophile fidelity** and **exact 60/120fps Poweramp UI parity** across **Windows** and **Android**, the system uses a unified native core + hardware-accelerated UI split:

```
┌─────────────────────────────────────────────────────────────────────────┐
│                   PRESENTATION LAYER (Flutter + Impeller)               │
│   120Hz GPU Canvas • Custom GLSL Ambient Blur • Waveseek CustomPainter  │
│   Physics Gesture Engine • Circular Rotary Knobs • Offline Lyrics View  │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ Zero-Copy FFI (dart:ffi / FRB)
┌────────────────────────────────────▼────────────────────────────────────┐
│               CORE AUDIO, DSP & LIBRARY ENGINE (Rust)                   │
│  ┌─────────────┐   ┌───────────────────────────────┐   ┌──────────────┐ │
│  │ Decoders    │──▶│ 64-bit f64 DSP Pipeline       │──▶│ Output Ring  │ │
│  │ Symphonia + │   │ ReplayGain → Preamp → EQ →    │   │ Lock-Free    │ │
│  │ libFLAC /   │   │ Tone Shelves → StereoX →      │   │ Pre-buffered │ │
│  │ FFmpeg FFI  │   │ Limiter → SoX Sinc Resampler  │   │ Gapless FIFO │ │
│  └─────────────┘   └───────────────────────────────┘   └──────┬───────┘ │
│  • SQLite Local Index + Waveform Peak Cache + Offline Lyrics Parser     │
└────────────────────────────────────┬────────────────────────────────────┘
                                     │ Platform Audio & Media Bridges
        ┌────────────────────────────┴────────────────────────────┐
        ▼                                                         ▼
┌───────────────────────────────┐         ┌───────────────────────────────┐
│        WINDOWS BRIDGE         │         │        ANDROID BRIDGE         │
│ • WASAPI Exclusive / Shared   │         │ • AAudio Low-Latency / Float  │
│ • ASIO External DAC Driver    │         │ • Direct Hi-Res / USB UAC2    │
│ • Windows SMTC & Media Keys   │         │ • OpenSL ES Fallback          │
│ • Direct File/Folder Watcher  │         │ • Kotlin MediaSessionService  │
└───────────────────────────────┘         └───────────────────────────────┘
```

### Why This Stack
- **Rust Core Audio Engine**: Guarantees deterministic memory safety with **zero garbage-collection pauses** on real-time audio callback threads, lock-free sample ring buffers, and AVX2/NEON SIMD-ready 64-bit DSP filtering across Windows and Android from a single codebase.
- **Flutter + Impeller Renderer**: Renders ahead-of-time (AOT) compiled native UI on both Windows (DirectX/Vulkan/ANGLE) and Android (Vulkan/OpenGLES) at locked 60–120fps. Enables pixel-exact custom shaders (dynamic album-art radial/Gaussian blur), spring-driven Poweramp card physics, custom rotary knobs, and smooth `CustomPainter` Waveseek rendering.
- **Thin Native Platform Bridges**: Preserves OS-native audiophile privileges (Windows WASAPI Exclusive clock-switching & ASIO; Android background foreground playback, lock-screen MediaSession controls, Bluetooth AVRCP, and Storage Access Framework / Scoped Storage).

---

## 3. Target User & Core Usage Scenarios

### 3.1 User Profile
- **Primary User**: Personal single-user audiophile listener maintaining a curated local music library (16-bit/44.1kHz CD rips, 24-bit/96–192kHz Hi-Res FLACs, DSD albums, and sidecar `.lrc` lyrics) across a Windows desktop workstation (connected to wired headphones / external USB DAC / studio monitors) and an Android phone (connected to IEMs / USB-C DAC dongle / LDAC Bluetooth headphones).
- **Privacy & Offline Constraint**: The application operates **100% locally**. No telemetry, no user accounts, no cloud syncing, and no external lyrics/metadata scraping.

### 3.2 Key User Journeys
1. **Bit-Perfect Listening at Desk (Windows)**: User opens AetherAmp on Windows, selects a 24-bit/192kHz FLAC album from their local `D:\Music\FLAC` folder. Output switches automatically via **WASAPI Exclusive** to 192 kHz on their external DAC; the Audio Info pill confirms `FLAC 24/192 → 64-bit DSP → WASAPI Exclusive 24/192`.
2. **Tactile Gesture Playback on Mobile (Android)**: User swipes left on the album art to transition smoothly to the next track, taps the **Tone** tab to adjust the circular **Bass** rotary dial to `+3.5 dB` for their IEMs, and saves the EQ profile to auto-load whenever that USB-C DAC is plugged in.
3. **Offline Synced Lyrics Sing-Along**: While playing a FLAC track with an adjacent `.lrc` file (or embedded `SYLT`/`LYRICS` tag), user taps the **Lyrics** button on the Main Player screen. Synced lyrics glide over the dimmed blurred cover art; user taps a chorus line to seek straight to that moment, and nudges timing offset by `-0.2s` to align perfectly.

---

## 4. Exact Poweramp v3 UI & UX Specification

### 4.1 Visual Design System & Color Tokens

| Token | Default Dark Obsidian Theme | Purpose |
| :--- | :--- | :--- |
| `--bg-canvas` | `#0C0D11` | Base window / scaffold background beneath blurred artwork |
| `--bg-surface-elevated` | `rgba(22, 24, 31, 0.86)` | Bottom navigation bar, EQ surface cards, modal sheets |
| `--bg-scrim-overlay` | `linear-gradient(180deg, rgba(10,11,15,0.45), rgba(10,11,15,0.92))` | Contrast scrim over blurred album art |
| `--text-primary` | `#F5F7FA` | Track title, active lyrics line, primary icons |
| `--text-secondary` | `#9CA3B2` | Artist/album line, timestamps, inactive icons |
| `--text-muted` | `rgba(245, 247, 250, 0.36)` | Inactive lyric lines, unplayed Waveseek region |
| `--accent-primary` | `#FF9E2C` (Poweramp Amber) / `#38BDF8` (Cyan) / Dynamic Art Palette | Active EQ curve, rotary arc glow, played Waveseek highlight, active tab indicator |
| `--danger-clip` | `#FF4D4F` | DSP headroom clipping indicator LED |
| `--knob-bezel` | `#1C1F28` with `#2E3342` inner rim bevel | Skeuomorphic-modern circular rotary Bass/Treble/StereoX dial ring |

- **Typography**: Clean geometric sans-serif (`Inter` / `Roboto` / `Segoe UI Variable`) with **tabular lining figures (`tnum`)** for all time counters (`02:14 / 04:48`), sample rates (`24/96`), and dB readouts (`+4.2 dB`) so numbers never jitter during playback.
- **Album Art Ambient Blur Engine**:
  - Extract dominant + secondary vibrant colors from current track cover art (fallback geometric vinyl glyph when art is missing).
  - Render blurred (`sigma = 38–55` configurable), scaled backdrop (`1.25x` crop to eliminate edge artifacts) cross-fading over `350ms` between track changes.
- **Responsive Layout Adaptation**:
  - **Android Portrait / Compact Window**: Full-bleed vertical stack matching classic Poweramp v3 mobile proportions.
  - **Windows Desktop / Landscape / Tablet**: Adaptive split-panel option—Left column: Hero Main Player (Album Art, Waveseek, Transport, Audio Pill); Right column (expandable/docked): Queue / Library Browser, Equalizer/Tone Knobs, or Live Synced Lyrics panel, while preserving single-screen exact Poweramp mode via toggle!

---

### 4.2 Screen-by-Screen Functional Blueprint

#### Screen 1: Main Player Screen (Poweramp v3 Signature View)

```
┌─────────────────────────────────────────────────────────────┐
│ [⌄]  [ FLAC • 24-bit/96kHz • 2840kbps ]   [♪ Lyrics] [⋮]    │  ← Top Header + Audio Path Pill
│                                                             │
│        ┌───────────────────────────────────────────┐        │
│        │                                           │        │
│        │                                           │        │
│   ◀─   │             ALBUM ARTWORK                 │   ─▶   │  ← Swipe L/R: Prev/Next Track
│        │         (Rounded 12dp, Elevation)         │        │    Swipe U/D: Library / Collapse
│        │                                           │        │
│        └───────────────────────────────────────────┘        │
│                                                             │
│  Track Title (Bold, Auto-Marquee)               [★ ★ ★ ☆ ☆] │  ← Title + Rating / Favorite
│  Artist Name — Album Name                       [↻]   [🔀]  │  ← Repeat & Shuffle Controls
│                                                             │
│  02:14    ▁▂▃▅▇█▇▅▃▂▁▃▅▆▇▆▅▃▂▁▂▃▅▇█▆▄▂▁▂▃▅▄▂     -02:34    │  ← Poweramp Waveseek Waveform
│           └──── Played Accent ───┘└─ Unplayed ─┘            │
│                                                             │
│     [ ◄◄ ]      [ |◄◄ ]     ( ▶ / ⏸ )     [ ►►| ]    [ ►► ] │  ← 5-Button Transport Cluster
│    Prev Cat     Prev Trk    Play/Pause   Next Trk   Next Cat│
│                                                             │
├─────────────────────────────────────────────────────────────┤
│    [ ⊞ Library ]   [ 🎛 Equalizer ]   [ 🔍 Search ]   [ ☰ ]  │  ← Bottom Navigation Bar
└─────────────────────────────────────────────────────────────┘
```

**Exact Poweramp Interactions & Details**:
1. **Top Audio Info Pill**: Displays `CODEC • BIT/KHZ • BITRATE` (e.g. `FLAC • 24/96 • 2840 kbps`). Tapping opens the **Audio Signal Path Inspector** popover detailing Decoder → 64-bit DSP Chain → Output Device & Buffer Latency.
2. **Album Art Gesture Surface**:
   - **Horizontal Drag / Fling (`Swipe Left / Right`)**: Smooth physical slide showing incoming next/previous track cover peeking from screen edge; releasing past threshold switches track with spring snap.
   - **Vertical Drag (`Swipe Up` / `Swipe Down`)**: Swiping up pulls up the active **Playing List / Folder / Album Queue** smoothly; swiping down from Main Player transitions to **Current List** or minimizes on desktop.
   - **Tap on Title / Artist**: Jump directly to current Artist or Album in Library.
   - **Desktop Keyboard & Mouse**: Left/Right arrow keys or scroll wheel on Waveseek, Spacebar Play/Pause, `L` toggles Lyrics, `E` toggles Equalizer, `Ctrl+F` focuses Search.
3. **Waveseek Bar**:
   - Generates 120–240 amplitude bars per track cached in SQLite after first scan/decode (computed in background via Rust worker thread in `<15ms` per FLAC).
   - Supports continuous finger/mouse drag scrubbing with magnified timestamp tooltip (`02:14`) and smooth visual playhead indicator.
   - Configurable visual modes: **Centered Static Waveseek** (classic Poweramp), **Bottom-Aligned Bars**, or **Simple Classic Seekbar**.
4. **5-Button Transport Cluster**:
   - **Prev Category (`◄◄`) / Next Category (`►►`)**: Jumps to the previous/next Folder, Album, or Playlist in the current queue hierarchy (a signature Poweramp feature!).
   - **Prev Track (`|◄◄`) / Next Track (`►►|`)**: Tap switches track (smart "Restart track if elapsed > 3s" configurable); Long-press performs continuous accelerated rewind/fast-forward (`2x → 4x → 8x`) with audible seek preview option.
   - **Center Play/Pause**: Tactile circular/pill button with subtle press scale & fade-in/out audio ramping (`15–30ms` anti-pop envelope).
5. **Rating & Play Modes**:
   - Tap rating widget for 1–5 star rating (or Thumbs Up/Down toggle in settings).
   - **Repeat Button Cycles**: `Repeat Off` → `Repeat List` → `Repeat Song` → `Advance List` (Poweramp's signature mode that automatically advances to the next Folder/Album when current list finishes!).
   - **Shuffle Button Cycles**: `Shuffle Off` → `Shuffle All` → `Shuffle Songs` → `Shuffle Categories` → `Shuffle Songs & Categories`.

---

#### Screen 2: Equalizer, Tone & DSP Suite (Exact Poweramp v3 Design)

Accessible via the bottom bar **Equalizer (`🎛`)** tab, containing 4 top sub-tabs:

1. **EQ (Graphic & Parametric Equalizer)**:
   - Top control strip: `[Equ]` toggle, `[Tone]` toggle, `[Limit]` (hard/soft anti-clipping limiter) toggle, `[Preset ▾]` selector, `[Save / Assign]` button, `[Graphic | Parametric]` mode switch.
   - **Spline Frequency Response Curve**: Live SVG/Canvas curve rendered across `20 Hz – 20 kHz` showing combined EQ + Tone shelf response in real time.
   - **Graphic Mode**: Horizontal scrollable vertical slider bank (10 bands default: `31, 62, 125, 250, 500, 1k, 2k, 4k, 8k, 16k Hz`; configurable to 15, 21, or **32-band ISO**), plus dedicated **Preamp** slider (`-15 dB` to `+15 dB`) on the far left. Double-tap any slider to reset to `0.0 dB`.
   - **Parametric Mode**: Add up to 32 parametric bands, each displaying Frequency (`20–20000 Hz`), Gain (`-15 to +15 dB`), Q (`0.10–16.00`), and Filter Shape (`Peaking`, `Low Shelf`, `High Shelf`, `Low Pass`, `High Pass`).
   - **Preset Auto-Assignment**: Bind presets automatically to:
     - Output Route (`Wired Jack`, `USB DAC <Device Name>`, `Bluetooth <Device Name>`, `Windows WASAPI <Device Name>`, `Built-in Speaker`)
     - Specific Track, Folder, or Genre.
2. **Tone (Signature Rotary Dials)**:
   - Two large, high-precision **circular rotary knobs** side-by-side: **BASS** (`0%–100%` / `0 to +15 dB` selectable) and **TREBLE** (`0%–100%` / `0 to +15 dB`), featuring animated segmented LED ring ticks around the dial perimeter and smooth vertical/circular drag adjustment.
   - Secondary row: **Tempo / Speed** (`0.50x – 2.00x`, pitch-preserved or direct), **Balance** (`L 100% – Center – R 100%`).
   - Configurable Tone crossover center frequencies & slopes in Audio Settings (default Bass `85 Hz`, Treble `10 kHz`).
3. **Stereo / Reverb / DSP Effects**:
   - **StereoX (Stereo Expansion)** rotary knob (`0% – 100%`), **Mono Mix** toggle, **Channel Swap (L↔R)** toggle.
   - **Reverb** toggle + rotary controls (`Mix`, `Room Size`, `Damp`, `Pre-Delay`).
4. **Audio Info / Signal Chain**:
   - Real-time diagnostic breakdown of the active pipeline:
     - `Source`: Codec, sample rate, bit depth, channel count, ReplayGain applied (`-4.2 dB`).
     - `DSP`: `64-bit IEEE-754 Float` active modules, headroom peak meter (`-0.8 dBFS`), limiter triggers count.
     - `Resampler`: Active ratio & quality (`SoX Very High Quality 95% passband` or `Bypassed / Bit-Perfect`).
     - `Output`: Selected driver, hardware device name, negotiated bit depth/sample rate, buffer size (`ms`).

---

#### Screen 3: Strictly Offline Lyrics Section (Poweramp-Style Overlay & Panel)

```
┌─────────────────────────────────────────────────────────────┐
│ [✕ Close]      Track Title — Artist       [-0.2s] [+0.2s] ⚙ │  ← Header + Live Offset Nudger
│                                                             │
│          (Blurred & Dimmed Album Art Backdrop)              │
│                                                             │
│          Softly dimmed previous lyric line                  │
│          Softly dimmed previous lyric line                  │
│                                                             │
│       ▶  ACTIVE SYNCED LYRIC LINE IN BRIGHT WHITE           │  ← Highlighted + Centered
│          (Supports word-level <mm:ss.xx> karaoke!)          │
│                                                             │
│          Softly dimmed upcoming lyric line                  │
│          Softly dimmed upcoming lyric line                  │
│          Tap any synced line to seek directly               │
│                                                             │
│                                     [ ↻ Resync to Current ] │  ← Shown on manual scroll
├─────────────────────────────────────────────────────────────┤
│  02:14  ▁▂▃▅▇█▇▅▃▂▁▃▅▆▇▆▅▃▂▁  -02:34    [ ◄◄ ] [ ⏸ ] [ ►► ] │  ← Compact Scrub & Transport
└─────────────────────────────────────────────────────────────┘
```

**Strictly Offline Lyrics Requirements**:
1. **Zero-Network Resolution Pipeline (Priority Order)**:
   1. **Embedded Synchronized Tags**:
      - ID3v2 `SYLT` frames (MP3/AIFF/WAV)
      - Vorbis Comments (`SYNCEDLYRICS`, `LYRICS`, `UNSYNCEDLYRICS`) containing `[mm:ss.xx]` timestamps (FLAC/OGG/OPUS)
      - MP4 `©lyr` atom containing synced timestamps (ALAC/M4A)
      - APEv2 `Lyrics` tag containing synced timestamps (APE/WV)
   2. **Local Sidecar Files** (searched in track directory, plus user-configured local `/Lyrics` mirror folder):
      - `<exact_audio_filename>.elrc` (Enhanced LRC with word timestamps)
      - `<exact_audio_filename>.lrc`
      - `<Artist> - <Title>.lrc`
      - `<exact_audio_filename>.txt` (unsynced plain text fallback)
   3. **Embedded Unsynchronized Tags**: ID3v2 `USLT`, plain `LYRICS`, `©lyr`, APEv2 `Lyrics`.
   4. **Empty State**: Clean offline message (`"No embedded or local .lrc/.txt lyrics found for this track"`) with quick button to **Open Local Folder** or **Edit / Paste Lyrics Locally** (saved into sidecar `.lrc`/`.txt` or tag).
2. **Synchronized Playback & Interaction**:
   - **Auto-Center Spring Scroll**: Active line smoothly scrolls to vertical center (or upper-third configurable).
   - **Tap-to-Seek**: Tapping any timestamped lyric line seeks playback immediately to `line.timestamp_ms + track_offset_ms`.
   - **Enhanced LRC (Word/Syllable Karaoke)**: Parses inline `<mm:ss.xx>` tags to progressively highlight words within the active line; degrades cleanly to line-level highlight for standard `.lrc`.
   - **Manual Scroll Pause**: User scrolling detaches auto-scroll cleanly and reveals a floating **`Resync`** pill button; auto-reattaches after 4 seconds of inactivity (configurable) or when `Resync` is tapped.
   - **Live Offset Adjustment (`-10.0s` to `+10.0s` in `100ms` increments)**: Header `[-]` / `[+]` quick controls adjust lyric timing in real time without stopping playback, with option to persist offset in app DB or write `[offset:ms]` directly into the local `.lrc` file.
   - **Reader Customization (`⚙`)**: Font size (`14sp – 28sp`), Alignment (`Left` / `Center`), Backdrop Dimming (`40% – 95%`), Bold active line toggle, Hide timestamps toggle.

---

#### Screen 4: Essential Local Library, Folder Browser & Mini-Player

To play local FLAC and other audio files cleanly in a Poweramp workflow, v1 includes a streamlined, ultra-fast local library & folder browser:
- **Navigation Categories**: **Folders** (Flat & Folder Hierarchy tree—essential for Poweramp users!), **All Songs**, **Albums**, **Artists**, **Album Artists**, **Genres**, **Playlists (`.m3u` / `.m3u8` / internal)**, **Recently Added**, **Most Played**.
- **Folder Management**: Select one or more local root folders (e.g., `D:\Music` on Windows; `/storage/emulated/0/Music` or SD Card via SAF on Android) with incremental background scanner (`>2,000 tracks/sec` metadata indexing via Rust multi-threaded tagger).
- **Persistent Mini-Player**: Docked right above the bottom navigation bar whenever viewing Library, Folders, Search, or Settings:
  - Displays small album art, Track Title + Artist, thin Waveseek progress strip, Play/Pause button.
  - **Swipe Left/Right** on Mini-Player skips tracks; **Tap** or **Swipe Up** expands smoothly into Main Player Screen.

---

## 5. Audio Quality & DSP Specifications Summary

| Capability | Requirement |
| :--- | :--- |
| **Internal DSP Precision** | **64-bit IEEE-754 floating point (`f64`)** end-to-end across gain, EQ, Tone, StereoX, and mixing |
| **Supported Audio Codecs** | FLAC (up to 32-bit/384kHz+), ALAC, WAV/BWF/RF64 (PCM & Float32/64), AIFF, WavPack (`.wv`), Monkey's Audio (`.ape`), TTA, DSD (`.dsf`, `.dff`), Opus, Ogg Vorbis, AAC/M4A, MP3, Musepack (`.mpc`) |
| **Windows Audio Backends** | **WASAPI Exclusive** (bit-perfect, event-driven, auto sample-rate matching), **WASAPI Shared**, **ASIO** (for external USB DACs) |
| **Android Audio Backends** | **AAudio** (`LOW_LATENCY`, `FLOAT` / `I24_PACKED` / `I32`), **Direct Hi-Res / USB Audio Class 2.0**, **OpenSL ES** fallback |
| **Gapless Playback** | Zero-sample gap pre-buffering between sequential tracks & CUE sheet sub-tracks |
| **Resampling & Dither** | Bypass when hardware matches source (bit-perfect mode); otherwise **SoX-grade Polyphase Sinc Resampler** (`24-bit+` precision) + selectable TPDF / Noise-Shaped dither |
| **Loudness & Protection** | **ReplayGain** (Track, Album, R128 EBU, Auto-Album/Track mode, configurable Preamp + Clip Prevention) + Soft/Hard Limiter |

---

## 6. Out of Scope (v1.0) & Future Roadmap (v1.1+)

To keep Version 1.0 razor-focused on exact Poweramp UI, 64-bit DSP fidelity, local playback, and offline lyrics:
- **Explicitly Excluded from v1.0**:
  - Any internet connectivity: online lyrics fetching, streaming services, Last.fm scrobbling, album-art web downloading.
  - Cloud sync or user accounts.
- **Targeted for v1.1+ / Future Releases**:
  - Milkdrop / ProjectM `.milk` real-time GPU audio visualizations overlay.
  - Full embedded tag writer/editor (writing ID3v2/FLAC cover art & metadata tags back to files).
  - Android Auto & WearOS companion integration, and Windows System Tray mini-widget / global hotkeys customization.
  - Parametric EQ AutoEQ `.txt` profile importer (Crinacle / Oratory1990 headphone target import).

---

## 7. Release Acceptance Criteria

1. **Audio Bit-Perfection Verification**: Playing a 24-bit/96kHz FLAC with EQ/Tone/ReplayGain bypassed over **WASAPI Exclusive** (Windows) or compatible **USB DAC** (Android) delivers unaltered 24-bit/96kHz PCM frames without OS resampling.
2. **Zero Audible Artifacts**: No clicks, pops, or buffer underruns during Play/Pause, rapid Waveseek scrubbing, track skipping, or gapless album/CUE transitions on 24-bit/192kHz files.
3. **UI Frame Pacing**: Main player swipe gestures, Waveseek scrubbing, rotary knob rotation, and synced lyrics scrolling sustain **≥ 60 fps** (120 fps on 120Hz displays) with `< 16 ms` touch-to-visual latency.
4. **Offline Lyrics Accuracy**: Embedded `SYLT`/Vorbis `LYRICS` and local `.lrc`/`.elrc` files load within `< 50 ms` on track change, stay synchronized within `±30 ms`, and function completely offline with Airplane Mode enabled / network disabled.
