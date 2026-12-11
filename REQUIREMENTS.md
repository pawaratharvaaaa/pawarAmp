# Technical & Functional Requirements Specification

## Project: **AetherAmp** — Cross-Platform Poweramp-Grade Audiophile Music Player

- **Specification Version**: `1.0.0`
- **Date**: December 2026
- **Companion PRD**: [PRD.md](PRD.md)
- **Target Platforms**: Windows 10/11 (`x86_64`, `aarch64`) & Android 10+ (`API 29–35`, `arm64-v8a`, `armeabi-v7a`)

---

## 1. System Architecture & Technology Stack

### 1.1 Workspace Crate & Module Structure

```text
poweramp-music-player/
├── rust/
│   ├── Cargo.toml                  # Rust workspace manifest
│   ├── poweramp_core/              # Playback state machine, gapless queue, device manager
│   ├── poweramp_dsp/               # 64-bit f64 DSP graph, biquad EQ, Tone, StereoX, Limiter, Sinc resampler
│   ├── poweramp_decoders/          # Symphonia + libFLAC + FFmpeg FFI + DSD (.dsf/.dff) + CUE splitter
│   ├── poweramp_lyrics/            # Strictly offline embedded tag + .lrc/.elrc/.txt parser & charset detector
│   ├── poweramp_library/           # Parallel file scanner, tagger (Lofty), waveform generator, SQLite DAL
│   ├── poweramp_backends/          # Windows WASAPI/ASIO & Android AAudio/OpenSL ES/Direct USB HAL
│   └── poweramp_ffi/               # flutter_rust_bridge (FRB v2) bindings & C ABI exports
├── app/                            # Flutter 3.24+ UI project (Windows + Android)
│   ├── lib/
│   │   ├── theme/                  # Poweramp dark obsidian tokens, ambient blur shader, typography
│   │   ├── screens/
│   │   │   ├── main_player/        # Gesture album art, Waveseek, 5-button transport, Audio Pill
│   │   │   ├── equalizer/          # Graphic (10–32 band) + Parametric EQ, Tone Rotary Knobs, Stereo/Reverb
│   │   │   ├── lyrics/             # Translucent offline synced lyrics overlay, tap-to-seek, offset UI
│   │   │   ├── library/            # Folder tree, Albums, Artists, Songs, Playlists, Search
│   │   │   └── settings/           # Audio Output, Resampler, Look & Feel, Library Folders, Lyrics Prefs
│   │   └── widgets/                # RotaryKnob, WaveseekPainter, SplineEqGraph, MiniPlayerBar
│   ├── windows/                    # Win32 runner + SMTC media key bridge + ASIO/WASAPI manifest
│   └── android/                    # Kotlin MediaSessionService, Foreground Service, USB DAC Intent & SAF
├── PRD.md
└── REQUIREMENTS.md
```

### 1.2 Toolchain & Runtime Dependencies

| Layer | Component / Crate / Package | Minimum Version | Purpose |
| :--- | :--- | :--- | :--- |
| **UI Framework** | Flutter SDK (Impeller enabled) | `3.24.0+` | 60/120fps cross-platform rendering, custom shaders, physics gestures |
| **Language** | Dart | `3.5.0+` | UI state, FFI bindings (`flutter_rust_bridge` v2) |
| **Core Native** | Rust Toolchain (`rustc` / `cargo`) | `1.82.0+` | Memory-safe real-time audio engine & cross-platform libraries |
| **Audio Decoding** | `symphonia` + `claxon` / `libflac-sys` + `ffmpeg-next` | Latest stable | Native FLAC, ALAC, WAV, AIFF, Opus, Vorbis, AAC, MP3 + fallback for APE/WV/TTA/MPC |
| **Tag & Cover Art** | `lofty` | `0.21+` | Zero-copy/fast reading of ID3v2, Vorbis, MP4, APEv2, ReplayGain, `SYLT`/`USLT` |
| **Resampling** | `rubato` (FFT/Sinc) / `libsoxr` FFI | `0.15+` / `0.1.3` | High-precision polyphase Sinc resampling (`>140 dB` SNR) |
| **Lock-Free IPC** | `rtrb` + `arc-swap` | `0.3+` / `1.7+` | Wait-free SPSC sample ring buffers & lock-free DSP config updates |
| **Database** | `rusqlite` (bundled SQLite + FTS5) | `0.32+` | Local music index, waveform peak blobs, presets, offline lyric offsets |
| **Text Encoding** | `chardetng` + `encoding_rs` | `0.1+` / `0.8+` | Offline charset auto-detection for legacy `.lrc` & ID3 tags |
| **Windows HAL** | `windows` crate (WASAPI + SMTC) + optional ASIO FFI | `0.58+` | WASAPI Exclusive/Shared event-driven mode, hardware rate switching, SMTC |
| **Android HAL** | `oboe` (via `ndk` / C++ shim) + Kotlin `media3-session` | API 29–35 / NDK r27 | AAudio Low-Latency/Float, Direct USB PCM, `MediaSessionService` |

---

## 2. Functional Requirements Matrix

### 2.1 Exact Poweramp v3 UI & Interaction (`FR-UI`)

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| `FR-UI-001` | **Dynamic Ambient Blurred Backdrop** | Extract dominant and secondary palette colors from current track cover art; render Gaussian-blurred (`sigma` 20–60 configurable), `1.25x` scaled cover image behind dark gradient scrim, cross-fading smoothly (`350ms`) on track transition. |
| `FR-UI-002` | **Main Player Hierarchy** | Top header (`Back/Collapse`, tappable `Audio Info Pill`, `Lyrics` icon, `Overflow ⋮`); Center `Album Artwork` card; `Track Title` (auto-marquee on overflow) + `Artist — Album`; `Rating` + `Repeat`/`Shuffle` buttons; `Waveseek` bar with left/right timecodes; `5-Button Transport Cluster`; `4-Tab Bottom Bar` (`Library`, `Equalizer`, `Search`, `Settings`). |
| `FR-UI-003` | **Poweramp Album Art Gestures** | **Horizontal drag/fling**: physical slide transition with next/previous track cover peeking at screen edge; threshold > 25% width or fling velocity > `600 px/s` commits track switch. **Vertical swipe up**: pushes active queue/folder view. **Vertical swipe down**: transitions back to current list / collapses player. |
| `FR-UI-004` | **Waveseek Waveform Scrubber** | Render 160–240 amplitude peak bars across bar width. Played bars render in `--accent-primary`; unplayed bars in muted translucent gray. Dragging displays live floating timestamp pill (`MM:SS / MM:SS`) and seeks audio cleanly with zero clicks. Supports 3 modes: `Centered Static Wave`, `Bottom Bars`, `Classic Linear Slider`. |
| `FR-UI-005` | **5-Button Transport & Smart Hold** | Center `Play/Pause`, inner `Prev Track` / `Next Track` (tap restarts track if position > 3s, configurable; hold scrubs backward/forward at escalating `2x/4x/8x` speed), outer `Prev Category` / `Next Category` (jumps folders/albums/playlists). |
| `FR-UI-006` | **Poweramp Play Mode Cycles** | **Repeat**: `Off` → `Repeat List` → `Repeat Song` → `Advance List` (auto-advances to next folder/album at end of list). **Shuffle**: `Off` → `All Songs` → `Songs Only` → `Categories Only` → `Songs & Categories`. |
| `FR-UI-007` | **Persistent Morphing Mini-Player** | Docked above bottom bar on all non-player screens; displays thumbnail, title, artist, thin progress strip, Play/Pause. Supports horizontal swipe to change tracks and tap/swipe-up to expand to Main Player. |
| `FR-UI-008` | **Desktop Adaptive Mode (Windows)** | Below `900px` width renders single-column exact Poweramp mobile layout. At `>= 900px` width offers toggleable **Split View** (Main Player fixed left `420–480px`; Library / Equalizer / Lyrics docked right) while preserving exact single-pane Poweramp layout mode. |

### 2.2 Audio Decoding, Playback & Output (`FR-AUD`)

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| `FR-AUD-001` | **Lossless & Hi-Res Codecs** | Decode FLAC (up to 32-bit / 384kHz+), ALAC, WAV/BWF/RF64 (PCM 8/16/24/32 + IEEE Float 32/64), AIFF, WavPack (`.wv`), Monkey's Audio (`.ape`), TTA, and DSD (`.dsf`/`.dff` via DoP or 64-bit SDM decimation to PCM). |
| `FR-AUD-002` | **Lossy & Modern Codecs** | Decode Opus, Ogg Vorbis, AAC/HE-AAC (`.m4a`, `.aac`), MP3 (CBR/VBR/ABR with Xing/LAME gapless metadata), Musepack (`.mpc`). |
| `FR-AUD-003` | **Sample-Accurate Gapless Playback** | Pre-open and pre-decode upcoming track (`next_decoder`) into ring buffer before EOF of current track. Zero silence frames or click discontinuities between consecutive tracks (validated via continuous sine wave split across two FLAC files). |
| `FR-AUD-004` | **CUE Sheet Virtual Tracks** | Parse external `.cue` files and embedded FLAC `CUESHEET` blocks; expose individual sub-tracks with accurate `INDEX 01` start/end sample offsets and gapless sub-track transitions. |
| `FR-AUD-005` | **Windows Exclusive Bit-Perfect Output** | Support **WASAPI Exclusive** (event-driven, bypasses Windows Mixer/APO, dynamically switches hardware clock to match source rate e.g. `44.1 / 48 / 88.2 / 96 / 176.4 / 192 / 384 kHz`), **WASAPI Shared**, and **ASIO** (for external USB DACs). |
| `FR-AUD-006` | **Android Hi-Res & AAudio Output** | Support **AAudio** (`AAUDIO_PERFORMANCE_MODE_LOW_LATENCY`, `FLOAT`/`I24_PACKED`/`I32`), **Direct USB Audio (UAC2)** rate-matching when external USB DAC is attached, and **OpenSL ES** fallback. |
| `FR-AUD-007` | **Smooth Volume & Anti-Pop Ramping** | Apply `15–25ms` cosine/linear fade ramp on Play, Pause, Stop, Seek, and Track Jump to prevent hardware DC-step pops/clicks. |

### 2.3 64-Bit DSP Engine, Equalizer & Tone (`FR-DSP`)

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| `FR-DSP-001` | **64-Bit Floating-Point Pipeline** | All internal sample processing from decoder output through ReplayGain, Preamp, EQ, Tone, StereoX, Balance, Reverb, and Limiter operates strictly in **64-bit IEEE-754 `f64`** (`double`). |
| `FR-DSP-002` | **Real-Time Lock-Free Audio Thread** | Audio output callback performs **zero heap allocations**, **zero mutex locks**, and **zero file/DB I/O**. UI parameter updates publish lock-free parameter snapshots via atomic swap and smooth over `10–20ms` to prevent zipper artifacts. |
| `FR-DSP-003` | **Graphic & Parametric Equalizer** | **Graphic Mode**: 10-band default (`31Hz–16kHz`) switchable to 15, 21, or 32 ISO bands (`-15 dB` to `+15 dB`). **Parametric Mode**: 1–32 bands with custom Frequency (`20–20000 Hz`), Gain (`-15 to +15 dB`), Q (`0.1–16.0`), and Filter Type (`Peaking`, `LowShelf`, `HighShelf`, `LowPass`, `HighPass`). Live spline curve graph overlays controls. |
| `FR-DSP-004` | **Poweramp Circular Tone Knobs** | Dual tactile rotary dials: **Bass** (Low Shelf, default `fc = 85 Hz, Q = 0.707`, configurable) and **Treble** (High Shelf, default `fc = 10 kHz, Q = 0.707`, configurable), plus **Preamp** (`-15 to +15 dB`), **Balance**, and **Tempo/Speed** (`0.50x–2.00x`). |
| `FR-DSP-005` | **Anti-Clipping Limiter & ReplayGain** | Read `REPLAYGAIN_TRACK_GAIN`, `REPLAYGAIN_ALBUM_GAIN`, `*_PEAK`, and `R128_*` tags; apply configurable Preamp + Peak-based clip prevention. Soft-knee lookahead Limiter (`-0.1 dBFS` ceiling) prevents digital clipping under heavy EQ boosts; visual Clip LED tracks limiter activity. |
| `FR-DSP-006` | **Device & Track Preset Auto-Bind** | Persist unlimited user EQ/Tone presets. Support automatic preset switching bound to connected output device ID/name (e.g., `USB DAC`, `Bluetooth Device`, `Headphone Jack`, `Speakers`), track, folder, or genre. |
| `FR-DSP-007` | **High-Precision Resampler & Dither** | When `source_rate == hardware_rate` (or Bit-Perfect Direct Mode enabled), resampler is **100% bypassed**. Otherwise use polyphase Sinc resampling (`>95%` passband, `>140 dB` stopband attenuation) with selectable `None`, `TPDF`, or `Noise-Shaped` dither on truncation to 16/24-bit integer output. |

### 2.4 Strictly Offline Lyrics Section (`FR-LYR`)

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| `FR-LYR-001` | **Zero-Network Guarantee** | Lyrics subsystem contains **no HTTP client or network endpoints**. Android builds MUST NOT declare `android.permission.INTERNET` in `AndroidManifest.xml`. |
| `FR-LYR-002` | **Deterministic Resolution Order** | Resolve lyrics in strict order: (1) Embedded Synced tags (`SYLT`, synced Vorbis `SYNCEDLYRICS`/`LYRICS`, synced MP4 `©lyr`, APEv2 `Lyrics`), (2) Local sidecar `.elrc` → `.lrc` (matching `<audio_stem>` or `<Artist> - <Title>`) in track folder or configured local `/Lyrics` root, (3) Local sidecar `.txt`, (4) Embedded Unsynced tags (`USLT`, plain `LYRICS`). |
| `FR-LYR-003` | **LRC / ELRC Format & Encoding** | Parse `[mm:ss.xx]`, `[mm:ss.xxx]`, `[hh:mm:ss.xx]`, multi-timestamp lines (`[00:10.00][01:20.00]Line`), `[offset:±ms]`, and Enhanced LRC inline word tags `<mm:ss.xx>`. Auto-detect UTF-8, UTF-16LE/BE, Shift-JIS, GBK, Windows-1251, and Latin-1 encodings without mojibake. |
| `FR-LYR-004` | **Synced View & Tap-to-Seek** | Active line highlights at full opacity and bold scale, smoothly auto-centering via spring animation over dimmed album artwork. Tapping any synced line seeks playback to `line_ms + track_offset_ms`. |
| `FR-LYR-005` | **Manual Scroll & Live Offset Nudger** | Manual scrolling pauses auto-scroll and shows floating `Resync` button (auto-resumes after 4s idle). Header `[-100ms]` / `[+100ms]` buttons adjust sync offset (`±10.0s`) live, saving per track in SQLite or exporting `[offset:ms]` into local `.lrc`. |
| `FR-LYR-006` | **Local Lyrics Paste / Editor** | Provide offline modal to inspect raw `.lrc`/tag text or paste/edit local lyrics and save as sidecar `<track_stem>.lrc` / `.txt` when no lyrics exist. |

### 2.5 Essential Local Library & OS Integration (`FR-LIB` / `FR-OS`)

| ID | Requirement | Acceptance Criteria |
| :--- | :--- | :--- |
| `FR-LIB-001` | **Multi-Root Incremental Scanner** | Scan configured local directories (plus Android SAF URI permissions) using multi-threaded Rust traversal; index `>= 2,000 tracks/sec` on NVMe/UFS storage, pruning deleted files and re-reading modified mtimes cleanly. |
| `FR-LIB-002` | **Poweramp Browsing Categories** | Browse by **Folders Hierarchy**, **Folders (Flat)**, **All Songs**, **Albums**, **Artists**, **Album Artists**, **Genres**, **Playlists (`.m3u`/`.m3u8`/internal)**, **Recently Added**, and **Most Played**; instant SQLite FTS5 search across titles, artists, albums, filenames, and lyrics text. |
| `FR-OS-001` | **Windows SMTC & Global Shortcuts** | Register `SystemMediaTransportControls` displaying cover art, title, artist, and supporting hardware media keys (`Play/Pause`, `Next`, `Prev`, `Stop`), plus app keyboard shortcuts (`Space`, `Left/Right`, `L` Lyrics, `E` EQ, `M` Mute). |
| `FR-OS-002` | **Android Foreground MediaSession** | Run playback in a Kotlin `MediaSessionService` foreground service with album art lock-screen notification, Bluetooth AVRCP metadata/buttons, headphone unplug auto-pause, and Android audio focus handling (`AUDIOFOCUS_GAIN` / ducking toggle). |

---

## 3. 64-Bit DSP Pipeline & Mathematical Specification

### 3.1 Signal Flow Order

```text
[Decoded Native Frame (PCM i16/i24/i32/f32/f64 or DSD)]
   │
   ├─► (If DSD .dsf/.dff & DoP disabled) ─► 64-bit FIR SDM-to-PCM Decimator
   ├─► Convert to Normalized 64-bit f64 [-1.0, +1.0]
   │
   ▼
[1. ReplayGain Multiplier]  g_rg = 10^((rg_db + rg_preamp_db) / 20), clamped by peak if clip-protect ON
   ▼
[2. Master EQ Preamp]       g_pre = 10^(preamp_db / 20)
   ▼
[3. Graphic / Parametric EQ Cascade]  N x Direct Form II Transposed 64-bit Biquads (N <= 32)
   ▼
[4. Tone Shelves]           Bass Low-Shelf Biquad (default 85 Hz) → Treble High-Shelf Biquad (default 10 kHz)
   ▼
[5. Stereo Processing]      Mid/Side Matrix: M = 0.5*(L+R), S = 0.5*(L-R)*width; Balance L/R pan; Mono/Swap
   ▼
[6. Optional Reverb]        Freeverb/FDN 64-bit wet/dry stereo processor
   ▼
[7. Tempo / Pitch (Optional)] WSOLA / Phase Vocoder time-stretcher (bypassed when speed == 1.00x)
   ▼
[8. Digital Volume (Optional)] 64-bit logarithmic gain (bypassed when using hardware/WASAPI/DVC volume)
   ▼
[9. Soft-Knee Lookahead Limiter]  Ceiling = -0.1 dBFS (0.98855); prevents clipping when Limiter ON
   ▼
[10. Polyphase Sinc Resampler]     Bypassed if fs_source == fs_device; else SoX-grade f64 Sinc interpolation
   ▼
[11. Output Format Quantizer + Dither]  f64 → f32 / i32 / i24_packed / i16 (+ TPDF or Noise-Shaped dither)
```

### 3.2 64-Bit Biquad Filter Specification (RBJ Audio EQ Cookbook)

Each Graphic and Parametric EQ band and Tone shelf uses a **Direct Form II Transposed (`DF2T`)** structure in `f64` to eliminate low-frequency coefficient quantization noise at high sample rates (e.g., `20 Hz` at `192 kHz` or `384 kHz`):

$$
y[n] = b_0' x[n] + z_1[n-1]
$$
$$
z_1[n] = b_1' x[n] - a_1' y[n] + z_2[n-1]
$$
$$
z_2[n] = b_2' x[n] - a_2' y[n]
$$

Where normalized coefficients $(b_0', b_1', b_2', a_1', a_2')$ are computed from raw RBJ coefficients by dividing each by $a_0$ ($b_k' = b_k / a_0$, $a_k' = a_k / a_0$):
- $A = 10^{\text{gain\_dB}/40}$, $\omega_0 = 2\pi f_c / f_s$, $\alpha = \sin(\omega_0) / (2Q)$
- Peaking EQ (unnormalized):
  - $b_0 = 1 + \alpha A$, $b_1 = -2\cos(\omega_0)$, $b_2 = 1 - \alpha A$
  - $a_0 = 1 + \alpha / A$, $a_1 = -2\cos(\omega_0)$, $a_2 = 1 - \alpha / A$
- Low Shelf / High Shelf follow standard RBJ shelf equations using slope $S$ or $Q$.
- **Frequency Guard**: Any band whose $f_c \ge 0.49 \cdot f_s$ is smoothly bypassed to prevent Nyquist instability at lower sample rates (e.g., `16 kHz` band when playing `32 kHz` audio).

---

## 4. Offline Lyrics Specification & Parsing Grammar

### 4.1 Resolution Priority Waterfall

```text
Track Loaded (path, metadata_tags)
  ├──► 1. Check Embedded Synced Tags
  │        ├── ID3v2 SYLT frames (convert MPEG frame timestamps via sample_rate/frame_size if needed)
  │        ├── Vorbis SYNCEDLYRICS / LYRICS (if regex detects ^\[(\d{1,2}:)?\d{2}:\d{2}(\.\d{1,3})?\])
  │        ├── MP4 ©lyr atom (if regex detects LRC timestamps)
  │        └── APEv2 Lyrics tag (if regex detects LRC timestamps)
  ├──► 2. Check Local Sidecar Synced Files (UTF-8 / BOM / chardetng)
  │        ├── <track_dir>/<track_stem>.elrc
  │        ├── <track_dir>/<track_stem>.lrc
  │        ├── <track_dir>/<artist> - <title>.lrc
  │        └── <custom_local_lyrics_dir>/<track_stem>.lrc
  ├──► 3. Check Local Sidecar Plain Text
  │        └── <track_dir>/<track_stem>.txt
  └──► 4. Check Embedded Unsynced Tags
           └── ID3v2 USLT / Vorbis LYRICS / UNSYNCEDLYRICS / MP4 ©lyr / APEv2 Lyrics
```

### 4.2 LRC / Enhanced LRC Parsing Rules

- **Line Timestamp Pattern**: `\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]`
  - Millisecond normalization: `.xx` (2 digits) multiplies by `10` (centiseconds); `.xxx` (3 digits) uses literal milliseconds; `.x` (1 digit) multiplies by `100`.
- **Multiple Timestamps Per Line**: `[00:15.20][01:22.45]Line text` creates two sorted `LyricLine` entries sharing identical text at `15200 ms` and `82450 ms`.
- **Enhanced Word Timestamps (`ELRC`)**: `<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>` tokens split the line into `Vec<LyricWord { start_ms, text }>` segments for progressive highlight fill.
- **Metadata Headers**: Extract `[offset:±ms]`, `[ar:]`, `[ti:]`, `[al:]`, `[by:]` without displaying them as lyric lines.
- **Sorting & Deduplication**: Sort parsed lines ascending by `timestamp_ms`; preserve blank lines with timestamps as intentional instrumental break markers (`♪` visual gap indicator).

---

## 5. Local Data Persistence Schema (SQLite WAL Mode)

SQLite runs with `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`.

```sql
CREATE TABLE folders (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
    display_name TEXT NOT NULL,
    is_root INTEGER NOT NULL DEFAULT 0,
    last_scanned_at INTEGER NOT NULL
);

CREATE TABLE tracks (
    id INTEGER PRIMARY KEY,
    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
    file_path TEXT NOT NULL UNIQUE,
    file_size INTEGER NOT NULL,
    mtime_ns INTEGER NOT NULL,
    cue_sheet_path TEXT,                -- NULL for normal files; path for CUE virtual tracks
    cue_index_start_ms INTEGER,         -- Sub-track start for CUE
    cue_index_end_ms INTEGER,           -- Sub-track end for CUE
    title TEXT NOT NULL,
    artist TEXT NOT NULL DEFAULT 'Unknown Artist',
    album_artist TEXT,
    album TEXT NOT NULL DEFAULT 'Unknown Album',
    genre TEXT,
    track_number INTEGER,
    disc_number INTEGER,
    year INTEGER,
    duration_ms INTEGER NOT NULL,
    codec TEXT NOT NULL,                -- 'FLAC', 'ALAC', 'WAV', 'DSD64', 'OPUS', 'MP3', etc.
    sample_rate INTEGER NOT NULL,
    bit_depth INTEGER NOT NULL,
    channels INTEGER NOT NULL,
    bitrate_kbps INTEGER NOT NULL,
    rg_track_gain_db REAL,
    rg_track_peak REAL,
    rg_album_gain_db REAL,
    rg_album_peak REAL,
    rating INTEGER NOT NULL DEFAULT 0,  -- 0..5 stars
    play_count INTEGER NOT NULL DEFAULT 0,
    last_played_at INTEGER,
    added_at INTEGER NOT NULL,
    artwork_hash TEXT,                  -- SHA-256 of embedded/folder cover for disk cache lookup
    has_embedded_lyrics INTEGER NOT NULL DEFAULT 0,
    lyrics_offset_ms INTEGER NOT NULL DEFAULT 0
);

CREATE VIRTUAL TABLE tracks_fts USING fts5(
    title, artist, album, file_path,
    content='tracks', content_rowid='id'
);

CREATE TABLE waveforms (
    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
    sample_count INTEGER NOT NULL,      -- Default 200 bars
    peaks BLOB NOT NULL                 -- Packed u8 normalized RMS/peak magnitudes [0..255]
);

CREATE TABLE eq_presets (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    is_builtin INTEGER NOT NULL DEFAULT 0,
    mode TEXT NOT NULL CHECK(mode IN ('graphic', 'parametric')),
    preamp_db REAL NOT NULL DEFAULT 0.0,
    bass_knob REAL NOT NULL DEFAULT 0.0,
    treble_knob REAL NOT NULL DEFAULT 0.0,
    stereo_expand REAL NOT NULL DEFAULT 0.0,
    limiter_enabled INTEGER NOT NULL DEFAULT 1,
    bands_json TEXT NOT NULL            -- Array of {freq_hz, gain_db, q, filter_type, enabled}
);

CREATE TABLE device_preset_bindings (
    device_id TEXT PRIMARY KEY,         -- OS audio endpoint ID / BT MAC / USB VID:PID
    device_name TEXT NOT NULL,
    preset_id INTEGER NOT NULL REFERENCES eq_presets(id) ON DELETE CASCADE
);

CREATE TABLE playlists (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    m3u_path TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);

CREATE TABLE playlist_items (
    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
    PRIMARY KEY (playlist_id, position)
);
```

---

## 6. FFI Interface Contract (`Rust Core ↔ Flutter UI`)

Communication uses `flutter_rust_bridge` v2 with typed asynchronous commands and lock-free telemetry streams:

### 6.1 Commands (UI → Engine)
- `init_engine(db_path: String, cache_dir: String) -> Result<EngineInfo>`
- `scan_folders(roots: Vec<String>) -> Stream<ScanProgress>`
- `play_queue(track_ids: Vec<i64>, start_index: usize)`
- `transport_action(action: Play | Pause | Toggle | Next | Prev | NextCategory | PrevCategory)`
- `seek_ms(position_ms: u64)`
- `set_play_modes(repeat: RepeatMode, shuffle: ShuffleMode)`
- `update_dsp_config(config: DspConfig)` *(atomically swaps parameters in `< 10 µs`)*
- `select_audio_output(backend: AudioBackend, device_id: String, exclusive: bool, target_rate: Option<u32>)`
- `get_track_lyrics(track_id: i64) -> Result<LyricsDocument>`
- `set_track_lyrics_offset(track_id: i64, offset_ms: i32, write_to_lrc: bool) -> Result<()>`
- `save_local_lyrics(track_id: i64, content: String, as_lrc: bool) -> Result<LyricsDocument>`

### 6.2 Telemetry Stream (Engine → UI, 60Hz when active)
- `PlaybackTelemetry { track_id, state, position_ms, duration_ms, peak_l_db, peak_r_db, limiter_clipped, active_sample_rate, active_bit_depth, output_backend_label, active_lyric_index }`

---

## 7. Non-Functional Requirements

| Category | Metric | Target |
| :--- | :--- | :--- |
| **Audio Latency & Stability** | Buffer underruns (xruns) | `0` underruns over continuous 4-hour 24-bit/192kHz FLAC playback |
| **Seek Latency** | Waveseek drag to audible audio update | `<= 35 ms` on local SSD/UFS storage |
| **Gapless Accuracy** | Sample gap / overlap at track boundary | `0` dropped or padded samples |
| **UI Frame Pacing** | Swipe transitions, Waveseek, rotary knobs | `>= 60 fps` (120 fps on 120Hz panels); 99th-percentile frame time `< 16.6 ms` |
| **Library Indexing** | Initial metadata + cover hash scan | `>= 2,000 FLAC/MP3 tracks/sec` using multi-core Rust worker pool |
| **Waveform Generation** | Background Waveseek peak extraction | `<= 20 ms` per 4-minute FLAC track; cached permanently in SQLite |
| **Memory Footprint** | Steady-state RAM during playback | `< 140 MB` on Android; `< 180 MB` on Windows Desktop |
| **CPU Usage** | Steady-state CPU (44.1/96kHz FLAC + 10-band EQ) | `< 3%` single-core desktop; `< 6%` mobile efficiency cores |
| **Offline Purity** | Network socket calls | `0` outbound connections; zero `INTERNET` permission on Android |

---

## 8. Verification & Test Matrix

| Test Type | Scope & Method | Pass Criterion |
| :--- | :--- | :--- |
| **DSP Precision Unit Tests** | Compare Rust `f64` biquad frequency/phase response across `20 Hz–20 kHz` against double-precision SciPy reference curves (`44.1 / 96 / 192 / 384 kHz`). | Max magnitude error `< 0.001 dB`; zero denormal CPU spikes on silence input. |
| **Bit-Perfect Loopback Test** | Play known PRBS / 24-bit FLAC test tone with DSP bypassed through Windows WASAPI Exclusive into virtual loopback / hardware analyzer. | Bit-for-bit identical PCM samples (SHA-256 match); verified dynamic sample-rate switching. |
| **Gapless & CUE Continuity Test** | Split continuous `1 kHz` sine wave across two FLAC tracks and one `.cue` image; capture rendered output PCM. | FFT reveals zero phase discontinuity or spectral click spike at transition boundary. |
| **Offline Lyrics Parser Suite** | Fixture battery covering `SYLT`, `USLT`, Vorbis `LYRICS`, MP4 `©lyr`, `.elrc` word tags, multi-timestamp lines, `[offset:]`, UTF-8/Shift-JIS/GBK files. | 100% fixture accuracy; tap-to-seek lands within `±5 ms` of line timestamp. |
| **Flutter UI & Gesture Tests** | Widget & integration tests for Rotary Knobs (`0–100%` sweep), Waveseek drag scrub, Album Art swipe L/R/U/D, and Lyrics active-line scroll sync. | All assertions pass with zero overflow warnings and zero dropped frames in Impeller profile trace. |
| **Offline Network Audit** | Inspect compiled Android APK (`aapt dump permissions`) and Windows binary import table / packet monitor during full library playback & lyrics browse. | Zero `INTERNET` permission on Android; zero outbound TCP/UDP packets on Windows. |
