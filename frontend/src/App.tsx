import { useCallback, useEffect, useRef, useState } from "react";
import { LayoutGrid, Play, Settings } from "lucide-react";
import { api, isAndroidNative } from "./api";
import { FullscreenArtOverlay } from "./components/FullscreenArtOverlay";
import { LibraryView } from "./components/LibraryView";
import { LyricsOverlay } from "./components/LyricsOverlay";
import { MainPlayer } from "./components/MainPlayer";
import { MiniPlayerCard } from "./components/MiniPlayerCard";
import { QueueDrawer } from "./components/QueueDrawer";
import { SettingsView } from "./components/SettingsView";
import TiltedDock from "@/components/ui/tilted-dock";
import { useMediaSession } from "./hooks/useMediaSession";
import type {
  AudioDeviceInfo,
  DspConfig,
  LookAndFeelSettings,
  LyricsDocument,
  OutputConfig,
  PlaybackTelemetry,
  RepeatMode,
  ShuffleMode,
  TrackInfo,
} from "./types";

type NavTab = "player" | "library" | "settings";

const DEFAULT_DSP: DspConfig = {
  eq_enabled: true,
  tone_enabled: true,
  limiter_enabled: true,
  mode: "graphic",
  graphic_band_count: 10,
  preamp_db: 0,
  bass_knob: 0,
  treble_knob: 0,
  bass_freq_hz: 85,
  treble_freq_hz: 10000,
  stereo_expand: 0,
  balance: 0,
  mono: false,
  channel_swap: false,
  reverb_enabled: false,
  reverb_mix: 18,
  reverb_room: 45,
  reverb_damp: 50,
  tempo: 1,
  replay_gain_mode: "auto",
  rg_preamp_db: 0,
  rg_prevent_clip: true,
  dither_mode: "tpdf",
  bit_perfect_bypass: false,
  bands: [],
  active_preset_name: "Flat",
};

const DEFAULT_TEL: PlaybackTelemetry = {
  track_id: null,
  state: "stopped",
  position_ms: 0,
  duration_ms: 0,
  peak_l_db: -96,
  peak_r_db: -96,
  limiter_active: false,
  source_sample_rate: 0,
  source_bit_depth: 0,
  source_codec: "",
  active_sample_rate: 0,
  active_bit_depth: 64,
  resampler_active: false,
  output_backend_label: "Windows Audio",
  repeat_mode: "repeat_list",
  shuffle_mode: "off",
  volume: 0.85,
  queue_index: -1,
  queue_length: 0,
  active_lyric_index: -1,
  spectrum_bands: [],
};

const DEFAULT_LOOK: LookAndFeelSettings = {
  accentMode: "dynamic",
  customAccentColor: "#ff9e2c",
  surfaceTheme: "obsidian",
  uiFont: "jakarta",
  coverShape: "rounded",
  coverGlow: false,
  glassOpacity: 0.09,
  blurIntensity: 48,
  scrimOpacity: 0.72,
  waveseekStyle: "centered",
  showRemainingTime: false,
  desktopSplitView: false,
  lyricsFontSize: 30,
  lyricsAlign: "left",
  lyricsDimOpacity: 0.78,
  lyricsBlurFocus: true,
};

const ACCENT_HEX_MAP: Record<string, string> = {
  amber: "#ff9e2c",
  cyan: "#38bdf8",
  emerald: "#34d399",
  crimson: "#fb7185",
  violet: "#c084fc",
  gold: "#facc15",
  frost: "#f8fafc",
};

const SURFACE_BG_MAP: Record<LookAndFeelSettings["surfaceTheme"], string> = {
  obsidian: "#0c0d11",
  oled: "#000000",
  midnight: "#070b16",
  charcoal: "#120e0c",
  emerald_slate: "#08110e",
};

const UI_FONT_MAP: Record<LookAndFeelSettings["uiFont"], string> = {
  jakarta: '"Plus Jakarta Sans Variable", "Segoe UI Variable", system-ui, -apple-system, sans-serif',
  system: '"Segoe UI Variable", system-ui, -apple-system, sans-serif',
  mono: '"JetBrains Mono Variable", ui-monospace, SFMono-Regular, Menlo, monospace',
};

const REPEAT_ORDER: RepeatMode[] = ["off", "repeat_list", "repeat_song", "advance_list"];
const SHUFFLE_ORDER: ShuffleMode[] = ["off", "all", "songs", "categories", "songs_and_categories"];

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>("player");
  const [showLyrics, setShowLyrics] = useState(false);
  const [showFullscreenArt, setShowFullscreenArt] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const [queueToast, setQueueToast] = useState<string | null>(null);
  const queueToastTimerRef = useRef<number | null>(null);
  const [telemetry, setTelemetry] = useState<PlaybackTelemetry>(DEFAULT_TEL);
  const [track, setTrack] = useState<TrackInfo | null>(null);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [lyrics, setLyrics] = useState<LyricsDocument | null>(null);
  const [dspConfig, setDspConfig] = useState<DspConfig>(DEFAULT_DSP);
  const [devices, setDevices] = useState<AudioDeviceInfo[]>([]);
  const [outputConfig, setOutputConfig] = useState<OutputConfig>({
    device_id: null,
    exclusive_mode: false,
    target_sample_rate: null,
    buffer_ms: 60,
    crossfade_ms: 0,
    gapless: true,
    volume: 0.85,
  });
  const [lookAndFeel, setLookAndFeel] = useState<LookAndFeelSettings>(() => {
    try {
      const saved = localStorage.getItem("aetheramp_look_v3");
      if (saved) return { ...DEFAULT_LOOK, ...JSON.parse(saved) };
      const prev = localStorage.getItem("aetheramp_look_v2");
      return prev ? { ...DEFAULT_LOOK, ...JSON.parse(prev), waveseekStyle: "centered" } : DEFAULT_LOOK;
    } catch {
      return DEFAULT_LOOK;
    }
  });
  const [libFilterArtist, setLibFilterArtist] = useState<string | null>(null);
  const [libFilterAlbum, setLibFilterAlbum] = useState<string | null>(null);
  const [libraryRefreshKey, setLibraryRefreshKey] = useState(0);
  const [isWide, setIsWide] = useState(() => window.innerWidth >= 960);

  const loadedTrackIdRef = useRef<number | null>(null);
  const seekGuardRef = useRef<{ targetMs: number; until: number } | null>(null);
  const volGuardRef = useRef<{ targetVol: number; until: number } | null>(null);
  const volSeqRef = useRef(0);
  const seekSeqRef = useRef(0);
  const volThrottleRef = useRef<{ timer: number | null; pendingVol: number | null }>({ timer: null, pendingVol: null });

  const handleSeek = useCallback((ms: number) => {
    const clamped = Math.max(0, Math.round(ms));
    const seq = ++seekSeqRef.current;
    seekGuardRef.current = { targetMs: clamped, until: performance.now() + 450 };
    setTelemetry((prev) => ({ ...prev, position_ms: clamped }));
    api.seekMs(clamped).then((tel) => {
      if (seq !== seekSeqRef.current) return;
      setTelemetry({
        ...tel,
        volume:
          volGuardRef.current && performance.now() < volGuardRef.current.until
            ? volGuardRef.current.targetVol
            : tel.volume,
      });
    });
  }, []);

  const handleVolume = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, Math.round(vol * 100) / 100));
    const seq = ++volSeqRef.current;
    volGuardRef.current = { targetVol: clamped, until: performance.now() + 600 };
    setTelemetry((prev) => ({ ...prev, volume: clamped }));

    const sendNow = (v: number, s: number) => {
      api.setVolume(v).then((tel) => {
        if (s !== volSeqRef.current) return;
        setTelemetry({
          ...tel,
          position_ms:
            seekGuardRef.current && performance.now() < seekGuardRef.current.until
              ? seekGuardRef.current.targetMs
              : tel.position_ms,
        });
      });
    };

    volThrottleRef.current.pendingVol = clamped;
    if (volThrottleRef.current.timer === null) {
      sendNow(clamped, seq);
      volThrottleRef.current.timer = window.setTimeout(() => {
        volThrottleRef.current.timer = null;
        const latest = volThrottleRef.current.pendingVol;
        if (latest !== null && latest !== clamped) {
          sendNow(latest, volSeqRef.current);
        }
      }, 45);
    }
  }, []);

  useEffect(() => {
    const onResize = () => setIsWide(window.innerWidth >= 960);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Initial engine hydration
  useEffect(() => {
    api.getDspConfig().then((r) => setDspConfig(r.config));
    api.getAudioDevices().then((r) => {
      setDevices(r.devices);
      setOutputConfig(r.output_config);
    });
    api.getTelemetry().then(setTelemetry);
  }, []);

  // Real-time 30Hz WebSocket telemetry (Desktop) or Native Kotlin Event Push (Android APK)
  useEffect(() => {
    const applyTel = (tel: PlaybackTelemetry) => {
      const guard = seekGuardRef.current;
      if (guard && performance.now() < guard.until) {
        tel.position_ms = guard.targetMs;
      }
      const vGuard = volGuardRef.current;
      if (vGuard && performance.now() < vGuard.until) {
        tel.volume = vGuard.targetVol;
      }
      setTelemetry(tel);
    };

    if (isAndroidNative()) {
      window.__aetherOnTelemetry = applyTel;
      window.__aetherOnLibraryChanged = () => {
        setLibraryRefreshKey((k) => k + 1);
      };
      return () => {
        delete window.__aetherOnTelemetry;
        delete window.__aetherOnLibraryChanged;
      };
    }

    let ws: WebSocket | null = null;
    let closed = false;
    let timer: number | null = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      ws = new WebSocket(`${proto}//${window.location.host}/ws/telemetry`);
      ws.onmessage = (ev) => {
        try {
          applyTel(JSON.parse(ev.data) as PlaybackTelemetry);
        } catch {
          // ignore malformed frame
        }
      };
      ws.onclose = () => {
        if (!closed) {
          timer = window.setTimeout(connect, 1000);
        }
      };
    };
    connect();
    return () => {
      closed = true;
      if (timer) clearTimeout(timer);
      ws?.close();
    };
  }, []);

  // Android Back-Button Handler for overlays/tabs
  useEffect(() => {
    if (!isAndroidNative()) return;
    window.__aetherHandleBack = () => {
      if (showQueue) {
        setShowQueue(false);
        return true;
      }
      if (showLyrics) {
        setShowLyrics(false);
        return true;
      }
      if (showFullscreenArt) {
        setShowFullscreenArt(false);
        return true;
      }
      if (activeTab !== "player") {
        setActiveTab("player");
        return true;
      }
      return false;
    };
    return () => {
      delete window.__aetherHandleBack;
    };
  }, [showQueue, showLyrics, showFullscreenArt, activeTab]);

  // Load full track metadata, 200-bar waveform peaks, and strictly offline lyrics whenever track_id changes
  useEffect(() => {
    const tid = telemetry.track_id;
    if (!tid || tid === loadedTrackIdRef.current) return;
    loadedTrackIdRef.current = tid;
    Promise.all([api.getTrack(tid), api.getWaveform(tid), api.getLyrics(tid)])
      .then(([t, wf, lyr]) => {
        setTrack(t);
        setPeaks(wf.peaks);
        setLyrics(lyr);
      })
      .catch(() => {});
  }, [telemetry.track_id]);

  // Dynamic Theme, Surface Background, Font, Glass & Contrast-Safe Accent Color Injection
  useEffect(() => {
    const ensureReadableDarkAccent = (hex: string): string => {
      const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
      if (!m) return "#ff9e2c";
      const n = parseInt(m[1], 16);
      let r = (n >> 16) & 255;
      let g = (n >> 8) & 255;
      let b = n & 255;
      const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      if (lum < 0.54) {
        const boost = (0.54 - lum) * 0.95;
        r = Math.min(255, Math.round(r + (255 - r) * boost));
        g = Math.min(255, Math.round(g + (255 - g) * boost));
        b = Math.min(255, Math.round(b + (255 - b) * boost));
      }
      return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
    };

    let accent = "#ff9e2c";
    if (lookAndFeel.accentMode === "dynamic" && track?.dominant_color) {
      accent = ensureReadableDarkAccent(track.dominant_color);
    } else if (lookAndFeel.accentMode === "custom") {
      accent = ensureReadableDarkAccent(lookAndFeel.customAccentColor || "#ff9e2c");
    } else if (ACCENT_HEX_MAP[lookAndFeel.accentMode]) {
      accent = ACCENT_HEX_MAP[lookAndFeel.accentMode];
    }

    const rootStyle = document.documentElement.style;
    rootStyle.setProperty("--accent", accent);
    rootStyle.setProperty("--bg-canvas", SURFACE_BG_MAP[lookAndFeel.surfaceTheme] || "#0c0d11");
    rootStyle.setProperty("--ui-font", UI_FONT_MAP[lookAndFeel.uiFont] || UI_FONT_MAP.jakarta);
    rootStyle.setProperty("--glass-alpha", String(lookAndFeel.glassOpacity));
  }, [
    lookAndFeel.accentMode,
    lookAndFeel.customAccentColor,
    lookAndFeel.surfaceTheme,
    lookAndFeel.uiFont,
    lookAndFeel.glassOpacity,
    track,
  ]);

  // Global Keyboard Shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") {
        e.preventDefault();
        api.transport("toggle").then(setTelemetry);
      } else if (e.key === "l" || e.key === "L") {
        setShowLyrics((v) => !v);
      } else if (e.key === "q" || e.key === "Q") {
        setShowQueue((v) => !v);
      } else if (e.key === "Escape" && showQueue) {
        setShowQueue(false);
      } else if (e.key === "Escape" && showLyrics) {
        setShowLyrics(false);
      } else if (e.key === "Escape" && showFullscreenArt) {
        setShowFullscreenArt(false);
      } else if (e.key === "ArrowRight") {
        handleSeek(Math.min(telemetry.duration_ms || track?.duration_ms || 0, telemetry.position_ms + 5000));
      } else if (e.key === "ArrowLeft") {
        handleSeek(Math.max(0, telemetry.position_ms - 5000));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showQueue, showLyrics, showFullscreenArt, telemetry.duration_ms, telemetry.position_ms, track?.duration_ms, handleSeek]);

  const notifyQueueAction = (msg: string) => {
    setQueueToast(msg);
    if (queueToastTimerRef.current) clearTimeout(queueToastTimerRef.current);
    queueToastTimerRef.current = window.setTimeout(() => setQueueToast(null), 2000);
  };

  const handlePlayNext = async (t: TrackInfo) => {
    const qs = await api.playNext(t.id);
    if (qs.telemetry) setTelemetry(qs.telemetry);
    notifyQueueAction(`Playing Next • ${t.title}`);
  };

  const handleAddToQueue = async (t: TrackInfo) => {
    const qs = await api.addToQueue(t.id);
    if (qs.telemetry) setTelemetry(qs.telemetry);
    notifyQueueAction(`Added to Queue • ${t.title}`);
  };

  const handleRemoveFromLibrary = async (t: TrackInfo) => {
    try {
      await api.removeTrackFromLibrary(t.id);
      const tel = await api.getTelemetry();
      setTelemetry(tel);
      if (tel.track_id) {
        api.getTrack(tel.track_id).then(setTrack).catch(() => {});
      } else {
        setTrack(null);
      }
      setLibraryRefreshKey((k) => k + 1);
      notifyQueueAction(`Removed from app library • ${t.title}`);
    } catch {
      notifyQueueAction("Could not remove track from library");
      setLibraryRefreshKey((k) => k + 1);
    }
  };

  const updateLookAndFeel = (patch: Partial<LookAndFeelSettings>) => {
    setLookAndFeel((prev) => {
      const next = { ...prev, ...patch };
      localStorage.setItem("aetheramp_look_v3", JSON.stringify(next));
      return next;
    });
  };

  const handleUpdateDsp = async (cfg: DspConfig) => {
    setDspConfig(cfg);
    const res = await api.updateDspConfig(cfg);
    setDspConfig(res.config);
  };

  const handleUpdateOutput = async (cfg: OutputConfig) => {
    const updated = await api.setAudioOutput(cfg);
    setOutputConfig(updated);
    const dsp = await api.getDspConfig();
    setDspConfig(dsp.config);
  };

  const handleCycleRepeat = () => {
    const idx = REPEAT_ORDER.indexOf(telemetry.repeat_mode);
    const next = REPEAT_ORDER[(idx + 1) % REPEAT_ORDER.length];
    api.setModes({ repeat_mode: next }).then(setTelemetry);
  };

  const handleCycleShuffle = () => {
    const idx = SHUFFLE_ORDER.indexOf(telemetry.shuffle_mode);
    const next = SHUFFLE_ORDER[(idx + 1) % SHUFFLE_ORDER.length];
    api.setModes({ shuffle_mode: next }).then(setTelemetry);
  };

  useMediaSession({
    track,
    telemetry,
    onTransport: (action) => api.transport(action).then(setTelemetry),
    onSeek: handleSeek,
  });

  const handlePickFolder = async () => {
    const res = await api.pickLocalFolder();
    if (!res.cancelled) {
      setLibraryRefreshKey((k) => k + 1);
      const tracks = await api.listTracks();
      if (tracks.length > 0 && telemetry.state === "stopped") {
        api.playQueue(tracks.map((t) => t.id), 0).then(setTelemetry);
      }
    }
  };

  const splitActive = isWide && lookAndFeel.desktopSplitView;
  const secondaryTab = activeTab === "player" ? "library" : activeTab;

  const bgArtUrl = track?.artwork_hash ? `/api/artwork/${track.artwork_hash}` : null;

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={async (e) => {
        e.preventDefault();
        const files = Array.from(e.dataTransfer.files || []);
        if (!files.length) return;
        await api.importFiles(files);
        setLibraryRefreshKey((k) => k + 1);
        const recent = await api.listTracks({ sort_by: "recent" });
        if (recent.length > 0) {
          api.playQueue(recent.map((t) => t.id), 0).then(setTelemetry);
        }
      }}
      className="relative flex flex-col h-dvh w-full overflow-hidden bg-[var(--bg-canvas)] text-[#F5F7FA] transition-colors duration-300"
    >
      {/* Poweramp Ambient Blurred Album Artwork Backdrop */}
      <div className="pointer-events-none absolute inset-0 overflow-hidden z-0">
        {bgArtUrl ? (
          <img
            src={bgArtUrl}
            alt=""
            decoding="async"
            style={{
              filter: `blur(${
                isWide ? lookAndFeel.blurIntensity : Math.min(26, Math.round(lookAndFeel.blurIntensity * 0.55))
              }px) saturate(1.3) brightness(0.7)`,
            }}
            className="w-full h-full object-cover scale-[1.14] opacity-65 transform-gpu will-change-[opacity] transition-opacity duration-300 ease-out"
          />
        ) : (
          <div
            style={{
              background: `radial-gradient(circle at 30% 25%, ${track?.dominant_color || "#ff9e2c"}24, transparent 55%), radial-gradient(circle at 75% 75%, #38bdf818, transparent 55%)`,
            }}
            className="w-full h-full"
          />
        )}
        <div
          style={{
            background: `linear-gradient(180deg, rgba(8,9,13,${lookAndFeel.scrimOpacity * 0.7}) 0%, rgba(8,9,13,${Math.min(
              0.97,
              lookAndFeel.scrimOpacity + 0.2,
            )}) 100%)`,
          }}
          className="absolute inset-0"
        />
      </div>

      {/* Main Content Area */}
      <div className="relative z-10 flex-1 min-h-0 flex overflow-hidden">
        {splitActive ? (
          <>
            <div className="w-[440px] xl:w-[480px] shrink-0 border-r border-white/10 h-full">
              <MainPlayer
                track={track}
                telemetry={telemetry}
                dspConfig={dspConfig}
                peaks={peaks}
                lookAndFeel={lookAndFeel}
                onToggleRemaining={() => updateLookAndFeel({ showRemainingTime: !lookAndFeel.showRemainingTime })}
                onTransport={(a) => api.transport(a).then(setTelemetry)}
                onSeek={handleSeek}
                onVolume={handleVolume}
                onRate={async (r) => {
                  if (!track) return;
                  await api.setRating(track.id, r);
                  setTrack({ ...track, rating: r });
                }}
                onCycleRepeat={handleCycleRepeat}
                onCycleShuffle={handleCycleShuffle}
                onOpenLyrics={() => setShowLyrics(true)}
                onOpenQueue={() => setShowQueue(true)}
                onOpenFullscreenArt={() => setShowFullscreenArt(true)}
                onOpenLibrary={() => setActiveTab("library")}
                onJumpToArtist={(ar) => {
                  setLibFilterAlbum(null);
                  setLibFilterArtist(ar);
                  setActiveTab("library");
                }}
                onJumpToAlbum={(al) => {
                  setLibFilterArtist(null);
                  setLibFilterAlbum(al);
                  setActiveTab("library");
                }}
                onPickFolder={handlePickFolder}
              />
            </div>
            <div className="flex-1 min-w-0 h-full">
              {secondaryTab === "settings" ? (
                <SettingsView
                  devices={devices}
                  outputConfig={outputConfig}
                  dspConfig={dspConfig}
                  lookAndFeel={lookAndFeel}
                  onUpdateOutput={handleUpdateOutput}
                  onUpdateDsp={handleUpdateDsp}
                  onUpdateLookAndFeel={updateLookAndFeel}
                  onResetLookAndFeel={() => {
                    setLookAndFeel(DEFAULT_LOOK);
                    localStorage.setItem("aetheramp_look_v3", JSON.stringify(DEFAULT_LOOK));
                  }}
                  onLibraryChanged={() => setLibraryRefreshKey((k) => k + 1)}
                />
              ) : (
                <LibraryView
                  key={libraryRefreshKey}
                  activeTrackId={track?.id || null}
                  initialArtist={libFilterArtist}
                  initialAlbum={libFilterAlbum}
                  onClearFilter={() => {
                    setLibFilterArtist(null);
                    setLibFilterAlbum(null);
                  }}
                  onPlayQueue={(ids, idx) => api.playQueue(ids, idx).then(setTelemetry)}
                  onPlayNext={handlePlayNext}
                  onAddToQueue={handleAddToQueue}
                  onPlayWithLyrics={(ids, idx) => {
                    api.playQueue(ids, idx).then(setTelemetry);
                    setShowLyrics(true);
                  }}
                  onFilterArtist={(ar) => {
                    setLibFilterAlbum(null);
                    setLibFilterArtist(ar);
                  }}
                  onToggleFavorite={async (t) => {
                    const next = (t.rating ?? 0) >= 5 ? 0 : 5;
                    await api.setRating(t.id, next);
                    if (track?.id === t.id) setTrack({ ...track, rating: next });
                    notifyQueueAction(next ? `Favorited • ${t.title}` : `Removed Favorite • ${t.title}`);
                  }}
                  onRemoveTrack={handleRemoveFromLibrary}
                  onLibraryChanged={() => setLibraryRefreshKey((k) => k + 1)}
                />
              )}
            </div>
          </>
        ) : (
          <div className="w-full h-full">
            {activeTab === "player" && (
              <MainPlayer
                track={track}
                telemetry={telemetry}
                dspConfig={dspConfig}
                peaks={peaks}
                lookAndFeel={lookAndFeel}
                onToggleRemaining={() => updateLookAndFeel({ showRemainingTime: !lookAndFeel.showRemainingTime })}
                onTransport={(a) => api.transport(a).then(setTelemetry)}
                onSeek={handleSeek}
                onVolume={handleVolume}
                onRate={async (r) => {
                  if (!track) return;
                  await api.setRating(track.id, r);
                  setTrack({ ...track, rating: r });
                }}
                onCycleRepeat={handleCycleRepeat}
                onCycleShuffle={handleCycleShuffle}
                onOpenLyrics={() => setShowLyrics(true)}
                onOpenQueue={() => setShowQueue(true)}
                onOpenFullscreenArt={() => setShowFullscreenArt(true)}
                onOpenLibrary={() => setActiveTab("library")}
                onJumpToArtist={(ar) => {
                  setLibFilterAlbum(null);
                  setLibFilterArtist(ar);
                  setActiveTab("library");
                }}
                onJumpToAlbum={(al) => {
                  setLibFilterArtist(null);
                  setLibFilterAlbum(al);
                  setActiveTab("library");
                }}
                onPickFolder={handlePickFolder}
              />
            )}
            {activeTab === "library" && (
              <LibraryView
                key={`${libraryRefreshKey}-library`}
                activeTrackId={track?.id || null}
                initialArtist={libFilterArtist}
                initialAlbum={libFilterAlbum}
                onClearFilter={() => {
                  setLibFilterArtist(null);
                  setLibFilterAlbum(null);
                }}
                onPlayQueue={(ids, idx) => {
                  api.playQueue(ids, idx).then(setTelemetry);
                  setActiveTab("player");
                }}
                onPlayNext={handlePlayNext}
                onAddToQueue={handleAddToQueue}
                onPlayWithLyrics={(ids, idx) => {
                  api.playQueue(ids, idx).then(setTelemetry);
                  setShowLyrics(true);
                }}
                onFilterArtist={(ar) => {
                  setLibFilterAlbum(null);
                  setLibFilterArtist(ar);
                }}
                onToggleFavorite={async (t) => {
                  const next = (t.rating ?? 0) >= 5 ? 0 : 5;
                  await api.setRating(t.id, next);
                  if (track?.id === t.id) setTrack({ ...track, rating: next });
                  notifyQueueAction(next ? `Favorited • ${t.title}` : `Removed Favorite • ${t.title}`);
                }}
                onRemoveTrack={handleRemoveFromLibrary}
                onLibraryChanged={() => setLibraryRefreshKey((k) => k + 1)}
              />
            )}
            {activeTab === "settings" && (
              <SettingsView
                devices={devices}
                outputConfig={outputConfig}
                dspConfig={dspConfig}
                lookAndFeel={lookAndFeel}
                onUpdateOutput={handleUpdateOutput}
                onUpdateDsp={handleUpdateDsp}
                onUpdateLookAndFeel={updateLookAndFeel}
                onResetLookAndFeel={() => {
                  setLookAndFeel(DEFAULT_LOOK);
                  localStorage.setItem("aetheramp_look_v3", JSON.stringify(DEFAULT_LOOK));
                }}
                onLibraryChanged={() => setLibraryRefreshKey((k) => k + 1)}
              />
            )}
          </div>
        )}
      </div>

      {/* Floating Compact Player Card (shown on non-player single-pane tabs) */}
      {!splitActive && activeTab !== "player" && track && (
        <MiniPlayerCard
          track={track}
          telemetry={telemetry}
          onExpandToPlayer={() => setActiveTab("player")}
          onOpenQueue={() => setShowQueue(true)}
          onTransport={(a) => api.transport(a).then(setTelemetry)}
          onSeek={handleSeek}
          onVolume={handleVolume}
          onRate={async (r) => {
            await api.setRating(track.id, r);
            setTrack({ ...track, rating: r });
          }}
          onCycleRepeat={handleCycleRepeat}
          onCycleShuffle={handleCycleShuffle}
        />
      )}

      {/* Floating 3D TiltedDock Bottom Navigation Bar (overlaps cleanly with zero solid bottom bar) */}
      <nav
        aria-label="Primary Navigation"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-20 pointer-events-none"
      >
        <TiltedDock
          className="pointer-events-auto"
          activeId={activeTab}
          onSelect={(id) => {
            setLibFilterArtist(null);
            setLibFilterAlbum(null);
            setActiveTab(id as NavTab);
          }}
          items={[
            { id: "library", label: "Library", icon: <LayoutGrid size={24} /> },
            ...(!splitActive ? [{ id: "player", label: "Player", icon: <Play size={24} /> }] : []),
            { id: "settings", label: "Settings", icon: <Settings size={24} /> },
          ]}
        />
      </nav>

      {/* Tap-to-Expand Fullscreen Cover Art Mode */}
      <FullscreenArtOverlay
        open={showFullscreenArt && !showLyrics}
        track={track}
        onClose={() => setShowFullscreenArt(false)}
        onOpenLyrics={() => {
          setShowFullscreenArt(false);
          setShowLyrics(true);
        }}
        onTransport={(a) => api.transport(a).then(setTelemetry)}
      />

      {/* Queue Feedback Toast */}
      {queueToast && (
        <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-[#151822]/95 border border-white/15 text-xs font-semibold text-white shadow-2xl backdrop-blur-xl pointer-events-none">
          {queueToast}
        </div>
      )}

      {/* Strictly Offline Poweramp Lyrics Overlay (smooth slide-up sheet) */}
      <LyricsOverlay
        open={showLyrics}
        track={track}
        lyrics={lyrics}
        telemetry={telemetry}
        peaks={peaks}
        lookAndFeel={lookAndFeel}
        onUpdateLookAndFeel={updateLookAndFeel}
        onClose={() => setShowLyrics(false)}
        onOpenQueue={() => setShowQueue(true)}
        onSeek={handleSeek}
        onVolume={handleVolume}
        onRate={async (r) => {
          if (!track) return;
          await api.setRating(track.id, r);
          setTrack({ ...track, rating: r });
        }}
        onCycleRepeat={handleCycleRepeat}
        onCycleShuffle={handleCycleShuffle}
        onTransport={(a) => api.transport(a).then(setTelemetry)}
        onLyricsUpdated={setLyrics}
      />

      {/* Interactive Reorderable Play Queue Drawer */}
      <QueueDrawer
        open={showQueue}
        currentTrackId={telemetry.track_id}
        queueLength={telemetry.queue_length}
        onClose={() => setShowQueue(false)}
        onTelemetry={setTelemetry}
      />
    </div>
  );
}
export default App;
