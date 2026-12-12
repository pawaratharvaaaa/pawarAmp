import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Disc3,
  FolderPlus,
  Heart,
  ListPlus,
  ListStart,
  MicVocal,
  Play,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  UserRound,
  X,
} from "lucide-react";
import { api, formatTimeMs, isAndroidNative } from "../api";
import type { TrackInfo } from "../types";

interface LibraryViewProps {
  activeTrackId: number | null;
  initialArtist?: string | null;
  initialAlbum?: string | null;
  onClearFilter?: () => void;
  onPlayQueue: (trackIds: number[], startIndex: number) => void;
  onPlayNext: (track: TrackInfo) => void;
  onAddToQueue: (track: TrackInfo) => void;
  onPlayWithLyrics?: (trackIds: number[], startIndex: number) => void;
  onFilterArtist?: (artist: string) => void;
  onToggleFavorite?: (track: TrackInfo) => Promise<void> | void;
  onRemoveTrack?: (track: TrackInfo) => Promise<void> | void;
  onLibraryChanged: () => void;
}

type HoldActionId =
  | "play_now"
  | "play_next"
  | "add_queue"
  | "lyrics"
  | "artist"
  | "favorite"
  | "remove";

interface HoldMenuState {
  track: TrackInfo;
  index: number;
  x: number;
  y: number;
  dragActive: boolean;
  mode: "pinterest" | "dropdown";
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  activeTrackId,
  initialArtist = null,
  initialAlbum = null,
  onClearFilter,
  onPlayQueue,
  onPlayNext,
  onAddToQueue,
  onPlayWithLyrics,
  onFilterArtist,
  onToggleFavorite,
  onRemoveTrack,
  onLibraryChanged,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const [scanning, setScanning] = useState(false);
  const [pressingId, setPressingId] = useState<number | null>(null);
  const [holdMenu, setHoldMenu] = useState<HoldMenuState | null>(null);
  const [hoveredAction, setHoveredAction] = useState<HoldActionId | null>(null);

  const tracksRef = useRef<TrackInfo[]>([]);
  const holdTimerRef = useRef<number | null>(null);
  const pointerOriginRef = useRef<{ x: number; y: number; trackId: number } | null>(null);
  const lastPointerTypeRef = useRef<string>("mouse");
  const suppressClickIdRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef<number>(0);
  const hoveredActionRef = useRef<HoldActionId | null>(null);
  const holdMenuRef = useRef<HoldMenuState | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const [dropdownPos, setDropdownPos] = useState<{ left: number; top: number } | null>(null);

  tracksRef.current = tracks;
  holdMenuRef.current = holdMenu;
  hoveredActionRef.current = hoveredAction;

  const cancelHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
    pointerOriginRef.current = null;
    setPressingId(null);
  };

  const closeHoldMenu = () => {
    setHoldMenu(null);
    setHoveredAction(null);
    setDropdownPos(null);
  };

  const openHoldMenu = (
    targetTrack: TrackInfo,
    index: number,
    x: number,
    y: number,
    dragActive: boolean,
    mode: "pinterest" | "dropdown",
  ) => {
    suppressClickIdRef.current = targetTrack.id;
    suppressClickUntilRef.current = Date.now() + (mode === "pinterest" ? 700 : 180);
    setPressingId(null);
    setHoveredAction(null);
    if (mode === "dropdown") {
      setDropdownPos({
        left: Math.max(12, Math.min(x, window.innerWidth - 300)),
        top: Math.max(12, Math.min(y + 6, window.innerHeight - 360)),
      });
    } else {
      setDropdownPos(null);
    }
    setHoldMenu({ track: targetTrack, index, x, y, dragActive, mode });
  };

  useLayoutEffect(() => {
    if (!holdMenu || holdMenu.mode !== "dropdown" || !dropdownRef.current) return;
    const rect = dropdownRef.current.getBoundingClientRect();
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let nextLeft = holdMenu.x;
    let nextTop = holdMenu.y + 6;
    if (nextLeft + rect.width > vw - pad) {
      nextLeft = Math.max(pad, holdMenu.x - rect.width);
    }
    if (nextLeft < pad) nextLeft = pad;
    if (nextTop + rect.height > vh - pad) {
      const above = holdMenu.y - rect.height - 6;
      nextTop = above >= pad ? above : Math.max(pad, vh - rect.height - pad);
    }
    if (nextTop < pad) nextTop = pad;
    setDropdownPos({ left: Math.round(nextLeft), top: Math.round(nextTop) });
  }, [holdMenu]);

  const executeHoldAction = async (
    action: HoldActionId,
    targetTrack: TrackInfo,
    targetIndex: number,
  ) => {
    closeHoldMenu();
    const list = tracksRef.current;
    const resolvedIndex = Math.max(
      0,
      list.findIndex((item) => item.id === targetTrack.id),
    );
    const queueIds = list.map((item) => item.id);
    const playIdx = resolvedIndex >= 0 ? resolvedIndex : targetIndex;

    switch (action) {
      case "play_now":
        if (queueIds.length) onPlayQueue(queueIds, playIdx);
        break;
      case "play_next":
        onPlayNext(targetTrack);
        break;
      case "add_queue":
        onAddToQueue(targetTrack);
        break;
      case "lyrics":
        if (queueIds.length) {
          if (onPlayWithLyrics) {
            onPlayWithLyrics(queueIds, playIdx);
          } else {
            onPlayQueue(queueIds, playIdx);
          }
        }
        break;
      case "artist":
        if (onFilterArtist && targetTrack.artist) {
          onFilterArtist(targetTrack.artist);
        }
        break;
      case "favorite":
        if (onToggleFavorite) {
          const nextRating = (targetTrack.rating ?? 0) >= 5 ? 0 : 5;
          setTracks((prev) =>
            prev.map((item) =>
              item.id === targetTrack.id ? { ...item, rating: nextRating } : item,
            ),
          );
          await onToggleFavorite(targetTrack);
        }
        break;
      case "remove":
        if (onRemoveTrack) {
          setTracks((prev) => prev.filter((item) => item.id !== targetTrack.id));
          await onRemoveTrack(targetTrack);
        }
        break;
    }
  };

  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      const origin = pointerOriginRef.current;
      if (origin && holdTimerRef.current !== null) {
        const dx = e.clientX - origin.x;
        const dy = e.clientY - origin.y;
        if (Math.hypot(dx, dy) > 10) {
          cancelHoldTimer();
        }
      }

      const menu = holdMenuRef.current;
      if (menu && menu.dragActive) {
        const hit = document
          .elementFromPoint(e.clientX, e.clientY)
          ?.closest("[data-hold-action]") as HTMLElement | null;
        const actionId = (hit?.dataset.holdAction as HoldActionId | undefined) ?? null;
        if (actionId !== hoveredActionRef.current) {
          hoveredActionRef.current = actionId;
          setHoveredAction(actionId);
          if (actionId) {
            try {
              navigator.vibrate?.(8);
            } catch {
              // Haptic feedback unsupported in this browser context.
            }
          }
        }
      }
    };

    const handlePointerUpOrCancel = () => {
      cancelHoldTimer();
      const menu = holdMenuRef.current;
      if (menu && menu.dragActive) {
        const picked = hoveredActionRef.current;
        suppressClickUntilRef.current = Date.now() + 450;
        if (picked) {
          void executeHoldAction(picked, menu.track, menu.index);
        } else {
          setHoldMenu((prev) => (prev ? { ...prev, dragActive: false } : null));
          setHoveredAction(null);
        }
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (holdMenuRef.current?.dragActive) {
        e.preventDefault();
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && holdMenuRef.current) {
        closeHoldMenu();
      }
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    window.addEventListener("pointerup", handlePointerUpOrCancel);
    window.addEventListener("pointercancel", handlePointerUpOrCancel);
    window.addEventListener("touchmove", handleTouchMove, { passive: false });
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      cancelHoldTimer();
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUpOrCancel);
      window.removeEventListener("pointercancel", handlePointerUpOrCancel);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("keydown", handleKeyDown);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadTracks = async () => {
    if (searchQuery.trim()) {
      setTracks(await api.listTracks({ q: searchQuery }));
    } else if (initialArtist) {
      setTracks(await api.listTracks({ artist: initialArtist }));
    } else if (initialAlbum) {
      setTracks(await api.listTracks({ album: initialAlbum }));
    } else {
      setTracks(await api.listTracks({ sort_by: "title" }));
    }
  };

  useEffect(() => {
    loadTracks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchQuery, initialArtist, initialAlbum]);

  const handlePickFolder = async () => {
    setScanning(true);
    try {
      const res = await api.pickLocalFolder();
      if (!res.cancelled) {
        await loadTracks();
        onLibraryChanged();
      }
    } finally {
      setScanning(false);
    }
  };

  const handleRescan = async () => {
    setScanning(true);
    try {
      await api.rescanAll();
      await loadTracks();
      onLibraryChanged();
    } finally {
      setScanning(false);
    }
  };

  const handleDropFiles = async (e: React.DragEvent) => {
    e.preventDefault();
    const files = Array.from(e.dataTransfer.files || []);
    if (!files.length) return;
    setScanning(true);
    try {
      await api.importFiles(files);
      await loadTracks();
      onLibraryChanged();
    } finally {
      setScanning(false);
    }
  };

  const playFromGrid = (index: number) => {
    if (!tracks.length) return;
    onPlayQueue(
      tracks.map((t) => t.id),
      index,
    );
  };

  return (
    <div
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDropFiles}
      className="flex flex-col h-full w-full px-5 sm:px-8 pt-4 pb-2 overflow-hidden"
    >
      {/* Minimal Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 pb-4">
        <div className="relative flex-1 min-w-[180px] max-w-md">
          <Search className="w-3.5 h-3.5 text-white/40 absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search songs, artists, albums..."
            className="w-full pl-9 pr-3.5 py-2 rounded-full bg-white/[0.05] border border-white/[0.08] text-xs text-white placeholder:text-white/35 focus:outline-none focus:border-[var(--accent)]/60 transition-colors"
          />
        </div>

        <div className="flex items-center gap-1.5">
          {(initialArtist || initialAlbum) && (
            <button
              onClick={onClearFilter}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.08] text-white text-xs font-medium hover:bg-white/[0.14] transition"
            >
              <span className="truncate max-w-[120px]">{initialArtist || initialAlbum}</span>
              <X className="w-3 h-3 text-white/60" />
            </button>
          )}

          <button
            onClick={handlePickFolder}
            disabled={scanning}
            className="flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold hover:brightness-110 disabled:opacity-60 transition"
          >
            <FolderPlus className="w-3.5 h-3.5" />
            <span>{scanning ? "Scanning…" : "Add Folder"}</span>
          </button>

          <label className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/[0.06] hover:bg-white/[0.12] text-white/85 text-xs font-medium border border-white/[0.08] cursor-pointer transition">
            <Upload className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Import</span>
            <input
              type="file"
              multiple
              accept=".flac,.wav,.alac,.mp3,.m4a,.ogg,.opus,.aiff,.wv,.ape,.dsf,.dff,.lrc,.elrc,.txt"
              className="hidden"
              onChange={async (e) => {
                const fl = Array.from(e.target.files || []);
                if (!fl.length) return;
                setScanning(true);
                try {
                  await api.importFiles(fl);
                  await loadTracks();
                  onLibraryChanged();
                } finally {
                  setScanning(false);
                }
              }}
            />
          </label>

          <button
            onClick={handleRescan}
            disabled={scanning}
            aria-label="Rescan Library"
            title="Rescan Folders"
            className="p-2 rounded-full text-white/60 hover:text-white hover:bg-white/[0.08] transition"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* All Songs Album-Art Grid */}
      <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-24">
        {tracks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <FolderPlus className="w-12 h-12 text-[var(--accent)]/80 mb-3" />
            <div className="text-sm font-bold text-white mb-1">
              {searchQuery ? "No Matching Songs" : "Your Local Library Is Empty"}
            </div>
            <p className="text-xs text-white/50 max-w-sm mb-4">
              Select a local music folder or drag &amp; drop FLAC, WAV, ALAC, DSD, MP3, and .lrc files directly here.
            </p>
            {!searchQuery && (
              <button
                onClick={handlePickFolder}
                className="px-4 py-2 rounded-full bg-[var(--accent)] text-[#0C0D11] text-xs font-bold hover:brightness-110"
              >
                Select Local Music Folder
              </button>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3.5 sm:gap-4">
            {tracks.map((t, idx) => {
              const active = t.id === activeTrackId;
              const pressing = pressingId === t.id;
              return (
                <div
                  key={t.id}
                  role="button"
                  tabIndex={0}
                  style={{ WebkitTouchCallout: "none", touchAction: "pan-y" }}
                  onPointerDown={(e) => {
                    const ptrType = e.pointerType || "mouse";
                    lastPointerTypeRef.current = ptrType;
                    if (ptrType === "mouse") {
                      if (e.button !== 0) return;
                      cancelHoldTimer();
                      return;
                    }
                    cancelHoldTimer();
                    pointerOriginRef.current = { x: e.clientX, y: e.clientY, trackId: t.id };
                    setPressingId(t.id);
                    const startX = e.clientX;
                    const startY = e.clientY;
                    holdTimerRef.current = window.setTimeout(() => {
                      holdTimerRef.current = null;
                      pointerOriginRef.current = null;
                      try {
                        navigator.vibrate?.(18);
                      } catch {
                        // Haptic vibration optional.
                      }
                      openHoldMenu(t, idx, startX, startY, true, "pinterest");
                    }, 360);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    cancelHoldTimer();
                    const mode =
                      !isAndroidNative() && lastPointerTypeRef.current === "mouse"
                        ? "dropdown"
                        : "pinterest";
                    openHoldMenu(t, idx, e.clientX, e.clientY, false, mode);
                  }}
                  onClick={(e) => {
                    if (
                      (suppressClickIdRef.current === t.id &&
                        Date.now() < suppressClickUntilRef.current) ||
                      Date.now() < suppressClickUntilRef.current ||
                      holdMenuRef.current
                    ) {
                      suppressClickIdRef.current = null;
                      return;
                    }
                    if (!isAndroidNative() && lastPointerTypeRef.current === "mouse") {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const hasCoords = e.clientX > 0 || e.clientY > 0;
                      const ax = hasCoords ? e.clientX : rect.left + rect.width * 0.5;
                      const ay = hasCoords ? e.clientY : rect.bottom - 8;
                      openHoldMenu(t, idx, ax, ay, false, "dropdown");
                      return;
                    }
                    playFromGrid(idx);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      playFromGrid(idx);
                    }
                  }}
                  className={`group flex flex-col text-left focus:outline-none cursor-pointer select-none transition-transform duration-200 ${
                    pressing ? "scale-[0.95]" : ""
                  }`}
                >
                  <div
                    className={`relative w-full aspect-square rounded-2xl overflow-hidden bg-[#13161E] transition-all duration-300 ${
                      active
                        ? "ring-2 ring-[var(--accent)] shadow-[0_14px_34px_rgba(0,0,0,0.65)]"
                        : "ring-1 ring-white/[0.08] shadow-[0_10px_28px_rgba(0,0,0,0.5)] group-hover:ring-white/25"
                    }`}
                  >
                    {t.artwork_hash ? (
                      <img
                        src={`/api/artwork/${t.artwork_hash}`}
                        alt={t.title}
                        loading="lazy"
                        draggable={false}
                        className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.04] pointer-events-none select-none"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-white/[0.05] to-transparent">
                        <Disc3 className={`w-11 h-11 stroke-[1.2] ${active ? "text-[var(--accent)]" : "text-white/25"}`} />
                      </div>
                    )}

                    {/* Active Now-Playing Badge Only (no corner hover/action buttons on cards) */}
                    {active && (
                      <>
                        <div className="absolute inset-0 bg-gradient-to-t from-black/60 via-transparent to-transparent pointer-events-none" />
                        <div className="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-lg bg-[var(--accent)] text-[#0C0D11] pointer-events-none">
                          <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                        </div>
                      </>
                    )}
                  </div>

                  <div className="pt-2 px-0.5 min-w-0 w-full">
                    <div className={`text-xs sm:text-[13px] font-semibold truncate ${active ? "text-[var(--accent)]" : "text-white/95"}`}>
                      {t.title}
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-white/45 mt-0.5">
                      <span className="truncate">{t.artist}</span>
                      <span className="tabular-nums shrink-0 text-[10px] text-white/35">
                        {formatTimeMs(t.duration_ms)}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Song Options Menu: Anchored PC Left/Right-Click Dropdown OR Touch Pinterest Hold Modal */}
      {holdMenu &&
        createPortal(
          (() => {
            const isFav = (holdMenu.track.rating ?? 0) >= 5;
            const actionItems = [
              {
                id: "play_now" as const,
                label: "Play Now",
                gridLabel: "Play Now",
                icon: Play,
                activeTone: "bg-[var(--accent)] text-[#0C0D11] border-[var(--accent)]",
                filled: true,
              },
              {
                id: "play_next" as const,
                label: "Play Next",
                gridLabel: "Play Next",
                icon: ListStart,
                activeTone: "bg-[var(--accent)] text-[#0C0D11] border-[var(--accent)]",
                filled: false,
              },
              {
                id: "add_queue" as const,
                label: "Add to Queue",
                gridLabel: "Add Queue",
                icon: ListPlus,
                activeTone: "bg-[var(--accent)] text-[#0C0D11] border-[var(--accent)]",
                filled: false,
              },
              {
                id: "lyrics" as const,
                label: "Synced Lyrics",
                gridLabel: "Lyrics",
                icon: MicVocal,
                activeTone: "bg-[var(--accent)] text-[#0C0D11] border-[var(--accent)]",
                filled: false,
              },
              {
                id: "artist" as const,
                label: "More by Artist",
                gridLabel: "Artist",
                icon: UserRound,
                activeTone: "bg-[var(--accent)] text-[#0C0D11] border-[var(--accent)]",
                filled: false,
              },
              {
                id: "favorite" as const,
                label: isFav ? "Favorited" : "Favorite",
                gridLabel: isFav ? "Favorited" : "Favorite",
                icon: Heart,
                activeTone: "bg-rose-500 text-white border-rose-400",
                filled: isFav,
              },
            ];

            if (holdMenu.mode === "dropdown") {
              return (
                <div
                  onClick={() => closeHoldMenu()}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    closeHoldMenu();
                  }}
                  className="fixed inset-0 z-[100] bg-black/25 select-none"
                  role="dialog"
                  aria-modal="true"
                  aria-label={`Song options for ${holdMenu.track.title}`}
                >
                  <div
                    ref={dropdownRef}
                    onClick={(e) => e.stopPropagation()}
                    style={{
                      left: dropdownPos?.left ?? holdMenu.x,
                      top: dropdownPos?.top ?? holdMenu.y + 6,
                      maxHeight: "calc(100vh - 24px)",
                    }}
                    className="fixed w-72 rounded-2xl bg-[#12151E]/95 backdrop-blur-2xl border border-white/15 shadow-[0_22px_56px_rgba(0,0,0,0.78)] p-1.5 overflow-y-auto"
                  >
                    {/* Compact Track Header */}
                    <div className="flex items-center gap-2.5 px-2.5 py-2 mb-1 border-b border-white/10">
                      <div className="w-9 h-9 rounded-lg overflow-hidden bg-black/40 ring-1 ring-white/15 shrink-0">
                        {holdMenu.track.artwork_hash ? (
                          <img
                            src={`/api/artwork/${holdMenu.track.artwork_hash}`}
                            alt={holdMenu.track.title}
                            draggable={false}
                            className="w-full h-full object-cover pointer-events-none"
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center">
                            <Disc3 className="w-4 h-4 text-white/35" />
                          </div>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-bold text-white truncate">
                          {holdMenu.track.title}
                        </div>
                        <div className="text-[11px] text-white/55 truncate">
                          {holdMenu.track.artist} · {formatTimeMs(holdMenu.track.duration_ms)}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={closeHoldMenu}
                        aria-label="Close song options"
                        className="p-1 rounded-full text-white/45 hover:text-white hover:bg-white/10 transition shrink-0"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    {/* Dropdown Action Rows */}
                    <div className="space-y-0.5">
                      {actionItems.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            data-hold-action={item.id}
                            onClick={() =>
                              void executeHoldAction(item.id, holdMenu.track, holdMenu.index)
                            }
                            className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-xl text-xs font-medium text-left transition ${
                              item.id === "favorite" && isFav
                                ? "text-rose-300 hover:bg-rose-500/15"
                                : "text-white/90 hover:bg-white/[0.1] hover:text-white"
                            }`}
                          >
                            <Icon
                              className={`w-3.5 h-3.5 shrink-0 ${
                                item.id === "play_now"
                                  ? "text-[var(--accent)] fill-current"
                                  : item.id === "favorite" && isFav
                                    ? "text-rose-400 fill-current"
                                    : "text-white/65"
                              }`}
                            />
                            <span className="truncate flex-1">{item.label}</span>
                          </button>
                        );
                      })}
                    </div>

                    {/* Remove from App Library (keeps file on device) */}
                    {onRemoveTrack && (
                      <div className="mt-1 pt-1 border-t border-white/10">
                        <button
                          type="button"
                          data-hold-action="remove"
                          onClick={() =>
                            void executeHoldAction("remove", holdMenu.track, holdMenu.index)
                          }
                          className="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl text-xs font-medium text-rose-300 hover:bg-rose-500/15 hover:text-rose-200 transition text-left"
                        >
                          <span className="flex items-center gap-2.5 min-w-0">
                            <Trash2 className="w-3.5 h-3.5 shrink-0" />
                            <span className="truncate">Remove from App Library</span>
                          </span>
                          <span className="text-[10px] text-rose-200/55 shrink-0">Keeps file</span>
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            }

            return (
              <div
                onClick={() => closeHoldMenu()}
                className="fixed inset-0 z-[100] flex items-center justify-center p-4 sm:p-6 bg-[#07080C]/75 backdrop-blur-xl select-none touch-none transition-opacity duration-150"
                role="dialog"
                aria-modal="true"
                aria-label={`Song options for ${holdMenu.track.title}`}
              >
                {/* Ambient Origin Ripple while drag-selecting */}
                {holdMenu.dragActive && (
                  <div
                    className="fixed w-12 h-12 -ml-6 -mt-6 rounded-full border border-white/35 bg-white/10 pointer-events-none animate-ping opacity-40"
                    style={{ left: holdMenu.x, top: holdMenu.y }}
                  />
                )}

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="relative w-full max-w-[360px] rounded-3xl bg-[#12151E]/90 border border-white/15 shadow-[0_24px_70px_rgba(0,0,0,0.75)] p-4 overflow-hidden"
                >
                  {/* Dynamic Artwork Glow */}
                  <div
                    className="absolute -top-20 -left-16 w-56 h-56 rounded-full blur-3xl opacity-35 pointer-events-none"
                    style={{ backgroundColor: holdMenu.track.dominant_color || "var(--accent)" }}
                  />

                  {/* Lifted Song Preview Header */}
                  <div className="relative flex items-center gap-3.5 pb-3.5 border-b border-white/10">
                    <div className="w-16 h-16 rounded-2xl overflow-hidden bg-black/40 ring-1 ring-white/15 shadow-lg shrink-0">
                      {holdMenu.track.artwork_hash ? (
                        <img
                          src={`/api/artwork/${holdMenu.track.artwork_hash}`}
                          alt={holdMenu.track.title}
                          draggable={false}
                          className="w-full h-full object-cover pointer-events-none"
                        />
                      ) : (
                        <div className="w-full h-full flex items-center justify-center">
                          <Disc3 className="w-7 h-7 text-white/35" />
                        </div>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-bold text-white truncate">
                        {holdMenu.track.title}
                      </div>
                      <div className="text-xs text-white/65 truncate mt-0.5">
                        {holdMenu.track.artist}
                        {holdMenu.track.album ? ` · ${holdMenu.track.album}` : ""}
                      </div>
                      <div className="text-[10px] text-white/45 mt-1 tracking-wide uppercase">
                        {(holdMenu.track.codec || "AUDIO").toUpperCase()} ·{" "}
                        {Math.round((holdMenu.track.sample_rate || 44100) / 1000)}kHz ·{" "}
                        {formatTimeMs(holdMenu.track.duration_ms)}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={closeHoldMenu}
                      aria-label="Close song options"
                      className="p-1.5 rounded-full text-white/55 hover:text-white hover:bg-white/10 transition self-start"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="relative text-[11px] text-white/50 text-center py-2.5">
                    {holdMenu.dragActive
                      ? "Slide onto a choice and release — or lift finger to tap"
                      : "Choose what you want to do with this song"}
                  </div>

                  {/* Multiple Choice Frosted Pills Grid */}
                  <div className="relative grid grid-cols-3 gap-2.5">
                    {actionItems.map((item) => {
                      const Icon = item.icon;
                      const isHot = hoveredAction === item.id;
                      const showFilled = item.filled;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          data-hold-action={item.id}
                          onClick={() =>
                            void executeHoldAction(item.id, holdMenu.track, holdMenu.index)
                          }
                          className={`flex flex-col items-center justify-center gap-1.5 py-3 px-2 rounded-2xl border text-[11px] font-semibold transition-all duration-150 ${
                            isHot
                              ? `${item.activeTone} scale-[1.06] shadow-[0_10px_24px_rgba(0,0,0,0.45)]`
                              : item.id === "favorite" && isFav
                                ? "bg-rose-500/15 border-rose-400/35 text-rose-200 hover:bg-rose-500/25 hover:scale-[1.03]"
                                : "bg-white/[0.06] border-white/[0.09] text-white/90 hover:bg-white/[0.14] hover:border-white/25 hover:scale-[1.03]"
                          }`}
                        >
                          <Icon
                            className={`w-4 h-4 ${
                              showFilled ? "fill-current" : ""
                            }`}
                          />
                          <span className="truncate max-w-full">{item.gridLabel}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Non-destructive Remove Option (hidden inside Tap & Hold menu) */}
                  {onRemoveTrack && (
                    <div className="relative mt-3 pt-3 border-t border-white/10">
                      <button
                        type="button"
                        data-hold-action="remove"
                        onClick={() =>
                          void executeHoldAction("remove", holdMenu.track, holdMenu.index)
                        }
                        className={`w-full flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-2xl border text-left transition-all duration-150 ${
                          hoveredAction === "remove"
                            ? "bg-rose-500 text-white border-rose-300 scale-[1.02] shadow-[0_10px_26px_rgba(244,63,94,0.35)]"
                            : "bg-rose-500/10 border-rose-400/25 text-rose-200 hover:bg-rose-500/20 hover:border-rose-400/45"
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          <Trash2 className="w-4 h-4 shrink-0" />
                          <span className="text-xs font-semibold truncate">
                            Remove from App Library
                          </span>
                        </div>
                        <span
                          className={`text-[10px] shrink-0 ${
                            hoveredAction === "remove" ? "text-white/90" : "text-rose-200/65"
                          }`}
                        >
                          Keeps file
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })(),
          document.body,
        )}
    </div>
  );
};
