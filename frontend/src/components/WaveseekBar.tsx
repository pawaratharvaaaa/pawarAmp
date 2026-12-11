import React, { useCallback, useEffect, useRef, useState } from "react";
import { formatTimeMs } from "../api";

interface WaveseekBarProps {
  peaks: number[];
  positionMs: number;
  durationMs: number;
  styleMode: "centered" | "bottom" | "classic";
  accentColor?: string;
  compact?: boolean;
  onSeek: (posMs: number) => void;
}

export const WaveseekBar: React.FC<WaveseekBarProps> = ({
  peaks,
  positionMs,
  durationMs,
  styleMode,
  accentColor = "#ff9e2c",
  compact = false,
  onSeek,
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const onSeekRef = useRef(onSeek);
  onSeekRef.current = onSeek;

  const [hoverMs, setHoverMs] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number>(0);
  const [scrubMs, setScrubMs] = useState<number | null>(null);
  const [pendingMs, setPendingMs] = useState<number | null>(null);
  const activePointerIdRef = useRef<number | null>(null);
  const lastLiveSeekTsRef = useRef<number>(0);
  const pendingTimerRef = useRef<number | null>(null);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({ w: 0, h: 0, dpr: 1 });

  const displayMs = scrubMs !== null ? scrubMs : pendingMs !== null ? pendingMs : positionMs;
  const progress = durationMs > 0 ? Math.max(0, Math.min(1, displayMs / durationMs)) : 0;

  const clientXToMs = useCallback(
    (clientX: number) => {
      const el = containerRef.current;
      if (!el || durationMs <= 0) return { ms: 0, x: 0 };
      const rect = el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      return {
        ms: Math.round(ratio * durationMs),
        x: ratio * rect.width,
      };
    },
    [durationMs],
  );

  const commitSeek = useCallback((ms: number) => {
    setPendingMs(ms);
    if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
    pendingTimerRef.current = window.setTimeout(() => {
      setPendingMs(null);
    }, 360);
    onSeekRef.current(ms);
  }, []);

  useEffect(() => {
    return () => {
      if (pendingTimerRef.current) clearTimeout(pendingTimerRef.current);
    };
  }, []);

  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    const parent = containerRef.current;
    if (!canvas || !parent) return;

    const dpr = window.devicePixelRatio || 1;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w <= 0 || h <= 0) return;

    if (sizeRef.current.w !== w || sizeRef.current.h !== h || sizeRef.current.dpr !== dpr) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      sizeRef.current = { w, h, dpr };
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const resolvedAccent = accentColor.startsWith("var(")
      ? getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#ff9e2c"
      : accentColor;

    const playX = progress * w;

    if (styleMode === "classic") {
      const trackY = h / 2;
      ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
      ctx.beginPath();
      ctx.roundRect(0, trackY - 2, w, 4, 2);
      ctx.fill();

      ctx.fillStyle = resolvedAccent;
      ctx.beginPath();
      ctx.roundRect(0, trackY - 2, Math.max(0, playX), 4, 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(playX, trackY, compact ? 4.5 : 6, 0, Math.PI * 2);
      ctx.fillStyle = "#ffffff";
      ctx.fill();
      return;
    }

    const rawBars = peaks.length > 0 ? peaks : Array.from({ length: 160 }, (_, i) => 55 + ((i * 29) % 165));
    const maxRaw = rawBars.reduce((m, v) => (v > m ? v : m), 0);
    const scaleDiv = maxRaw <= 1.5 ? 1 : 255;

    // Adapt bar count cleanly to container width so mobile & PC both get crisp rounded bars with clean gaps
    const targetCount = Math.max(48, Math.min(rawBars.length, Math.floor(w / (compact ? 3.8 : 4.2))));
    const sampled: number[] = [];
    for (let i = 0; i < targetCount; i++) {
      const start = Math.floor((i * rawBars.length) / targetCount);
      const end = Math.max(start + 1, Math.floor(((i + 1) * rawBars.length) / targetCount));
      let peak = 0;
      for (let j = start; j < end; j++) {
        if (rawBars[j] > peak) peak = rawBars[j];
      }
      sampled.push(peak / scaleDiv);
    }

    const barCount = sampled.length;
    const step = w / barCount;
    const barW = Math.max(1.8, Math.min(4.2, step * 0.58));
    const vPad = compact ? 6 : 8;

    for (let i = 0; i < barCount; i++) {
      const x = i * step + (step - barW) * 0.5;
      const norm = Math.max(0, Math.min(1, sampled[i]));
      const amp = 0.16 + Math.pow(norm, 0.78) * 0.84;
      const barH = Math.max(compact ? 4 : 6, amp * (h - vPad));
      const isPlayed = x + barW * 0.5 <= playX;

      ctx.fillStyle = isPlayed ? resolvedAccent : "rgba(245, 247, 250, 0.25)";

      if (styleMode === "centered") {
        const y = (h - barH) * 0.5;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, Math.min(2.5, barW * 0.5));
        ctx.fill();
      } else {
        const y = h - barH - 2;
        ctx.beginPath();
        ctx.roundRect(x, y, barW, barH, Math.min(2.5, barW * 0.5));
        ctx.fill();
      }
    }

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.roundRect(Math.max(0, Math.min(w - 2.5, playX - 1.25)), 2, 2.5, h - 4, 1.25);
    ctx.fill();
  }, [peaks, progress, styleMode, accentColor, compact]);

  useEffect(() => {
    drawWaveform();
  }, [drawWaveform]);

  useEffect(() => {
    const parent = containerRef.current;
    if (!parent) return;
    const ro = new ResizeObserver(() => drawWaveform());
    ro.observe(parent);
    return () => ro.disconnect();
  }, [drawWaveform]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.preventDefault();
    e.stopPropagation();
    activePointerIdRef.current = e.pointerId;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }
    const { ms, x } = clientXToMs(e.clientX);
    setHoverX(x);
    setHoverMs(ms);
    setScrubMs(ms);
    lastLiveSeekTsRef.current = performance.now();
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { ms, x } = clientXToMs(e.clientX);
    setHoverX(x);
    setHoverMs(ms);

    if (activePointerIdRef.current === e.pointerId) {
      setScrubMs(ms);
      const now = performance.now();
      if (now - lastLiveSeekTsRef.current >= 110) {
        lastLiveSeekTsRef.current = now;
        onSeekRef.current(ms);
      }
    }
  };

  const finishScrub = (e: React.PointerEvent<HTMLDivElement>, commit: boolean) => {
    if (activePointerIdRef.current !== e.pointerId) return;
    activePointerIdRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    const { ms } = clientXToMs(e.clientX);
    setScrubMs(null);
    setHoverMs(null);
    if (commit && durationMs > 0) {
      commitSeek(ms);
    }
  };

  return (
    <div
      ref={containerRef}
      role="slider"
      aria-label="Audio Seek Waveform"
      aria-valuemin={0}
      aria-valuemax={durationMs}
      aria-valuenow={displayMs}
      tabIndex={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishScrub(e, true)}
      onPointerCancel={(e) => finishScrub(e, false)}
      onPointerLeave={() => {
        if (activePointerIdRef.current === null) setHoverMs(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "ArrowRight") commitSeek(Math.min(durationMs, displayMs + 5000));
        if (e.key === "ArrowLeft") commitSeek(Math.max(0, displayMs - 5000));
      }}
      className={`relative w-full ${compact ? "h-10" : "h-16"} cursor-pointer touch-none select-none flex items-center`}
    >
      <canvas ref={canvasRef} className="w-full h-full block pointer-events-none" />
      {hoverMs !== null && !compact && durationMs > 0 && (
        <div
          style={{ left: Math.max(24, Math.min((containerRef.current?.clientWidth || 200) - 24, hoverX)) }}
          className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded-md bg-[#161922]/95 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-white border border-white/15 shadow-lg"
        >
          {formatTimeMs(hoverMs)}
        </div>
      )}
    </div>
  );
};
