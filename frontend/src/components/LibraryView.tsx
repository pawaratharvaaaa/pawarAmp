import React, { useEffect, useState } from "react";
import { Disc3, FolderPlus, ListPlus, ListStart, Play, RefreshCw, Search, Trash2, Upload, X } from "lucide-react";
import { api, formatTimeMs } from "../api";
import type { TrackInfo } from "../types";

interface LibraryViewProps {
  activeTrackId: number | null;
  initialArtist?: string | null;
  initialAlbum?: string | null;
  onClearFilter?: () => void;
  onPlayQueue: (trackIds: number[], startIndex: number) => void;
  onPlayNext: (track: TrackInfo) => void;
  onAddToQueue: (track: TrackInfo) => void;
  onRemoveTrack?: (track: TrackInfo) => Promise<void> | void;
  onLibraryChanged: () => void;
}

export const LibraryView: React.FC<LibraryViewProps> = ({
  activeTrackId,
  initialArtist = null,
  initialAlbum = null,
  onClearFilter,
  onPlayQueue,
  onPlayNext,
  onAddToQueue,
  onRemoveTrack,
  onLibraryChanged,
}) => {
  const [searchQuery, setSearchQuery] = useState("");
  const [tracks, setTracks] = useState<TrackInfo[]>([]);
  const [scanning, setScanning] = useState(false);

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
              return (
                <div
                  key={t.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => playFromGrid(idx)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      playFromGrid(idx);
                    }
                  }}
                  className="group flex flex-col text-left focus:outline-none cursor-pointer"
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
                        className="w-full h-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.05]"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-white/[0.05] to-transparent">
                        <Disc3 className={`w-11 h-11 stroke-[1.2] ${active ? "text-[var(--accent)]" : "text-white/25"}`} />
                      </div>
                    )}

                    {/* Play Next, Add to Queue & Remove from App Library Pill */}
                    <div className="absolute top-2 right-2 z-10 flex items-center gap-1 rounded-full bg-black/70 backdrop-blur-md border border-white/10 p-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100 transition-opacity duration-200">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onPlayNext(t);
                        }}
                        title="Play Next"
                        aria-label={`Play ${t.title} Next`}
                        className="p-1.5 rounded-full text-white/85 hover:text-[var(--accent)] hover:bg-white/10 transition"
                      >
                        <ListStart className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAddToQueue(t);
                        }}
                        title="Add to Queue"
                        aria-label={`Add ${t.title} to Queue`}
                        className="p-1.5 rounded-full text-white/85 hover:text-[var(--accent)] hover:bg-white/10 transition"
                      >
                        <ListPlus className="w-3.5 h-3.5" />
                      </button>
                      {onRemoveTrack && (
                        <button
                          type="button"
                          onClick={async (e) => {
                            e.stopPropagation();
                            setTracks((prev) => prev.filter((item) => item.id !== t.id));
                            await onRemoveTrack(t);
                          }}
                          title="Remove from App Library (keeps file on device)"
                          aria-label={`Remove ${t.title} from App Library`}
                          className="p-1.5 rounded-full text-white/75 hover:text-rose-400 hover:bg-rose-500/15 transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Subtle Play Hover / Active Indicator */}
                    <div
                      className={`absolute inset-0 bg-gradient-to-t from-black/70 via-transparent to-transparent transition-opacity duration-200 pointer-events-none ${
                        active ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                      }`}
                    />
                    <div
                      className={`absolute bottom-2.5 right-2.5 w-8 h-8 rounded-full flex items-center justify-center shadow-lg transition-all duration-200 pointer-events-none ${
                        active
                          ? "bg-[var(--accent)] text-[#0C0D11] opacity-100 scale-100"
                          : "bg-black/75 text-white opacity-0 scale-90 group-hover:opacity-100 group-hover:scale-100"
                      }`}
                    >
                      <Play className="w-3.5 h-3.5 fill-current ml-0.5" />
                    </div>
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
    </div>
  );
};
