import React, { useEffect, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronUp,
  Disc3,
  GripVertical,
  ListMusic,
  ListStart,
  Play,
  Trash2,
  X,
} from "lucide-react";
import { api, formatTimeMs } from "../api";
import type { PlaybackTelemetry, QueueState } from "../types";

interface QueueDrawerProps {
  open: boolean;
  currentTrackId: number | null;
  queueLength: number;
  onClose: () => void;
  onTelemetry: (tel: PlaybackTelemetry) => void;
}

export const QueueDrawer: React.FC<QueueDrawerProps> = ({
  open,
  currentTrackId,
  queueLength,
  onClose,
  onTelemetry,
}) => {
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const activeRowRef = useRef<HTMLDivElement | null>(null);

  const applyQueueState = (qs: QueueState) => {
    setQueue(qs);
    if (qs.telemetry) {
      onTelemetry(qs.telemetry);
    }
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api.getQueue()
      .then((qs) => {
        if (!cancelled) setQueue(qs);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, currentTrackId, queueLength]);

  useEffect(() => {
    if (!open || !queue) return;
    const t = window.setTimeout(() => {
      activeRowRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 60);
    return () => clearTimeout(t);
  }, [open, queue?.current_index]);

  const handleMove = async (fromIdx: number, toIdx: number) => {
    if (!queue || fromIdx === toIdx) return;
    if (toIdx < 0 || toIdx >= queue.tracks.length) return;
    const next = await api.reorderQueue(fromIdx, toIdx);
    applyQueueState(next);
  };

  const handleJump = async (idx: number) => {
    const next = await api.jumpQueueIndex(idx);
    applyQueueState(next);
  };

  const handleRemove = async (idx: number) => {
    const next = await api.removeQueueIndex(idx);
    applyQueueState(next);
  };

  const handleClearUpcoming = async () => {
    const next = await api.clearUpcomingQueue();
    applyQueueState(next);
  };

  const tracks = queue?.tracks || [];
  const curIdx = queue?.current_index ?? -1;

  return (
    <div
      aria-hidden={!open}
      className={`fixed inset-0 z-50 flex justify-end transition-opacity duration-300 ${
        open ? "opacity-100 pointer-events-auto" : "opacity-0 pointer-events-none"
      }`}
    >
      {/* Click-outside Backdrop */}
      <div onClick={onClose} className="absolute inset-0 bg-black/55 backdrop-blur-sm" />

      {/* Slide-Over Queue Drawer */}
      <aside
        role="dialog"
        aria-label="Play Queue"
        style={{
          transform: open ? "translate3d(0, 0, 0)" : "translate3d(100%, 0, 0)",
          transition: "transform 360ms cubic-bezier(0.22, 1, 0.36, 1)",
        }}
        className="relative z-10 w-full max-w-md h-full bg-[#0E1017]/95 backdrop-blur-2xl border-l border-white/[0.09] flex flex-col shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5 min-w-0">
            <ListMusic className="w-4 h-4 text-[var(--accent)] shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-bold text-white tracking-tight truncate">Play Queue</h2>
              <p className="text-[11px] text-white/45 tabular-nums">
                {tracks.length} {tracks.length === 1 ? "song" : "songs"}
                {curIdx >= 0 && tracks.length > 0 ? ` • #${curIdx + 1} playing` : ""}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5">
            {tracks.length > 1 && (
              <button
                onClick={handleClearUpcoming}
                title="Clear Up Next"
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-full text-[11px] font-medium text-white/65 hover:text-white hover:bg-white/[0.08] transition"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Clear Up Next</span>
              </button>
            )}
            <button
              onClick={onClose}
              aria-label="Close Queue"
              className="p-1.5 rounded-full text-white/65 hover:text-white hover:bg-white/[0.08] transition"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Hint Strip */}
        {tracks.length > 1 && (
          <div className="px-5 py-2 text-[11px] text-white/40 border-b border-white/[0.05] flex items-center justify-between">
            <span>Drag handle or use arrows to rearrange</span>
            <span>Tap song to jump</span>
          </div>
        )}

        {/* Queue Rows */}
        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-1.5">
          {tracks.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-6 py-12">
              <ListMusic className="w-10 h-10 text-white/25 mb-3" />
              <div className="text-sm font-semibold text-white/85">Queue Is Empty</div>
              <p className="text-xs text-white/45 mt-1">
                Play any track from Library or use Play Next / Add to Queue.
              </p>
            </div>
          ) : (
            tracks.map((t, idx) => {
              const isCurrent = idx === curIdx;
              const isDropTarget = dragOverIdx === idx && dragFromIdx !== null && dragFromIdx !== idx;
              const canPlayNext = curIdx >= 0 && idx !== curIdx && idx !== curIdx + 1;

              return (
                <div
                  key={`${idx}-${t.id}`}
                  ref={isCurrent ? activeRowRef : undefined}
                  draggable
                  onDragStart={(e) => {
                    setDragFromIdx(idx);
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", String(idx));
                  }}
                  onDragOver={(e) => {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (dragOverIdx !== idx) setDragOverIdx(idx);
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    const from = dragFromIdx;
                    setDragFromIdx(null);
                    setDragOverIdx(null);
                    if (from !== null && from !== idx) {
                      handleMove(from, idx);
                    }
                  }}
                  onDragEnd={() => {
                    setDragFromIdx(null);
                    setDragOverIdx(null);
                  }}
                  className={`group flex items-center gap-2.5 p-2 rounded-xl border transition-all select-none ${
                    isDropTarget
                      ? "border-[var(--accent)] bg-[var(--accent)]/15"
                      : isCurrent
                        ? "border-[var(--accent)]/60 bg-white/[0.08]"
                        : "border-white/[0.05] bg-white/[0.02] hover:bg-white/[0.06]"
                  } ${dragFromIdx === idx ? "opacity-45" : ""}`}
                >
                  {/* Drag Grip */}
                  <div
                    title="Drag to reorder"
                    className="p-1 text-white/30 group-hover:text-white/65 cursor-grab active:cursor-grabbing shrink-0"
                  >
                    <GripVertical className="w-4 h-4" />
                  </div>

                  {/* Clickable Artwork + Metadata */}
                  <button
                    onClick={() => handleJump(idx)}
                    className="flex items-center gap-2.5 flex-1 min-w-0 text-left"
                  >
                    <div className="relative w-10 h-10 rounded-lg overflow-hidden bg-[#151821] shrink-0 ring-1 ring-white/10">
                      {t.artwork_hash ? (
                        <img src={`/api/artwork/${t.artwork_hash}`} alt="" className="w-full h-full object-cover" />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Disc3 className="w-5 h-5 text-white/30" />
                        </div>
                      )}
                      {isCurrent && (
                        <div className="absolute inset-0 bg-black/45 flex items-center justify-center">
                          <Play className="w-3.5 h-3.5 text-[var(--accent)] fill-current" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span
                          className={`text-xs font-semibold truncate ${
                            isCurrent ? "text-[var(--accent)]" : "text-white"
                          }`}
                        >
                          {t.title}
                        </span>
                        {isCurrent && (
                          <span className="px-1.5 py-0.5 rounded bg-[var(--accent)]/20 text-[var(--accent)] text-[9px] font-bold uppercase tracking-wider shrink-0">
                            Now
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-white/45 truncate">
                        {t.artist} • {formatTimeMs(t.duration_ms)}
                      </div>
                    </div>
                  </button>

                  {/* Rearrange & Remove Controls */}
                  <div className="flex items-center gap-0.5 shrink-0">
                    {canPlayNext && (
                      <button
                        onClick={() => handleMove(idx, idx < curIdx ? curIdx : curIdx + 1)}
                        title="Play Next"
                        aria-label={`Play ${t.title} Next`}
                        className="p-1.5 rounded-lg text-white/45 hover:text-[var(--accent)] hover:bg-white/[0.08] transition"
                      >
                        <ListStart className="w-3.5 h-3.5" />
                      </button>
                    )}
                    <button
                      disabled={idx === 0}
                      onClick={() => handleMove(idx, idx - 1)}
                      title="Move Up"
                      aria-label={`Move ${t.title} Up`}
                      className="p-1 rounded-lg text-white/45 hover:text-white hover:bg-white/[0.08] disabled:opacity-20 disabled:pointer-events-none transition"
                    >
                      <ChevronUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      disabled={idx === tracks.length - 1}
                      onClick={() => handleMove(idx, idx + 1)}
                      title="Move Down"
                      aria-label={`Move ${t.title} Down`}
                      className="p-1 rounded-lg text-white/45 hover:text-white hover:bg-white/[0.08] disabled:opacity-20 disabled:pointer-events-none transition"
                    >
                      <ChevronDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleRemove(idx)}
                      title="Remove from Queue"
                      aria-label={`Remove ${t.title} from Queue`}
                      className="p-1 rounded-lg text-white/40 hover:text-red-400 hover:bg-white/[0.08] transition"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </div>
  );
};
