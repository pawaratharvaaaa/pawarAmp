import React, { useEffect, useRef, useState } from "react";
import {
  AlignLeft,
  ChevronDown,
  Cpu,
  Disc3,
  FastForward,
  FolderPlus,
  ListMusic,
  MoreVertical,
  Pause,
  Play,
  Repeat,
  Repeat1,
  Rewind,
  Shuffle,
  SkipBack,
  SkipForward,
  Star,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { formatTimeMs } from "../api";
import type { DspConfig, LookAndFeelSettings, PlaybackTelemetry, RepeatMode, ShuffleMode, TrackInfo } from "../types";
import { ModalDialog } from "./ModalDialog";
import { WaveseekBar } from "./WaveseekBar";

interface MainPlayerProps {
  track: TrackInfo | null;
  telemetry: PlaybackTelemetry;
  dspConfig: DspConfig;
  peaks: number[];
  lookAndFeel: LookAndFeelSettings;
  onToggleRemaining: () => void;
  onTransport: (
    action: "play" | "pause" | "toggle" | "next" | "prev" | "prev-force" | "next-category" | "prev-category",
  ) => void;
  onSeek: (posMs: number) => void;
  onVolume: (vol: number) => void;
  onRate: (rating: number) => void;
  onCycleRepeat: () => void;
  onCycleShuffle: () => void;
  onOpenLyrics: () => void;
  onOpenQueue: () => void;
  onOpenFullscreenArt: () => void;
  onOpenLibrary: () => void;
  onJumpToArtist: (artist: string) => void;
  onJumpToAlbum: (album: string) => void;
  onPickFolder: () => void;
}

const REPEAT_LABELS: Record<RepeatMode, string> = {
  off: "Repeat Off",
  repeat_list: "Repeat List",
  repeat_song: "Repeat Song",
  advance_list: "Advance List",
};

const SHUFFLE_LABELS: Record<ShuffleMode, string> = {
  off: "Shuffle Off",
  all: "Shuffle All",
  songs: "Shuffle Songs",
  categories: "Shuffle Categories",
  songs_and_categories: "Shuffle Songs & Categories",
};

export const MainPlayer: React.FC<MainPlayerProps> = ({
  track,
  telemetry,
  dspConfig,
  peaks,
  lookAndFeel,
  onToggleRemaining,
  onTransport,
  onSeek,
  onVolume,
  onRate,
  onCycleRepeat,
  onCycleShuffle,
  onOpenLyrics,
  onOpenQueue,
  onOpenFullscreenArt,
  onOpenLibrary,
  onJumpToArtist,
  onJumpToAlbum,
  onPickFolder,
}) => {
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [isSwiping, setIsSwiping] = useState(false);
  const [showSignalPath, setShowSignalPath] = useState(false);
  const [showTrackMenu, setShowTrackMenu] = useState(false);
  const [coverEnterPhase, setCoverEnterPhase] = useState(false);
  const prevTrackIdRef = useRef<number | null>(track?.id ?? null);
  const swipeDirRef = useRef<-1 | 0 | 1>(0);
  const pointerStartRef = useRef<{ x: number; y: number; t: number; pointerId: number; startedOnArt: boolean } | null>(null);

  useEffect(() => {
    const curId = track?.id ?? null;
    if (curId === prevTrackIdRef.current) return;
    prevTrackIdRef.current = curId;
    setCoverEnterPhase(true);
    const t = window.setTimeout(() => {
      swipeDirRef.current = 0;
      setCoverEnterPhase(false);
    }, 220);
    return () => clearTimeout(t);
  }, [track?.id]);
  const albumArtCardRef = useRef<HTMLDivElement>(null);
  const holdTimerRef = useRef<number | null>(null);
  const holdIntervalRef = useRef<number | null>(null);
  const heldRef = useRef(false);
  const lastNonZeroVolRef = useRef<number>(0.85);
  const volTrackRef = useRef<HTMLDivElement>(null);
  const volDraggingRef = useRef<number | null>(null);
  const lastWheelNavTsRef = useRef<number>(0);

  if (telemetry.volume > 0.01) {
    lastNonZeroVolRef.current = telemetry.volume;
  }

  const clientXToVolume = (clientX: number) => {
    const el = volTrackRef.current;
    if (!el) return telemetry.volume;
    const r = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    return Math.round(ratio * 100) / 100;
  };

  const handleVolumeWheel = (e: React.WheelEvent) => {
    e.stopPropagation();
    const step = e.shiftKey ? 0.01 : 0.04;
    const dir = e.deltaY < 0 ? 1 : -1;
    const next = Math.max(0, Math.min(1, Math.round((telemetry.volume + dir * step) * 100) / 100));
    onVolume(next);
  };

  const handleToggleMute = () => {
    if (telemetry.volume > 0.01) {
      lastNonZeroVolRef.current = telemetry.volume;
      onVolume(0);
    } else {
      onVolume(lastNonZeroVolRef.current > 0.02 ? lastNonZeroVolRef.current : 0.75);
    }
  };

  const handleCycleVolumeLevel = () => {
    const pct = Math.round(telemetry.volume * 100);
    const levels = [0, 25, 50, 75, 100];
    const nextPct = levels.find((l) => l > pct + 2) ?? 0;
    onVolume(nextPct / 100);
  };

  const isPointInsideArt = (clientX: number, clientY: number) => {
    const r = albumArtCardRef.current?.getBoundingClientRect();
    if (!r) return false;
    return clientX >= r.left && clientX <= r.right && clientY >= r.top && clientY <= r.bottom;
  };

  const handleArtPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    if ((e.target as HTMLElement)?.closest("button")) return;
    e.preventDefault();
    pointerStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      t: performance.now(),
      pointerId: e.pointerId,
      startedOnArt: isPointInsideArt(e.clientX, e.clientY),
    };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setIsSwiping(true);
  };

  const handleArtPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const rawDx = e.clientX - start.x;
    const rawDy = e.clientY - start.y;
    setDragOffset({
      x: Math.abs(rawDx) >= Math.abs(rawDy) * 0.65 ? rawDx : rawDx * 0.25,
      y: Math.max(-130, Math.min(90, rawDy * 0.72)),
    });
  };

  const handleArtPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dx = e.clientX - start.x;
    const dy = e.clientY - start.y;
    const dt = Math.max(1, performance.now() - start.t);
    const vx = Math.abs(dx) / dt;
    const vy = Math.abs(dy) / dt;

    pointerStartRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setIsSwiping(false);
    setDragOffset({ x: 0, y: 0 });

    // Tap strictly on album cover -> smooth transition into Fullscreen Cover Focus Mode
    if (Math.abs(dx) < 8 && Math.abs(dy) < 8 && dt < 350) {
      if (start.startedOnArt && isPointInsideArt(e.clientX, e.clientY)) {
        onOpenFullscreenArt();
      }
      return;
    }
    // Swipe Up on album banner -> smoothly slide open Lyrics from bottom
    if ((dy < -42 || (dy < -18 && vy > 0.35)) && Math.abs(dy) > Math.abs(dx) * 1.1) {
      onOpenLyrics();
      return;
    }
    // Swipe Down -> open Library / Queue
    if (dy > 62 && Math.abs(dy) > Math.abs(dx) * 1.25) {
      onOpenLibrary();
      return;
    }
    // Swipe Left / Right -> switch tracks cleanly with directional slide
    if ((Math.abs(dx) > 42 || (Math.abs(dx) > 18 && vx > 0.32)) && Math.abs(dx) >= Math.abs(dy) * 0.85) {
      swipeDirRef.current = dx < 0 ? 1 : -1;
      if (dx < 0) onTransport("next");
      else onTransport("prev-force");
    }
  };

  const handleArtWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    // Support horizontal trackpad swipe / Shift+wheel over cover art to switch songs
    const horizontalDelta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
    if (Math.abs(horizontalDelta) < 28) return;
    const now = performance.now();
    if (now - lastWheelNavTsRef.current < 480) return;
    lastWheelNavTsRef.current = now;
    if (horizontalDelta > 0) onTransport("next");
    else onTransport("prev-force");
  };

  const startSeekHold = (deltaMs: number) => {
    heldRef.current = false;
    holdTimerRef.current = window.setTimeout(() => {
      heldRef.current = true;
      onSeek(Math.max(0, Math.min(telemetry.duration_ms, telemetry.position_ms + deltaMs)));
      holdIntervalRef.current = window.setInterval(() => {
        onSeek(Math.max(0, Math.min(telemetry.duration_ms, telemetry.position_ms + deltaMs)));
      }, 220);
    }, 380);
  };

  const endSeekHold = (tapAction: "prev" | "next") => {
    if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
    holdTimerRef.current = null;
    holdIntervalRef.current = null;
    if (!heldRef.current) {
      onTransport(tapAction);
    }
    heldRef.current = false;
  };

  const sampleKhz = track ? (track.sample_rate / 1000).toFixed(track.sample_rate % 1000 === 0 ? 0 : 1) : "--";
  const pillText = track
    ? `${track.codec} · ${track.bit_depth}-bit / ${sampleKhz} kHz`
    : "64-BIT FLOAT DSP";

  const effectiveDurationMs = telemetry.duration_ms || track?.duration_ms || 0;
  const rightTime = lookAndFeel.showRemainingTime
    ? `-${formatTimeMs(Math.max(0, effectiveDurationMs - telemetry.position_ms))}`
    : formatTimeMs(effectiveDurationMs);

  return (
    <div className="relative flex flex-col justify-between h-full w-full px-5 sm:px-8 pt-3.5 pb-24 overflow-hidden">
      {/* Minimal Top Header Bar */}
      <div className="flex items-center justify-between gap-2 z-10">
        <button
          onClick={onOpenLibrary}
          aria-label="Open Library and Queue"
          className="p-2 rounded-full text-white/60 hover:text-white hover:bg-white/[0.08] transition-colors"
        >
          <ChevronDown className="w-5 h-5" />
        </button>

        {/* Minimal Audio Signal Path Pill */}
        <button
          onClick={() => setShowSignalPath(true)}
          className="flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-white/[0.05] hover:bg-white/[0.11] border border-white/[0.07] text-[11px] font-medium tracking-wide text-white/80 transition-all truncate max-w-[65%]"
          title="Inspect 64-bit Audio Signal Path"
        >
          <Cpu className="w-3 h-3 text-[var(--accent)] shrink-0" />
          <span className="truncate tabular-nums">{pillText}</span>
        </button>

        <div className="flex items-center gap-0.5 relative">
          <button
            onClick={onOpenQueue}
            aria-label="Open Play Queue"
            title={`Play Queue (Q)${telemetry.queue_length > 0 ? ` • ${telemetry.queue_length}` : ""}`}
            className="p-2 rounded-full text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors relative"
          >
            <ListMusic className="w-4 h-4" />
          </button>

          <button
            onClick={onOpenLyrics}
            aria-label="Open Synced Lyrics"
            title="Lyrics (L or Swipe Up)"
            className="p-2 rounded-full text-white/70 hover:text-white hover:bg-white/[0.08] transition-colors"
          >
            <AlignLeft className="w-4 h-4" />
          </button>

          <button
            onClick={() => setShowTrackMenu((v) => !v)}
            aria-label="Track Options"
            className="p-2 rounded-full text-[#C5CBD8] hover:text-white hover:bg-white/10 transition"
          >
            <MoreVertical className="w-4 h-4" />
          </button>

          {showTrackMenu && (
            <div
              onMouseLeave={() => setShowTrackMenu(false)}
              className="absolute right-0 top-10 w-52 rounded-xl bg-[#171A23]/95 backdrop-blur-xl border border-white/12 shadow-2xl py-1.5 z-40 text-xs"
            >
              <button
                onClick={() => {
                  setShowTrackMenu(false);
                  onOpenQueue();
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-white/10 text-white flex items-center justify-between"
              >
                <span>Play Queue</span>
                <span className="text-[#8B93A6]">Q</span>
              </button>
              <button
                onClick={() => {
                  setShowTrackMenu(false);
                  onOpenLyrics();
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-white/10 text-white flex items-center justify-between"
              >
                <span>Open Lyrics Overlay</span>
                <span className="text-[#8B93A6]">L</span>
              </button>
              <button
                onClick={() => {
                  setShowTrackMenu(false);
                  setShowSignalPath(true);
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-white/10 text-white"
              >
                Audio Signal Path Info
              </button>
              <button
                onClick={() => {
                  setShowTrackMenu(false);
                  onPickFolder();
                }}
                className="w-full text-left px-3.5 py-2 hover:bg-white/10 text-white"
              >
                Add Local Music Folder…
              </button>
              {track && (
                <div className="mt-1 pt-1.5 px-3.5 py-1.5 border-t border-white/10 text-[10px] text-[#8B93A6] break-all">
                  {track.file_path}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Center Hero Album Artwork with Poweramp Physical Swipe Gestures */}
      <div
        onPointerDown={track ? handleArtPointerDown : undefined}
        onPointerMove={track ? handleArtPointerMove : undefined}
        onPointerUp={track ? handleArtPointerEnd : undefined}
        onPointerCancel={track ? handleArtPointerEnd : undefined}
        onWheel={track ? handleArtWheel : undefined}
        className="flex-1 flex flex-col items-center justify-center min-h-0 py-3 w-full touch-none select-none relative overflow-hidden"
      >
        {track ? (
          <div
            style={{
              transform: `translate3d(${dragOffset.x || (coverEnterPhase ? swipeDirRef.current * 24 : 0)}px, ${dragOffset.y}px, 0) rotate(${dragOffset.x * 0.018}deg) scale(${
                coverEnterPhase ? 0.965 : dragOffset.y < -15 ? Math.max(0.93, 1 + dragOffset.y * 0.0005) : 1
              })`,
              opacity: coverEnterPhase ? 0.65 : dragOffset.y < -20 ? Math.max(0.55, 1 + dragOffset.y * 0.003) : 1,
              transition: isSwiping ? "none" : "transform 260ms cubic-bezier(0.22, 1, 0.36, 1), opacity 220ms ease",
            }}
            className="relative group w-[min(360px,78vw,40dvh)] max-w-full max-h-full aspect-square cursor-pointer active:cursor-grabbing touch-none will-change-transform"
          >
            <div
              ref={albumArtCardRef}
              style={
                lookAndFeel.coverGlow
                  ? {
                      boxShadow: "0 24px 64px -12px rgba(0,0,0,0.85), 0 0 54px -16px var(--accent)",
                    }
                  : undefined
              }
              className={`w-full h-full ${
                lookAndFeel.coverShape === "circle"
                  ? "rounded-full"
                  : lookAndFeel.coverShape === "sharp"
                    ? "rounded-md"
                    : "rounded-[20px]"
              } overflow-hidden bg-[#13161E] shadow-[0_28px_72px_-12px_rgba(0,0,0,0.85)] ring-1 ring-white/[0.09] flex items-center justify-center transition-[border-radius] duration-200`}
            >
              {track.artwork_hash ? (
                <img
                  src={`/api/artwork/${track.artwork_hash}`}
                  alt={`${track.album} cover`}
                  decoding="async"
                  draggable={false}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="flex flex-col items-center justify-center gap-3 text-white/30">
                  <Disc3 className="w-24 h-24 stroke-[1.1] text-[var(--accent)]/60 animate-[spin_18s_linear_infinite]" />
                  <span className="text-xs uppercase tracking-[0.22em] font-semibold">{track.codec}</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center text-center max-w-sm p-6 rounded-2xl bg-white/[0.04] border border-white/10 backdrop-blur-md">
            <Disc3 className="w-16 h-16 text-[var(--accent)] mb-3 opacity-85" />
            <h2 className="text-lg font-bold text-white mb-1">No Local Track Loaded</h2>
            <p className="text-xs text-[#A0A8B8] mb-4 leading-relaxed">
              Select a local folder containing FLAC, WAV, ALAC, DSD, MP3, or .lrc files, or drag & drop audio files anywhere onto this window.
            </p>
            <div className="flex items-center gap-2">
              <button
                onClick={onPickFolder}
                className="flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--accent)] text-[#0C0D11] font-bold text-xs hover:brightness-110 transition"
              >
                <FolderPlus className="w-4 h-4" />
                <span>Add Music Folder</span>
              </button>
              <button
                onClick={onOpenLibrary}
                className="px-4 py-2 rounded-full bg-white/10 text-white font-semibold text-xs hover:bg-white/15 transition"
              >
                Browse Library
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Metadata, Rating, Repeat/Shuffle & Volume */}
      <div className="w-full max-w-[460px] mx-auto z-10 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 overflow-hidden">
            <div className="overflow-hidden whitespace-nowrap">
              <h1
                className={`text-lg sm:text-xl font-bold tracking-tight text-white inline-block ${
                  track && track.title.length > 28 ? "animate-marquee" : ""
                }`}
              >
                {track ? track.title : "AetherAmp Audiophile Player"}
              </h1>
            </div>
            <div className="text-xs sm:text-sm text-[#B3BAC9] truncate mt-0.5">
              {track ? (
                <>
                  <button onClick={() => onJumpToArtist(track.artist)} className="hover:text-white transition font-medium">
                    {track.artist}
                  </button>
                  <span className="mx-1.5 text-white/35">—</span>
                  <button onClick={() => onJumpToAlbum(track.album)} className="hover:text-white transition">
                    {track.album}
                  </button>
                </>
              ) : (
                "64-bit IEEE-754 DSP • Offline FLAC & Lyrics Engine"
              )}
            </div>
          </div>

          {/* 5-Star Poweramp Rating */}
          {track && (
            <div className="flex items-center gap-0.5 pt-1 shrink-0" role="group" aria-label="Track Rating">
              {[1, 2, 3, 4, 5].map((star) => (
                <button
                  key={star}
                  onClick={() => onRate(track.rating === star ? 0 : star)}
                  aria-label={`Rate ${star} stars`}
                  className="p-0.5 transition hover:scale-110"
                >
                  <Star
                    className={`w-3.5 h-3.5 ${
                      star <= track.rating ? "fill-[var(--accent)] text-[var(--accent)]" : "text-white/25"
                    }`}
                  />
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Minimal Mode Row: Repeat | Shuffle | Volume */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-1">
            <button
              onClick={onCycleRepeat}
              title={REPEAT_LABELS[telemetry.repeat_mode]}
              aria-label={REPEAT_LABELS[telemetry.repeat_mode]}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                telemetry.repeat_mode !== "off"
                  ? "bg-white/[0.08] text-[var(--accent)]"
                  : "text-white/45 hover:text-white/85 hover:bg-white/[0.05]"
              }`}
            >
              {telemetry.repeat_mode === "repeat_song" ? (
                <Repeat1 className="w-3.5 h-3.5" />
              ) : (
                <Repeat className="w-3.5 h-3.5" />
              )}
              <span className="hidden sm:inline">{REPEAT_LABELS[telemetry.repeat_mode].replace("Repeat ", "")}</span>
            </button>

            <button
              onClick={onCycleShuffle}
              title={SHUFFLE_LABELS[telemetry.shuffle_mode]}
              aria-label={SHUFFLE_LABELS[telemetry.shuffle_mode]}
              className={`flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition-colors ${
                telemetry.shuffle_mode !== "off"
                  ? "bg-white/[0.08] text-[var(--accent)]"
                  : "text-white/45 hover:text-white/85 hover:bg-white/[0.05]"
              }`}
            >
              <Shuffle className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">{SHUFFLE_LABELS[telemetry.shuffle_mode].replace("Shuffle ", "")}</span>
            </button>
          </div>

          <div
            onWheel={handleVolumeWheel}
            title="Scroll wheel to adjust volume • Tap track for exact level • Tap icon to mute"
            className="flex items-center gap-1.5 w-40 sm:w-48 select-none group/vol"
          >
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={telemetry.volume <= 0.01 ? "Unmute" : "Mute"}
              title={telemetry.volume <= 0.01 ? "Restore Volume" : "Mute"}
              className="p-1 rounded-full text-white/60 hover:text-white transition-colors shrink-0"
            >
              {telemetry.volume <= 0.01 ? (
                <VolumeX className="w-3.5 h-3.5 text-red-400" />
              ) : (
                <Volume2 className="w-3.5 h-3.5 text-[var(--accent)]" />
              )}
            </button>

            <div
              ref={volTrackRef}
              role="slider"
              tabIndex={0}
              aria-label="Master Volume"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(telemetry.volume * 100)}
              onPointerDown={(e) => {
                if (e.button !== 0 && e.pointerType === "mouse") return;
                e.preventDefault();
                volDraggingRef.current = e.pointerId;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                onVolume(clientXToVolume(e.clientX));
              }}
              onPointerMove={(e) => {
                if (volDraggingRef.current !== e.pointerId) return;
                onVolume(clientXToVolume(e.clientX));
              }}
              onPointerUp={(e) => {
                if (volDraggingRef.current !== e.pointerId) return;
                volDraggingRef.current = null;
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // ignore
                }
                onVolume(clientXToVolume(e.clientX));
              }}
              onPointerCancel={(e) => {
                if (volDraggingRef.current === e.pointerId) volDraggingRef.current = null;
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp" || e.key === "ArrowRight") {
                  onVolume(Math.min(1, Math.round((telemetry.volume + 0.05) * 100) / 100));
                } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
                  onVolume(Math.max(0, Math.round((telemetry.volume - 0.05) * 100) / 100));
                }
              }}
              className="relative flex-1 h-7 flex items-center cursor-pointer touch-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded-full"
            >
              <div className="w-full h-1 rounded-full bg-white/[0.12] overflow-hidden">
                <div
                  style={{ width: `${Math.round(telemetry.volume * 100)}%` }}
                  className="h-full bg-[var(--accent)] rounded-full transition-[width] duration-75"
                />
              </div>
              <div
                style={{ left: `calc(${Math.round(telemetry.volume * 100)}% - 5px)` }}
                className="absolute w-2.5 h-2.5 rounded-full bg-white shadow-[0_0_8px_rgba(255,255,255,0.5)] pointer-events-none transition-transform group-hover/vol:scale-125"
              />
            </div>

            <button
              type="button"
              onClick={handleCycleVolumeLevel}
              title="Tap to cycle volume levels (0% / 25% / 50% / 75% / 100%)"
              aria-label="Cycle Volume Level"
              className="text-[11px] font-medium tabular-nums text-white/60 hover:text-white hover:bg-white/[0.08] px-1.5 py-0.5 rounded-md w-9 text-right transition-colors shrink-0"
            >
              {Math.round(telemetry.volume * 100)}%
            </button>
          </div>
        </div>

        {/* Poweramp Waveseek Bar + Timestamps */}
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-semibold tabular-nums text-[#C8CEDB] w-11 text-left">
            {formatTimeMs(telemetry.position_ms)}
          </span>
          <div className="flex-1">
            <WaveseekBar
              peaks={peaks}
              positionMs={telemetry.position_ms}
              durationMs={effectiveDurationMs}
              styleMode={lookAndFeel.waveseekStyle}
              accentColor="var(--accent)"
              onSeek={onSeek}
            />
          </div>
          <button
            onClick={onToggleRemaining}
            title="Toggle Remaining / Total Time"
            className="text-[11px] font-semibold tabular-nums text-[#9BA3B4] hover:text-white w-12 text-right transition"
          >
            {rightTime}
          </button>
        </div>

        {/* Signature Poweramp 5-Button Transport Cluster */}
        <div className="flex items-center justify-center gap-3 sm:gap-5 pt-1 pb-2">
          <button
            onClick={() => onTransport("prev-category")}
            aria-label="Previous Folder or Category"
            title="Previous Category / Folder"
            className="p-2.5 rounded-full text-[#9BA3B4] hover:text-white hover:bg-white/10 active:scale-90 transition"
          >
            <Rewind className="w-5 h-5" />
          </button>

          <button
            onPointerDown={() => startSeekHold(-5000)}
            onPointerUp={() => endSeekHold("prev")}
            onPointerLeave={() => {
              if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
              if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
            }}
            aria-label="Previous Track (Hold to Rewind)"
            title="Previous Track (Hold to Rewind)"
            className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition"
          >
            <SkipBack className="w-6 h-6 fill-current" />
          </button>

          <button
            onClick={() => onTransport("toggle")}
            aria-label={telemetry.state === "playing" ? "Pause" : "Play"}
            className="w-14 h-14 rounded-full bg-white text-[#0C0D11] flex items-center justify-center shadow-[0_8px_28px_rgba(255,255,255,0.22)] hover:scale-105 active:scale-95 transition"
          >
            {telemetry.state === "playing" ? (
              <Pause className="w-6 h-6 fill-current" />
            ) : (
              <Play className="w-6 h-6 fill-current ml-0.5" />
            )}
          </button>

          <button
            onPointerDown={() => startSeekHold(5000)}
            onPointerUp={() => endSeekHold("next")}
            onPointerLeave={() => {
              if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
              if (holdIntervalRef.current) clearInterval(holdIntervalRef.current);
            }}
            aria-label="Next Track (Hold to Fast Forward)"
            title="Next Track (Hold to Fast Forward)"
            className="p-3 rounded-full text-white hover:bg-white/10 active:scale-90 transition"
          >
            <SkipForward className="w-6 h-6 fill-current" />
          </button>

          <button
            onClick={() => onTransport("next-category")}
            aria-label="Next Folder or Category"
            title="Next Category / Folder"
            className="p-2.5 rounded-full text-[#9BA3B4] hover:text-white hover:bg-white/10 active:scale-90 transition"
          >
            <FastForward className="w-5 h-5" />
          </button>
        </div>
      </div>

      {/* Audio Signal Path Popover Modal */}
      <ModalDialog
        open={showSignalPath}
        onClose={() => setShowSignalPath(false)}
        ariaLabel="Audio Signal Path"
        className="w-full max-w-md"
      >
        <div className="w-full rounded-2xl bg-[#141720] border border-white/12 p-5 shadow-2xl space-y-4 text-white">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Cpu className="w-4 h-4 text-[var(--accent)]" />
              <h3 className="text-sm font-bold text-white uppercase tracking-wider">Audio Signal Path</h3>
            </div>
            <button
              type="button"
              onClick={() => setShowSignalPath(false)}
              aria-label="Close Signal Path"
              className="p-1.5 rounded-full hover:bg-white/10 text-[#9BA3B4] hover:text-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="space-y-2.5 text-xs">
            <div className="p-3 rounded-xl bg-white/[0.04] border border-white/5 flex justify-between">
              <span className="text-[#9BA3B4]">1. Source Decoder</span>
              <span className="font-semibold text-white tabular-nums">
                {track ? `${track.codec} • ${track.bit_depth}-bit / ${track.sample_rate} Hz` : "Idle"}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-white/[0.04] border border-white/5 flex justify-between">
              <span className="text-[#9BA3B4]">2. DSP Pipeline</span>
              <span className="font-semibold text-[var(--accent)] tabular-nums">
                {dspConfig.bit_perfect_bypass
                  ? "Bit-Perfect Bypass"
                  : `64-bit float64 (${dspConfig.active_preset_name})`}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-white/[0.04] border border-white/5 flex justify-between">
              <span className="text-[#9BA3B4]">3. Resampler</span>
              <span className="font-semibold text-white tabular-nums">
                {telemetry.resampler_active
                  ? `Polyphase Sinc → ${telemetry.active_sample_rate} Hz`
                  : `Bypassed (Native ${telemetry.active_sample_rate || "--"} Hz)`}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-white/[0.04] border border-white/5 flex justify-between">
              <span className="text-[#9BA3B4]">4. Hardware Output</span>
              <span className="font-semibold text-white text-right max-w-[60%] truncate">
                {telemetry.output_backend_label}
              </span>
            </div>
            <div className="p-3 rounded-xl bg-white/[0.04] border border-white/5 flex items-center justify-between">
              <span className="text-[#9BA3B4]">Output Headroom (L / R)</span>
              <span className="font-mono text-white tabular-nums">
                {telemetry.peak_l_db.toFixed(1)} / {telemetry.peak_r_db.toFixed(1)} dBFS
                {telemetry.limiter_active ? " [LIMIT]" : ""}
              </span>
            </div>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
