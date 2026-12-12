import React, { useRef, useState } from "react";
import { Disc3 } from "lucide-react";
import type { TrackInfo } from "../types";
import { BlurredArtBackdrop } from "./BlurredArtBackdrop";

interface FullscreenArtOverlayProps {
  open: boolean;
  track: TrackInfo | null;
  onClose: () => void;
  onOpenLyrics: () => void;
  onTransport: (action: "next" | "prev-force") => void;
}

export const FullscreenArtOverlay: React.FC<FullscreenArtOverlayProps> = ({
  open,
  track,
  onClose,
  onOpenLyrics,
  onTransport,
}) => {
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [swiping, setSwiping] = useState(false);
  const startRef = useRef<{ x: number; y: number; t: number; id: number } | null>(null);
  const backdropTapRef = useRef<{ x: number; y: number; t: number } | null>(null);

  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    e.stopPropagation();
    e.preventDefault();
    startRef.current = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    setSwiping(true);
  };

  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.id !== e.pointerId) return;
    setDragOffset({ x: e.clientX - s.x, y: Math.max(-110, Math.min(90, (e.clientY - s.y) * 0.65)) });
  };

  const onEnd = (e: React.PointerEvent<HTMLDivElement>) => {
    const s = startRef.current;
    if (!s || s.id !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    const dt = Math.max(1, performance.now() - s.t);
    const vx = Math.abs(dx) / dt;
    const vy = Math.abs(dy) / dt;

    startRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }
    setSwiping(false);
    setDragOffset({ x: 0, y: 0 });

    if (Math.abs(dx) < 10 && Math.abs(dy) < 10 && dt < 360) {
      onClose();
      return;
    }
    if ((dy < -44 || (dy < -20 && vy > 0.35)) && Math.abs(dy) > Math.abs(dx) * 1.1) {
      onClose();
      onOpenLyrics();
      return;
    }
    if ((Math.abs(dx) > 48 || (Math.abs(dx) > 20 && vx > 0.35)) && Math.abs(dx) >= Math.abs(dy) * 0.85) {
      onTransport(dx < 0 ? "next" : "prev-force");
    }
  };

  return (
    <div
      aria-hidden={!open}
      onPointerDown={(e) => {
        if (e.target !== e.currentTarget) return;
        backdropTapRef.current = { x: e.clientX, y: e.clientY, t: performance.now() };
      }}
      onPointerUp={(e) => {
        const b = backdropTapRef.current;
        backdropTapRef.current = null;
        if (!b || e.target !== e.currentTarget) return;
        if (
          Math.abs(e.clientX - b.x) < 10 &&
          Math.abs(e.clientY - b.y) < 10 &&
          performance.now() - b.t < 360
        ) {
          onClose();
        }
      }}
      style={{
        transform: open ? "scale(1)" : "scale(0.95)",
        opacity: open ? 1 : 0,
        transition: "transform 400ms cubic-bezier(0.22, 1, 0.36, 1), opacity 320ms ease",
      }}
      className={`fixed inset-0 z-30 flex flex-col items-center justify-center overflow-hidden bg-[#08090d] select-none ${
        open ? "pointer-events-auto" : "pointer-events-none"
      }`}
    >
      <BlurredArtBackdrop
        artworkHash={track?.artwork_hash}
        dominantColor={track?.dominant_color}
        blurPx={16}
        brightness={0.82}
        saturate={1.15}
        scrimGradient="linear-gradient(180deg, rgba(0,0,0,0.12) 0%, rgba(0,0,0,0.12) 55%, rgba(0,0,0,0.56) 100%)"
      />

      {/* Centered Square Cover Art (only grabbing cover swipes tracks) */}
      <div
        data-testid="fullscreen-cover-art"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onEnd}
        onPointerCancel={onEnd}
        style={{
          transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0) rotate(${dragOffset.x * 0.015}deg)`,
          transition: swiping ? "none" : "transform 400ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="relative z-10 w-[74vw] max-w-[400px] sm:max-w-[440px] aspect-square rounded-xl overflow-hidden bg-[#141720] shadow-[0_36px_96px_rgba(0,0,0,0.68)] ring-1 ring-white/[0.1] flex items-center justify-center touch-none cursor-grab active:cursor-grabbing"
      >
        {track?.artwork_hash ? (
          <img
            src={`/api/artwork/${track.artwork_hash}`}
            alt={track.title}
            draggable={false}
            className="w-full h-full object-cover"
          />
        ) : (
          <Disc3 className="w-28 h-28 stroke-[1.1] text-white/35 animate-[spin_20s_linear_infinite]" />
        )}
      </div>

      {/* Bottom-Left Track Title & Artist */}
      {track && (
        <div className="absolute z-10 bottom-6 left-6 sm:bottom-8 sm:left-8 right-6 pointer-events-none">
          <div className="text-lg sm:text-xl font-bold text-white tracking-tight truncate drop-shadow-sm">
            {track.title}
          </div>
          <div className="text-xs sm:text-sm text-white/75 truncate mt-0.5">{track.artist}</div>
        </div>
      )}
    </div>
  );
};
