import React, { useEffect, useRef, useState } from "react";
import {
  Check,
  Disc3,
  ListMusic,
  Maximize2,
  MoveDiagonal2,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from "lucide-react";
import { formatTimeMs } from "../api";
import type { PlaybackTelemetry, TrackInfo } from "../types";
import { BlurredArtBackdrop } from "./BlurredArtBackdrop";

interface MiniPlayerCardProps {
  track: TrackInfo;
  telemetry: PlaybackTelemetry;
  onExpandToPlayer: () => void;
  onOpenQueue: () => void;
  onTransport: (action: "toggle" | "next" | "prev-force") => void;
  onSeek: (posMs: number) => void;
  onVolume: (vol: number) => void;
  onRate: (rating: number) => void;
  onCycleRepeat: () => void;
  onCycleShuffle: () => void;
}

export const MiniPlayerCard: React.FC<MiniPlayerCardProps> = ({
  track,
  telemetry,
  onExpandToPlayer,
  onOpenQueue,
  onTransport,
  onSeek,
  onVolume,
  onRate,
  onCycleRepeat,
  onCycleShuffle,
}) => {
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [hovered, setHovered] = useState(false);
  const [touchReveal, setTouchReveal] = useState(false);
  const [resizing, setResizing] = useState(false);
  const [viewport, setViewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const [phoneWidth, setPhoneWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("aetheramp_mini_w_phone"));
    return Number.isFinite(saved) && saved >= 148 ? saved : 186;
  });
  const [pcWidth, setPcWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem("aetheramp_mini_w_desktop"));
    return Number.isFinite(saved) && saved >= 180 ? saved : 288;
  });
  const seekBarRef = useRef<HTMLDivElement>(null);
  const seekPtrRef = useRef<number | null>(null);
  const swipeStartRef = useRef<{ x: number; pointerId: number } | null>(null);
  const resizeStartRef = useRef<{ x: number; y: number; w: number; pointerId: number } | null>(null);
  const lastNonZeroVolRef = useRef(0.85);

  useEffect(() => {
    const onWinResize = () => setViewport({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener("resize", onWinResize);
    return () => window.removeEventListener("resize", onWinResize);
  }, []);

  if (telemetry.volume > 0.01) {
    lastNonZeroVolRef.current = telemetry.volume;
  }

  const isPhone = viewport.w < 640;
  const minW = isPhone ? 148 : 180;
  const heightCapW = Math.max(minW, viewport.h - 140);
  const maxW = Math.max(minW, Math.min(isPhone ? viewport.w - 24 : 430, viewport.w - 24, heightCapW));
  const rawW = isPhone ? phoneWidth : pcWidth;
  const cardWidth = Math.max(minW, Math.min(maxW, rawW));
  const isCompact = cardWidth < 236;

  const commitWidth = (nextW: number, persist = true) => {
    const clamped = Math.round(Math.max(minW, Math.min(maxW, nextW)));
    if (isPhone) {
      setPhoneWidth(clamped);
      if (persist) localStorage.setItem("aetheramp_mini_w_phone", String(clamped));
    } else {
      setPcWidth(clamped);
      if (persist) localStorage.setItem("aetheramp_mini_w_desktop", String(clamped));
    }
  };

  const effectiveDurationMs = telemetry.duration_ms || track.duration_ms || 0;
  const displayMs = scrubMs !== null ? scrubMs : telemetry.position_ms;
  const pct = effectiveDurationMs > 0 ? Math.max(0, Math.min(100, (displayMs / effectiveDurationMs) * 100)) : 0;

  const clientXToMs = (clientX: number) => {
    const el = seekBarRef.current;
    if (!el || effectiveDurationMs <= 0) return 0;
    const r = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    return Math.round(ratio * effectiveDurationMs);
  };

  const liked = track.rating > 0;
  const shuffleOn = telemetry.shuffle_mode !== "off";
  const repeatOn = telemetry.repeat_mode !== "off";
  const showControls = hovered || touchReveal || resizing || scrubMs !== null;

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setTouchReveal(false);
      }}
      style={{ width: `${cardWidth}px` }}
      className="fixed bottom-24 right-3 md:bottom-5 md:right-5 z-30 rounded-2xl overflow-hidden bg-[#121214] shadow-[0_24px_64px_rgba(0,0,0,0.88)] ring-1 ring-white/[0.12] select-none"
    >
      {/* Top-Left Corner Drag-to-Resize Handle (works on both Phone touch & PC mouse) */}
      <button
        type="button"
        title="Drag to resize mini player (Double-click to reset)"
        aria-label="Resize Mini Player"
        onDoubleClick={() => commitWidth(isPhone ? 186 : 288)}
        onPointerDown={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setResizing(true);
          resizeStartRef.current = { x: e.clientX, y: e.clientY, w: cardWidth, pointerId: e.pointerId };
          try {
            e.currentTarget.setPointerCapture(e.pointerId);
          } catch {
            // ignore
          }
        }}
        onPointerMove={(e) => {
          const rs = resizeStartRef.current;
          if (!rs || rs.pointerId !== e.pointerId) return;
          const delta = Math.round((rs.x - e.clientX + (rs.y - e.clientY)) * 0.65);
          commitWidth(rs.w + delta, false);
        }}
        onPointerUp={(e) => {
          const rs = resizeStartRef.current;
          if (!rs || rs.pointerId !== e.pointerId) return;
          const delta = Math.round((rs.x - e.clientX + (rs.y - e.clientY)) * 0.65);
          resizeStartRef.current = null;
          setResizing(false);
          try {
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          } catch {
            // ignore
          }
          commitWidth(rs.w + delta, true);
        }}
        onPointerCancel={() => {
          resizeStartRef.current = null;
          setResizing(false);
        }}
        className={`absolute top-1.5 left-1.5 z-30 p-1.5 rounded-full bg-black/60 backdrop-blur-md border border-white/15 text-white/80 hover:text-white cursor-nwse-resize touch-none transition-opacity duration-200 ${
          showControls ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
        }`}
      >
        <MoveDiagonal2 className="w-3.5 h-3.5 -rotate-90" />
      </button>

      {/* Top Square Artwork Stage with Hover-Only Playback & Timeline Overlay */}
      <div
        onPointerUp={(e) => {
          if (e.pointerType === "touch" && !(e.target as HTMLElement)?.closest("button, [role='slider']")) {
            setTouchReveal((v) => !v);
          }
        }}
        className="relative w-full aspect-[1.06/1] overflow-hidden flex items-center justify-center bg-[#180a0a]"
      >
        {/* Blurred Cover Backdrop */}
        <BlurredArtBackdrop
          artworkHash={track.artwork_hash}
          dominantColor={track.dominant_color}
          blurPx={20}
          brightness={showControls ? 0.65 : 0.85}
          saturate={1.2}
          scrimGradient={
            showControls
              ? "linear-gradient(180deg, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.34) 55%, rgba(0,0,0,0.72) 100%)"
              : "linear-gradient(180deg, rgba(0,0,0,0.06) 0%, rgba(0,0,0,0.16) 100%)"
          }
        />

        {/* Centered Inset Square Cover Artwork (grab cover to swipe tracks) */}
        <div
          onPointerDown={(e) => {
            if ((e.target as HTMLElement)?.closest("button, [role='slider']")) return;
            swipeStartRef.current = { x: e.clientX, pointerId: e.pointerId };
          }}
          onPointerUp={(e) => {
            const s = swipeStartRef.current;
            if (!s || s.pointerId !== e.pointerId) return;
            const dx = e.clientX - s.x;
            swipeStartRef.current = null;
            if (Math.abs(dx) > 48) {
              e.stopPropagation();
              onTransport(dx < 0 ? "next" : "prev-force");
            }
          }}
          className="relative z-10 w-[82%] aspect-square rounded-lg overflow-hidden shadow-[0_14px_36px_rgba(0,0,0,0.7)] ring-1 ring-white/10 bg-[#171921] flex items-center justify-center cursor-grab active:cursor-grabbing touch-none"
        >
          {track.artwork_hash ? (
            <img
              src={`/api/artwork/${track.artwork_hash}`}
              alt={track.title}
              draggable={false}
              className="w-full h-full object-cover"
            />
          ) : (
            <Disc3 className="w-14 h-14 text-white/30 animate-[spin_18s_linear_infinite]" />
          )}
        </div>

        {/* Hover-Only Darkening Scrim & Controls Overlay */}
        <div
          className={`absolute inset-0 z-20 flex flex-col justify-end bg-gradient-to-b from-black/30 via-black/45 to-black/80 ${
            isCompact ? "px-2 pt-2 pb-1.5" : "px-3 pt-3 pb-2.5"
          } transition-opacity duration-200 ${
            showControls ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
          }`}
        >
          {/* Centered Playback Controls */}
          <div className={`flex-1 flex items-center justify-center ${isCompact ? "gap-0.5" : "gap-1.5 sm:gap-2"}`}>
            <button
              type="button"
              onClick={() => onVolume(telemetry.volume > 0.01 ? 0 : lastNonZeroVolRef.current || 0.75)}
              onWheel={(e) => {
                e.stopPropagation();
                const dir = e.deltaY < 0 ? 1 : -1;
                onVolume(Math.max(0, Math.min(1, Math.round((telemetry.volume + dir * 0.05) * 100) / 100)));
              }}
              title={`Volume ${Math.round(telemetry.volume * 100)}% (Click Mute, Scroll Adjust)`}
              aria-label="Mute or Adjust Volume"
              className="p-1.5 rounded-full text-white/85 hover:text-white hover:bg-black/35 transition"
            >
              {telemetry.volume <= 0.01 ? (
                <VolumeX className={`${isCompact ? "w-3.5 h-3.5" : "w-4 h-4"} text-red-400`} />
              ) : (
                <Volume2 className={isCompact ? "w-3.5 h-3.5" : "w-4 h-4"} />
              )}
            </button>

            {!isCompact && (
              <button
                type="button"
                onClick={onCycleShuffle}
                title={`Shuffle: ${telemetry.shuffle_mode}`}
                aria-label="Toggle Shuffle"
                className={`relative p-1.5 rounded-full hover:bg-black/35 transition ${
                  shuffleOn ? "text-[#1ed760]" : "text-white/85 hover:text-white"
                }`}
              >
                <Shuffle className="w-4 h-4" />
                {shuffleOn && <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}
              </button>
            )}

            <button
              type="button"
              onClick={() => onTransport("prev-force")}
              title="Previous Track"
              aria-label="Previous Track"
              className="p-1.5 rounded-full text-white hover:scale-110 active:scale-95 transition"
            >
              <SkipBack className={`${isCompact ? "w-3.5 h-3.5" : "w-4 h-4"} fill-current`} />
            </button>

            <button
              type="button"
              onClick={() => onTransport("toggle")}
              aria-label={telemetry.state === "playing" ? "Pause" : "Play"}
              className={`${
                isCompact ? "w-9 h-9" : "w-11 h-11"
              } rounded-full bg-white text-[#121214] flex items-center justify-center shadow-[0_8px_24px_rgba(0,0,0,0.65)] hover:scale-105 active:scale-95 transition`}
            >
              {telemetry.state === "playing" ? (
                <Pause className={`${isCompact ? "w-4 h-4" : "w-5 h-5"} fill-current`} />
              ) : (
                <Play className={`${isCompact ? "w-4 h-4" : "w-5 h-5"} fill-current ml-0.5`} />
              )}
            </button>

            <button
              type="button"
              onClick={() => onTransport("next")}
              title="Next Track"
              aria-label="Next Track"
              className="p-1.5 rounded-full text-white hover:scale-110 active:scale-95 transition"
            >
              <SkipForward className={`${isCompact ? "w-3.5 h-3.5" : "w-4 h-4"} fill-current`} />
            </button>

            {!isCompact && (
              <button
                type="button"
                onClick={onCycleRepeat}
                title={`Repeat: ${telemetry.repeat_mode}`}
                aria-label="Toggle Repeat"
                className={`relative p-1.5 rounded-full hover:bg-black/35 transition ${
                  repeatOn ? "text-[#1ed760]" : "text-white/85 hover:text-white"
                }`}
              >
                {telemetry.repeat_mode === "repeat_song" ? <Repeat1 className="w-4 h-4" /> : <Repeat className="w-4 h-4" />}
                {repeatOn && <span className="absolute bottom-0.5 left-1/2 -translate-x-1/2 w-1 h-1 rounded-full bg-[#1ed760]" />}
              </button>
            )}

            <button
              type="button"
              onClick={onExpandToPlayer}
              title="Open Full Player"
              aria-label="Open Full Player"
              className="p-1.5 rounded-full text-white/85 hover:text-white hover:bg-black/35 transition"
            >
              <Maximize2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Bottom Timeline Scrub Bar Inside Artwork Stage */}
          <div className="space-y-0.5">
            <div className={`flex items-center justify-between ${isCompact ? "text-[10px]" : "text-[11px]"} font-medium tabular-nums text-white/90 drop-shadow-sm`}>
              <span>{formatTimeMs(displayMs)}</span>
              <span>{formatTimeMs(effectiveDurationMs)}</span>
            </div>

            <div
              ref={seekBarRef}
              role="slider"
              tabIndex={0}
              aria-label="Mini Player Seek"
              aria-valuemin={0}
              aria-valuemax={effectiveDurationMs}
              aria-valuenow={displayMs}
              onPointerDown={(e) => {
                e.preventDefault();
                e.stopPropagation();
                seekPtrRef.current = e.pointerId;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                setScrubMs(clientXToMs(e.clientX));
              }}
              onPointerMove={(e) => {
                if (seekPtrRef.current === e.pointerId) {
                  setScrubMs(clientXToMs(e.clientX));
                }
              }}
              onPointerUp={(e) => {
                if (seekPtrRef.current !== e.pointerId) return;
                seekPtrRef.current = null;
                try {
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                } catch {
                  // ignore
                }
                const target = clientXToMs(e.clientX);
                setScrubMs(null);
                if (effectiveDurationMs > 0) onSeek(target);
              }}
              onPointerCancel={() => {
                seekPtrRef.current = null;
                setScrubMs(null);
              }}
              className="group/bar relative h-3.5 flex items-center cursor-pointer touch-none"
            >
              <div className="w-full h-[3px] rounded-full bg-white/30 overflow-hidden">
                <div style={{ width: `${pct}%` }} className="h-full bg-white rounded-full" />
              </div>
              <div
                style={{ left: `calc(${pct}% - 5px)` }}
                className="absolute w-2.5 h-2.5 rounded-full bg-white shadow-md pointer-events-none transition-transform group-hover/bar:scale-125"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Bottom Dark Metadata Footer */}
      <div className={`bg-[#121214] flex items-center justify-between ${isCompact ? "px-2.5 py-2 gap-1.5" : "px-3.5 py-2.5 gap-2.5"}`}>
        <button onClick={onExpandToPlayer} className="min-w-0 flex-1 text-left group">
          <div className={`${isCompact ? "text-xs" : "text-[13px]"} font-bold text-white truncate group-hover:underline`}>{track.title}</div>
          <div className={`${isCompact ? "text-[10px]" : "text-[11px]"} text-white/65 truncate`}>{track.artist}</div>
        </button>

        <div className={`flex items-center ${isCompact ? "gap-1" : "gap-1.5"} shrink-0`}>
          <button
            type="button"
            onClick={onOpenQueue}
            title="Play Queue (Q)"
            aria-label="Open Play Queue"
            className="p-1.5 rounded-full text-white/65 hover:text-white hover:bg-white/10 transition"
          >
            <ListMusic className={isCompact ? "w-3.5 h-3.5" : "w-4 h-4"} />
          </button>

          <button
            type="button"
            onClick={() => onRate(liked ? 0 : 5)}
            title={liked ? "Liked (Click to Remove)" : "Like Track"}
            aria-label={liked ? "Unlike Track" : "Like Track"}
            className={`${isCompact ? "w-5 h-5" : "w-6 h-6"} rounded-full flex items-center justify-center transition ${
              liked
                ? "bg-[#1ed760] text-[#121214] hover:brightness-110"
                : "border border-white/35 text-white/75 hover:border-white hover:text-white"
            }`}
          >
            {liked ? <Check className="w-3 h-3 stroke-[3]" /> : <Plus className="w-3 h-3 stroke-[2.2]" />}
          </button>
        </div>
      </div>
    </div>
  );
};
