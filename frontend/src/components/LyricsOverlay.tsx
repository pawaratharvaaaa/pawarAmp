import React, { useEffect, useRef, useState } from "react";
import {
  AlignLeft,
  Edit3,
  ListMusic,
  Minimize2,
  Minus,
  Pause,
  Play,
  Plus,
  Repeat,
  Repeat1,
  RotateCcw,
  Save,
  Settings2,
  Shuffle,
  SkipBack,
  SkipForward,
  Star,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { api, formatTimeMs } from "../api";
import type { LookAndFeelSettings, LyricsDocument, PlaybackTelemetry, TrackInfo } from "../types";
import { BlurredArtBackdrop } from "./BlurredArtBackdrop";
import { ModalDialog } from "./ModalDialog";
import { WaveseekBar } from "./WaveseekBar";

interface LyricsOverlayProps {
  open: boolean;
  track: TrackInfo | null;
  lyrics: LyricsDocument | null;
  telemetry: PlaybackTelemetry;
  peaks: number[];
  lookAndFeel: LookAndFeelSettings;
  onUpdateLookAndFeel: (patch: Partial<LookAndFeelSettings>) => void;
  onClose: () => void;
  onOpenQueue: () => void;
  onSeek: (ms: number) => void;
  onVolume: (vol: number) => void;
  onRate: (rating: number) => void;
  onCycleRepeat: () => void;
  onCycleShuffle: () => void;
  onTransport: (action: "toggle" | "next" | "prev-force") => void;
  onLyricsUpdated: (doc: LyricsDocument) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  embedded_sylt: "EMBEDDED ID3 SYLT",
  embedded_uslt_synced: "EMBEDDED SYNCED USLT",
  embedded_vorbis: "EMBEDDED FLAC/VORBIS",
  embedded_mp4: "EMBEDDED MP4 LYRICS",
  embedded_ape: "EMBEDDED APEV2",
  embedded_uslt: "EMBEDDED UNSYNCED",
  sidecar_elrc: "LOCAL .ELRC",
  sidecar_lrc: "LOCAL .LRC",
  sidecar_txt: "LOCAL .TXT",
  none: "OFFLINE LYRICS",
};

export const LyricsOverlay: React.FC<LyricsOverlayProps> = ({
  open,
  track,
  lyrics,
  telemetry,
  peaks,
  lookAndFeel,
  onUpdateLookAndFeel,
  onClose,
  onOpenQueue,
  onSeek,
  onVolume,
  onRate,
  onCycleRepeat,
  onCycleShuffle,
  onTransport,
  onLyricsUpdated,
}) => {
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const [manualScrollPaused, setManualScrollPaused] = useState(false);
  const resumeTimerRef = useRef<number | null>(null);
  const [showPrefs, setShowPrefs] = useState(false);
  const [hoveredLineIdx, setHoveredLineIdx] = useState<number | null>(null);
  const [pillHidden, setPillHidden] = useState(false);
  const pillHideTimerRef = useRef<number | null>(null);
  const pillHoveringRef = useRef(false);
  const [showEditor, setShowEditor] = useState(false);
  const [editorText, setEditorText] = useState("");
  const [offsetFeedback, setOffsetFeedback] = useState<string | null>(null);
  const [dragY, setDragY] = useState(0);
  const [isDraggingSheet, setIsDraggingSheet] = useState(false);
  const sheetStartRef = useRef<{ y: number; pointerId: number } | null>(null);
  const volTrackRef = useRef<HTMLDivElement>(null);
  const volDragRef = useRef<number | null>(null);
  const lastVolRef = useRef(0.85);

  if (telemetry.volume > 0.01) lastVolRef.current = telemetry.volume;

  const activeIdx = telemetry.active_lyric_index;

  const clearPillTimer = () => {
    if (pillHideTimerRef.current !== null) {
      window.clearTimeout(pillHideTimerRef.current);
      pillHideTimerRef.current = null;
    }
  };

  const schedulePillAutoHide = (delayMs = 3000) => {
    clearPillTimer();
    if (!open) return;
    pillHideTimerRef.current = window.setTimeout(() => {
      pillHideTimerRef.current = null;
      if (!pillHoveringRef.current && volDragRef.current === null && !showEditor && !showPrefs) {
        setPillHidden(true);
      }
    }, delayMs);
  };

  const wakeBottomPill = () => {
    setPillHidden(false);
    schedulePillAutoHide(3000);
  };

  useEffect(() => {
    if (!open) {
      clearPillTimer();
      pillHoveringRef.current = false;
      setPillHidden(false);
      return;
    }
    setPillHidden(false);
    schedulePillAutoHide(3000);
    return () => clearPillTimer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showEditor, showPrefs]);

  useEffect(() => {
    if (!open || manualScrollPaused || activeIdx < 0) return;
    const el = lineRefs.current[activeIdx];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, [open, activeIdx, manualScrollPaused]);

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest("button")) return;
    sheetStartRef.current = { y: e.clientY, pointerId: e.pointerId };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setIsDraggingSheet(true);
  };

  const handleHeaderPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = sheetStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    setDragY(Math.max(0, e.clientY - start.y));
  };

  const handleHeaderPointerEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const start = sheetStartRef.current;
    if (!start || start.pointerId !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - start.y);
    sheetStartRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setIsDraggingSheet(false);
    setDragY(0);
    if (dy > 75) onClose();
  };

  const handleUserScroll = () => {
    if (!lyrics?.synced) return;
    setManualScrollPaused(true);
    if (resumeTimerRef.current) clearTimeout(resumeTimerRef.current);
    resumeTimerRef.current = window.setTimeout(() => {
      setManualScrollPaused(false);
    }, 4000);
  };

  const handleResync = () => {
    setManualScrollPaused(false);
    if (activeIdx >= 0 && lineRefs.current[activeIdx]) {
      lineRefs.current[activeIdx]?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  };

  const adjustOffset = async (deltaMs: number, writeToFile = false) => {
    if (!track || !lyrics) return;
    const next = Math.max(-10000, Math.min(10000, (lyrics.offset_ms || 0) + deltaMs));
    const res = await api.setLyricsOffset(track.id, next, writeToFile);
    onLyricsUpdated({ ...lyrics, offset_ms: res.offset_ms });
    if (writeToFile && res.wrote_to_file) {
      setOffsetFeedback("Saved [offset]");
      setTimeout(() => setOffsetFeedback(null), 2000);
    }
  };

  const handleSaveLocal = async () => {
    if (!track) return;
    const res = await api.saveLocalLyrics(track.id, editorText, true);
    onLyricsUpdated(res.lyrics);
    setShowEditor(false);
  };

  const clientXToVol = (clientX: number) => {
    const el = volTrackRef.current;
    if (!el) return telemetry.volume;
    const r = el.getBoundingClientRect();
    return Math.round(Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width))) * 100) / 100;
  };

  const adjPositionMs = telemetry.position_ms - (lyrics?.offset_ms || 0);
  const playingFocus = telemetry.state === "playing" && Boolean(lyrics?.synced);
  const effectiveDurationMs = telemetry.duration_ms || track?.duration_ms || 0;

  return (
    <div
      aria-hidden={!open}
      onPointerDown={() => {
        if (open) wakeBottomPill();
      }}
      onPointerMove={(e) => {
        if (open && e.pointerType === "mouse" && e.clientY >= window.innerHeight - 130) {
          wakeBottomPill();
        }
      }}
      style={{
        transform: open ? `translate3d(0, ${dragY}px, 0)` : "translate3d(0, 100%, 0)",
        opacity: open ? 1 : 0,
        transition: isDraggingSheet
          ? "none"
          : "transform 440ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease",
      }}
      className={`fixed inset-0 z-40 flex flex-col overflow-hidden bg-[#08090d] ${
        open ? "pointer-events-auto" : "pointer-events-none"
      }`}
    >
      <BlurredArtBackdrop
        artworkHash={track?.artwork_hash}
        dominantColor={track?.dominant_color}
        blurPx={28}
        brightness={0.68}
        saturate={1.15}
        scrimGradient="linear-gradient(180deg, rgba(10,11,16,0.42) 0%, rgba(10,11,16,0.52) 48%, rgba(10,11,16,0.74) 100%)"
      />

      {/* Minimal Spotify-Fullscreen-Style Top Header */}
      <div
        onPointerDown={handleHeaderPointerDown}
        onPointerMove={handleHeaderPointerMove}
        onPointerUp={handleHeaderPointerEnd}
        onPointerCancel={handleHeaderPointerEnd}
        className={`relative z-10 flex items-center justify-between gap-2 px-5 sm:px-8 pt-3.5 pb-2 transition-opacity duration-200 touch-none ${
          playingFocus ? "opacity-75 hover:opacity-100 focus-within:opacity-100" : ""
        }`}
      >
        <button
          onClick={onClose}
          className="text-xs font-semibold text-white/85 hover:text-white transition truncate max-w-[45%]"
          title="Back to Player (Esc or Swipe Down)"
        >
          {track ? track.album || track.title : "Offline Lyrics"}
        </button>

        {/* Quiet Top-Right Utility Controls */}
        <div className="flex items-center gap-1.5 relative">
          {lyrics?.synced && (
            <div className="hidden sm:flex items-center gap-0.5 rounded-full bg-black/25 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white/80">
              <button
                onClick={() => adjustOffset(-100)}
                aria-label="Delay Lyrics 100ms"
                title="Sync -0.1s"
                className="p-1 hover:text-white"
              >
                <Minus className="w-3 h-3" />
              </button>
              <span className="min-w-[38px] text-center">{((lyrics.offset_ms || 0) / 1000).toFixed(1)}s</span>
              <button
                onClick={() => adjustOffset(100)}
                aria-label="Advance Lyrics 100ms"
                title="Sync +0.1s"
                className="p-1 hover:text-white"
              >
                <Plus className="w-3 h-3" />
              </button>
              {(lyrics.source_type === "sidecar_lrc" || lyrics.source_type === "sidecar_elrc") && (
                <button
                  onClick={() => adjustOffset(0, true)}
                  title="Write [offset] to .lrc file"
                  className="p-1 text-white/70 hover:text-white"
                >
                  <Save className="w-3 h-3" />
                </button>
              )}
              {offsetFeedback && <span className="text-[10px] text-emerald-300 pl-1">{offsetFeedback}</span>}
            </div>
          )}

          <button
            onClick={() => {
              setEditorText(lyrics?.raw_text || "");
              setShowEditor(true);
            }}
            aria-label="Edit Local Lyrics"
            title="Edit / Paste Local Lyrics"
            className="p-1.5 rounded-full text-white/75 hover:text-white hover:bg-black/20 transition"
          >
            <Edit3 className="w-4 h-4" />
          </button>

          <button
            onClick={() => setShowPrefs((v) => !v)}
            aria-label="Lyrics Appearance Settings"
            title="Lyrics Preferences"
            className="p-1.5 rounded-full text-white/75 hover:text-white hover:bg-black/20 transition"
          >
            <Settings2 className="w-4 h-4" />
          </button>

          <button
            onClick={onClose}
            aria-label="Close Lyrics"
            title="Exit Fullscreen Lyrics"
            className="p-1.5 rounded-full text-white/80 hover:text-white hover:bg-black/20 transition"
          >
            <Minimize2 className="w-4 h-4" />
          </button>

          {showPrefs && (
            <div className="absolute right-0 top-9 w-60 rounded-2xl bg-[#11131a]/95 backdrop-blur-xl border border-white/12 p-4 shadow-2xl space-y-3 text-xs z-50">
              <div className="text-[10px] font-semibold tracking-wider text-white/50 uppercase">
                {SOURCE_LABELS[lyrics?.source_type || "none"]}
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-white/75">Font Size ({lookAndFeel.lyricsFontSize}px)</span>
                <input
                  type="range"
                  min={18}
                  max={42}
                  value={lookAndFeel.lyricsFontSize}
                  onChange={(e) => onUpdateLookAndFeel({ lyricsFontSize: Number(e.target.value) })}
                  className="pa-slider"
                />
              </label>
              <div className="flex items-center justify-between pt-1">
                <span className="text-white/75">Alignment</span>
                <div className="flex gap-1">
                  {(["left", "center"] as const).map((al) => (
                    <button
                      key={al}
                      onClick={() => onUpdateLookAndFeel({ lyricsAlign: al })}
                      className={`px-2.5 py-1 rounded-md capitalize font-semibold ${
                        lookAndFeel.lyricsAlign === al ? "bg-white text-black" : "bg-white/10 text-white"
                      }`}
                    >
                      {al}
                    </button>
                  ))}
                </div>
              </div>
              <label className="flex items-center justify-between pt-1 cursor-pointer">
                <span className="text-white/75">Depth Blur Focus</span>
                <input
                  type="checkbox"
                  checked={lookAndFeel.lyricsBlurFocus}
                  onChange={(e) => onUpdateLookAndFeel({ lyricsBlurFocus: e.target.checked })}
                  className="accent-[var(--accent)] w-3.5 h-3.5"
                />
              </label>
            </div>
          )}
        </div>
      </div>

      {/* Editorial Fullscreen Lyrics Stage */}
      <div
        ref={scrollContainerRef}
        onWheel={handleUserScroll}
        onTouchMove={handleUserScroll}
        style={{
          maskImage: "linear-gradient(180deg, transparent 0%, black 10%, black 88%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(180deg, transparent 0%, black 10%, black 88%, transparent 100%)",
        }}
        className="lyrics-original-font relative z-10 flex-1 overflow-y-auto overflow-x-hidden px-5 sm:px-16"
      >
        {lyrics && lyrics.lines.length > 0 ? (
          <div
            className={`max-w-3xl w-full mx-auto flex flex-col gap-4 sm:gap-5 pt-[12vh] pb-[30vh] ${
              lookAndFeel.lyricsAlign === "center" ? "items-center text-center" : "items-start text-left"
            }`}
          >
            {lyrics.lines.map((ln, idx) => {
              const focusAnchorIdx = activeIdx >= 0 ? activeIdx : 0;
              const isActive = lyrics.synced && idx === activeIdx;
              const isPast = lyrics.synced && activeIdx >= 0 && idx < activeIdx;
              const dist = Math.abs(idx - focusAnchorIdx);
              const isHovered = hoveredLineIdx === idx;
              const canSeek = lyrics.synced && ln.timestamp_ms !== null;

              const useBlur = lookAndFeel.lyricsBlurFocus;
              const applyBlur = Boolean(
                lyrics.synced && useBlur && !isActive && !isHovered && !manualScrollPaused && dist > 0,
              );
              const blurRadiusPx = !applyBlur
                ? 0
                : dist === 1
                  ? 1.8
                  : dist === 2
                    ? 3.1
                    : dist === 3
                      ? 4.6
                      : dist === 4
                        ? 6.0
                        : 7.4;

              const lineOpacity = !lyrics.synced
                ? 0.92
                : isActive || isHovered
                  ? 1
                  : manualScrollPaused
                    ? isPast
                      ? 0.58
                      : 0.78
                    : dist === 0
                      ? 0.85
                      : dist === 1
                        ? isPast
                          ? 0.42
                          : 0.56
                        : dist === 2
                          ? isPast
                            ? 0.30
                            : 0.44
                          : dist === 3
                            ? isPast
                              ? 0.22
                              : 0.34
                            : dist === 4
                              ? isPast
                                ? 0.16
                                : 0.25
                              : isPast
                                ? 0.12
                                : 0.18;

              return (
                <button
                  key={`${idx}-${ln.timestamp_ms ?? "u"}`}
                  ref={(el) => {
                    lineRefs.current[idx] = el;
                  }}
                  disabled={!canSeek}
                  onMouseEnter={() => setHoveredLineIdx(idx)}
                  onMouseLeave={() => setHoveredLineIdx((cur) => (cur === idx ? null : cur))}
                  onClick={() => {
                    if (canSeek && ln.timestamp_ms !== null) {
                      onSeek(Math.max(0, ln.timestamp_ms + (lyrics.offset_ms || 0)));
                      setManualScrollPaused(false);
                    }
                  }}
                  style={{
                    fontSize: `clamp(21px, 5.8vw, ${lookAndFeel.lyricsFontSize}px)`,
                    filter: blurRadiusPx > 0 ? `blur(${blurRadiusPx}px)` : "none",
                    opacity: lineOpacity,
                    transform: isActive ? "scale(1)" : "scale(0.985)",
                    transformOrigin:
                      lookAndFeel.lyricsAlign === "center" ? "center center" : "left center",
                    transition:
                      "filter 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 380ms ease, transform 420ms cubic-bezier(0.22, 1, 0.36, 1)",
                    textShadow: isActive
                      ? "0 2px 20px rgba(255, 255, 255, 0.24)"
                      : "0 2px 14px rgba(0, 0, 0, 0.45)",
                  }}
                  className={`w-full max-w-full break-words font-bold tracking-[-0.015em] leading-[1.24] text-white ${
                    lookAndFeel.lyricsAlign === "center" ? "text-center" : "text-left"
                  } ${canSeek ? "cursor-pointer" : "cursor-default"}`}
                >
                  {isActive && ln.words.length > 0 ? (
                    <span>
                      {ln.words.map((w, wi) => {
                        const lit = adjPositionMs >= w.start_ms;
                        return (
                          <span key={wi} className={lit ? "text-white" : "text-white/55"}>
                            {w.text}
                          </span>
                        );
                      })}
                    </span>
                  ) : ln.text.trim() ? (
                    ln.text
                  ) : (
                    <span className="text-white/45 text-xl">• • •</span>
                  )}
                </button>
              );
            })}
          </div>
        ) : (
          <div className="h-full flex flex-col items-center justify-center text-center max-w-md mx-auto">
            <p className="text-lg font-bold text-white mb-1.5">No Offline Lyrics Found</p>
            <p className="text-xs text-white/70 leading-relaxed mb-4">
              Place a matching <code className="text-white">.lrc</code> / <code className="text-white">.elrc</code> /{" "}
              <code className="text-white">.txt</code> file beside your audio file, embed{" "}
              <code className="text-white">LYRICS</code>/<code className="text-white">SYLT</code> tags, or paste lyrics locally.
            </p>
            {track && (
              <button
                onClick={() => {
                  setEditorText("");
                  setShowEditor(true);
                }}
                className="px-4 py-2 rounded-full bg-white text-black text-xs font-bold hover:brightness-95"
              >
                Paste / Save Local Lyrics
              </button>
            )}
          </div>
        )}

        {manualScrollPaused && lyrics?.synced && (
          <button
            onClick={handleResync}
            className={`sticky ${
              pillHidden ? "bottom-6" : "bottom-24 sm:bottom-20"
            } left-1/2 -translate-x-1/2 mx-auto flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-white text-black font-bold text-xs shadow-xl transition-[bottom] duration-300`}
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Resync
          </button>
        )}
      </div>

      {/* Floating Glassmorphic & Minimal Bottom Player Pill (slides down invisible after 3s idle) */}
      <div
        data-testid="lyrics-bottom-pill-wrap"
        aria-hidden={pillHidden}
        style={{
          transform: pillHidden ? "translate3d(0, calc(100% + 28px), 0)" : "translate3d(0, 0, 0)",
          opacity: pillHidden ? 0 : 1,
          transition:
            "transform 480ms cubic-bezier(0.22, 1, 0.36, 1), opacity 360ms ease",
        }}
        className="fixed inset-x-0 bottom-0 z-20 px-3 sm:px-6 pb-3 sm:pb-5 pt-1 flex justify-center pointer-events-none"
      >
        <div
          onPointerEnter={() => {
            pillHoveringRef.current = true;
            setPillHidden(false);
            clearPillTimer();
          }}
          onPointerLeave={() => {
            pillHoveringRef.current = false;
            schedulePillAutoHide(3000);
          }}
          onPointerDown={() => wakeBottomPill()}
          style={{
            backgroundColor: `rgba(255, 255, 255, ${lookAndFeel.glassOpacity})`,
          }}
          className={`${
            pillHidden ? "pointer-events-none" : "pointer-events-auto"
          } w-full max-w-4xl rounded-[26px] backdrop-blur-2xl border border-white/[0.16] shadow-[0_20px_50px_rgba(0,0,0,0.48),inset_0_1px_0_rgba(255,255,255,0.16)] px-3.5 sm:px-5 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 sm:gap-5`}
        >
          {/* Track Info Row (full width on mobile, compact left cluster on desktop) */}
          <div className="flex items-center justify-between gap-2.5 min-w-0 w-full sm:w-[27%]">
            <div className="flex items-center gap-2.5 min-w-0 flex-1">
              <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-white/10 overflow-hidden shrink-0 ring-1 ring-white/10">
                {track?.artwork_hash && (
                  <img src={`/api/artwork/${track.artwork_hash}`} alt="" className="w-full h-full object-cover" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="text-[13px] sm:text-xs font-semibold text-white truncate">{track?.title || "PawarAmp"}</div>
                <div className="text-[11px] text-white/60 truncate">{track?.artist || "Offline Player"}</div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {track && (
                <button
                  onClick={() => onRate(track.rating >= 5 ? 0 : 5)}
                  aria-label="Favorite Track"
                  className="p-1.5 sm:p-1 text-white/65 hover:text-white transition"
                >
                  <Star className={`w-4 h-4 ${track.rating > 0 ? "fill-[var(--accent)] text-[var(--accent)]" : ""}`} />
                </button>
              )}
              <button
                onClick={onOpenQueue}
                title="Play Queue (Q)"
                aria-label="Open Play Queue"
                className="sm:hidden p-1.5 text-white/75 hover:text-white transition"
              >
                <ListMusic className="w-4 h-4" />
              </button>
              <button
                onClick={() => onVolume(telemetry.volume > 0.01 ? 0 : lastVolRef.current || 0.75)}
                aria-label="Mute Toggle"
                className="sm:hidden p-1.5 text-white/75 hover:text-white transition"
              >
                {telemetry.volume <= 0.01 ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Center Minimal Transport & Hairline Seekbar */}
          <div className="w-full sm:flex-1 sm:max-w-lg flex flex-col-reverse sm:flex-col items-center gap-1.5 sm:gap-1 min-w-0">
            <div className="flex items-center justify-between sm:justify-center w-full max-w-[260px] sm:max-w-none gap-2 sm:gap-4">
              <button
                onClick={onCycleShuffle}
                aria-label="Toggle Shuffle"
                className={`p-1.5 sm:p-1 transition ${
                  telemetry.shuffle_mode !== "off" ? "text-[var(--accent)]" : "text-white/55 hover:text-white"
                }`}
              >
                <Shuffle className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onTransport("prev-force")}
                aria-label="Previous Track"
                className="p-1.5 sm:p-1 text-white/85 hover:text-white transition"
              >
                <SkipBack className="w-4 h-4 fill-current" />
              </button>
              <button
                onClick={() => onTransport("toggle")}
                aria-label={telemetry.state === "playing" ? "Pause" : "Play"}
                className="w-9 h-9 sm:w-8 sm:h-8 rounded-full bg-white/95 text-[#0e1017] flex items-center justify-center hover:scale-105 active:scale-95 transition shadow-lg"
              >
                {telemetry.state === "playing" ? (
                  <Pause className="w-4 h-4 fill-current" />
                ) : (
                  <Play className="w-4 h-4 fill-current ml-0.5" />
                )}
              </button>
              <button
                onClick={() => onTransport("next")}
                aria-label="Next Track"
                className="p-1.5 sm:p-1 text-white/85 hover:text-white transition"
              >
                <SkipForward className="w-4 h-4 fill-current" />
              </button>
              <button
                onClick={onCycleRepeat}
                aria-label="Toggle Repeat"
                className={`p-1.5 sm:p-1 transition ${
                  telemetry.repeat_mode !== "off" ? "text-[var(--accent)]" : "text-white/55 hover:text-white"
                }`}
              >
                {telemetry.repeat_mode === "repeat_song" ? (
                  <Repeat1 className="w-3.5 h-3.5" />
                ) : (
                  <Repeat className="w-3.5 h-3.5" />
                )}
              </button>
            </div>

            <div className="w-full flex items-center gap-2">
              <span className="text-[10px] tabular-nums text-white/60 w-8 text-left sm:text-right shrink-0">
                {formatTimeMs(telemetry.position_ms)}
              </span>
              <div className="flex-1 min-w-0">
                <WaveseekBar
                  peaks={peaks}
                  positionMs={telemetry.position_ms}
                  durationMs={effectiveDurationMs}
                  styleMode="classic"
                  accentColor="var(--accent)"
                  compact
                  onSeek={onSeek}
                />
              </div>
              <span className="text-[10px] tabular-nums text-white/60 w-8 text-right sm:text-left shrink-0">
                {formatTimeMs(effectiveDurationMs)}
              </span>
            </div>
          </div>

          {/* Right: Desktop Minimal Controls + Frosted Volume Pill */}
          <div
            onWheel={(e) => {
              const step = e.shiftKey ? 0.01 : 0.04;
              const dir = e.deltaY < 0 ? 1 : -1;
              onVolume(Math.max(0, Math.min(1, Math.round((telemetry.volume + dir * step) * 100) / 100)));
            }}
            className="hidden sm:flex items-center justify-end gap-2 sm:w-[27%]"
          >
            <button
              onClick={onClose}
              title="Lyrics Active (Click to Close)"
              aria-label="Close Lyrics"
              className="p-1 text-[var(--accent)] hover:brightness-110 transition"
            >
              <AlignLeft className="w-4 h-4" />
            </button>

            <button
              onClick={onOpenQueue}
              title="Play Queue (Q)"
              aria-label="Open Play Queue"
              className="p-1 text-white/65 hover:text-white transition"
            >
              <ListMusic className="w-4 h-4" />
            </button>

            <button
              onClick={() => onVolume(telemetry.volume > 0.01 ? 0 : lastVolRef.current || 0.75)}
              aria-label="Mute Toggle"
              className="p-1 text-white/65 hover:text-white transition"
            >
              {telemetry.volume <= 0.01 ? <VolumeX className="w-4 h-4 text-red-400" /> : <Volume2 className="w-4 h-4" />}
            </button>

            <div
              ref={volTrackRef}
              role="slider"
              tabIndex={0}
              aria-label="Lyrics View Volume"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(telemetry.volume * 100)}
              onPointerDown={(e) => {
                e.preventDefault();
                volDragRef.current = e.pointerId;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                onVolume(clientXToVol(e.clientX));
              }}
              onPointerMove={(e) => {
                if (volDragRef.current === e.pointerId) onVolume(clientXToVol(e.clientX));
              }}
              onPointerUp={(e) => {
                if (volDragRef.current === e.pointerId) {
                  volDragRef.current = null;
                  onVolume(clientXToVol(e.clientX));
                  schedulePillAutoHide(3000);
                }
              }}
              className="w-20 h-6 flex items-center cursor-pointer touch-none"
            >
              <div className="w-full h-1 rounded-full bg-white/25 overflow-hidden">
                <div
                  style={{ width: `${Math.round(telemetry.volume * 100)}%` }}
                  className="h-full bg-[var(--accent)] rounded-full"
                />
              </div>
            </div>

            <button onClick={onClose} aria-label="Exit Fullscreen" className="p-1 text-white/65 hover:text-white transition">
              <Minimize2 className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Offline Local Lyrics Editor Modal */}
      <ModalDialog
        open={showEditor}
        onClose={() => setShowEditor(false)}
        ariaLabel="Local Offline Lyrics Editor"
        className="w-full max-w-lg"
      >
        <div className="w-full rounded-2xl bg-[#151822] border border-white/12 p-5 space-y-3 shadow-2xl text-white">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-white">Local Offline Lyrics Editor (.lrc / .txt)</h3>
            <button type="button" onClick={() => setShowEditor(false)} aria-label="Close Editor" className="p-1 text-white/60 hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <textarea
            rows={12}
            autoFocus
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            placeholder="[00:12.40] Paste LRC timestamps or plain lyrics here..."
            className="w-full rounded-xl bg-[#0C0E14] text-white text-xs font-mono p-3 border border-white/12 focus:outline-none focus:border-[var(--accent)]"
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setShowEditor(false)} className="px-3.5 py-1.5 rounded-full text-xs text-[#9BA3B4] hover:text-white">
              Cancel
            </button>
            <button type="button" onClick={handleSaveLocal} className="px-4 py-1.5 rounded-full text-xs font-bold bg-[var(--accent)] text-[#0C0D11]">
              Save Beside Audio File
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
