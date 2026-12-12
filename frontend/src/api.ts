import type {
  AudioDeviceInfo,
  AlbumSummary,
  ArtistSummary,
  DspConfig,
  EqPreset,
  FolderSummary,
  FrequencyResponse,
  GenreSummary,
  LyricsDocument,
  OutputConfig,
  PlaybackTelemetry,
  PlaylistSummary,
  QueueState,
  RepeatMode,
  ShuffleMode,
  TrackInfo,
} from "./types";

export interface AetherAndroidBridge {
  callAsync(requestId: string, method: string, path: string, bodyJson: string): void;
}

declare global {
  interface Window {
    AetherAndroid?: AetherAndroidBridge;
    __aetherResolve?: (requestId: string, ok: boolean, jsonPayload: string) => void;
    __aetherOnTelemetry?: (tel: PlaybackTelemetry) => void;
    __aetherOnLibraryChanged?: () => void;
    __aetherHandleBack?: () => boolean;
  }
}

export function isAndroidNative(): boolean {
  return typeof window !== "undefined" && Boolean(window.AetherAndroid);
}

const pendingAndroidCalls = new Map<string, { resolve: (val: unknown) => void; reject: (err: Error) => void }>();
let androidReqCounter = 0;

if (typeof window !== "undefined") {
  window.__aetherResolve = (requestId: string, ok: boolean, jsonPayload: string) => {
    const entry = pendingAndroidCalls.get(requestId);
    if (!entry) return;
    pendingAndroidCalls.delete(requestId);
    if (ok) {
      try {
        entry.resolve(jsonPayload ? JSON.parse(jsonPayload) : {});
      } catch {
        entry.resolve({});
      }
    } else {
      entry.reject(new Error(jsonPayload || "Android bridge error"));
    }
  };
}

function callAndroidBridge<T>(method: string, url: string, body?: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (!window.AetherAndroid) {
      reject(new Error("Android bridge unavailable"));
      return;
    }
    const id = `req_${++androidReqCounter}`;
    pendingAndroidCalls.set(id, { resolve: resolve as (v: unknown) => void, reject });
    try {
      window.AetherAndroid.callAsync(id, method, url, body ?? "");
    } catch (e) {
      pendingAndroidCalls.delete(id);
      reject(e instanceof Error ? e : new Error(String(e)));
    }
  });
}

function arrayBufferToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let binary = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

async function reqJson<T>(url: string, options?: RequestInit): Promise<T> {
  if (isAndroidNative()) {
    const method = (options?.method || "GET").toUpperCase();
    const bodyStr = typeof options?.body === "string" ? options.body : "";
    return callAndroidBridge<T>(method, url, bodyStr);
  }
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(options?.headers || {}) },
    ...options,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(text || `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const api = {
  pickLocalFolder: () =>
    reqJson<{ cancelled: boolean; folder_path: string | null; scan_result?: Record<string, unknown> }>(
      "/api/library/pick-folder",
      { method: "POST" },
    ),
  scanFolder: (folder_path: string) =>
    reqJson<Record<string, unknown>>("/api/library/scan", {
      method: "POST",
      body: JSON.stringify({ folder_path }),
    }),
  rescanAll: () => reqJson<{ roots: number }>("/api/library/rescan-all", { method: "POST" }),
  listRoots: () => reqJson<{ id: number; path: string; display_name: string }[]>("/api/library/roots"),
  removeRoot: (id: number) => reqJson<{ status: string }>(`/api/library/roots/${id}`, { method: "DELETE" }),
  importFiles: async (files: File[]) => {
    if (isAndroidNative()) {
      const CHUNK_BYTES = 384 * 1024;
      for (const f of files) {
        const buf = await f.arrayBuffer();
        const name = f.name || "track.bin";
        await callAndroidBridge("POST", "/api/library/import-begin", JSON.stringify({ filename: name }));
        for (let off = 0; off < buf.byteLength; off += CHUNK_BYTES) {
          const slice = buf.slice(off, off + CHUNK_BYTES);
          await callAndroidBridge(
            "POST",
            "/api/library/import-chunk",
            JSON.stringify({ filename: name, base64: arrayBufferToBase64(slice) }),
          );
        }
      }
      return callAndroidBridge<Record<string, unknown>>("POST", "/api/library/import-commit", "{}");
    }
    const fd = new FormData();
    files.forEach((f) => fd.append("files", f));
    const res = await fetch("/api/library/import-files", { method: "POST", body: fd });
    if (!res.ok) throw new Error(await res.text());
    return res.json();
  },

  listFolders: () => reqJson<FolderSummary[]>("/api/library/folders"),
  listAlbums: () => reqJson<AlbumSummary[]>("/api/library/albums"),
  listArtists: () => reqJson<ArtistSummary[]>("/api/library/artists"),
  listGenres: () => reqJson<GenreSummary[]>("/api/library/genres"),
  listTracks: (params?: { folder_id?: number; album?: string; artist?: string; genre?: string; sort_by?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.folder_id !== undefined) sp.set("folder_id", String(params.folder_id));
    if (params?.album !== undefined) sp.set("album", params.album);
    if (params?.artist !== undefined) sp.set("artist", params.artist);
    if (params?.genre !== undefined) sp.set("genre", params.genre);
    if (params?.sort_by) sp.set("sort_by", params.sort_by);
    if (params?.q) sp.set("q", params.q);
    return reqJson<TrackInfo[]>(`/api/library/tracks?${sp.toString()}`);
  },
  getTrack: (id: number) => reqJson<TrackInfo>(`/api/tracks/${id}`),
  removeTrackFromLibrary: (id: number) =>
    reqJson<{ status: string; track_id: number }>(`/api/tracks/${id}`, { method: "DELETE" }),
  restoreRemovedTracks: () =>
    reqJson<{ restored: number }>("/api/library/restore-removed", { method: "POST" }),
  getWaveform: (id: number) => reqJson<{ track_id: number; peaks: number[] }>(`/api/tracks/${id}/waveform`),
  setRating: (id: number, rating: number) =>
    reqJson<{ track_id: number; rating: number }>(`/api/tracks/${id}/rating`, {
      method: "POST",
      body: JSON.stringify({ rating }),
    }),

  listPlaylists: () => reqJson<PlaylistSummary[]>("/api/playlists"),
  createPlaylist: (name: string) =>
    reqJson<PlaylistSummary>("/api/playlists", { method: "POST", body: JSON.stringify({ name }) }),
  getPlaylistTracks: (id: number) => reqJson<TrackInfo[]>(`/api/playlists/${id}/tracks`),
  addToPlaylist: (playlistId: number, trackId: number) =>
    reqJson<{ status: string }>(`/api/playlists/${playlistId}/tracks`, {
      method: "POST",
      body: JSON.stringify({ track_id: trackId }),
    }),

  getTelemetry: () => reqJson<PlaybackTelemetry>("/api/player/telemetry"),
  playQueue: (track_ids: number[], start_index = 0) =>
    reqJson<PlaybackTelemetry>("/api/player/play-queue", {
      method: "POST",
      body: JSON.stringify({ track_ids, start_index }),
    }),
  getQueue: () => reqJson<QueueState>("/api/player/queue"),
  playNext: (track_id: number) =>
    reqJson<QueueState>("/api/player/queue/play-next", {
      method: "POST",
      body: JSON.stringify({ track_id }),
    }),
  addToQueue: (track_id: number) =>
    reqJson<QueueState>("/api/player/queue/add", {
      method: "POST",
      body: JSON.stringify({ track_id }),
    }),
  reorderQueue: (from_index: number, to_index: number) =>
    reqJson<QueueState>("/api/player/queue/reorder", {
      method: "POST",
      body: JSON.stringify({ from_index, to_index }),
    }),
  jumpQueueIndex: (index: number) =>
    reqJson<QueueState>("/api/player/queue/jump", {
      method: "POST",
      body: JSON.stringify({ index }),
    }),
  removeQueueIndex: (index: number) =>
    reqJson<QueueState>(`/api/player/queue/${index}`, {
      method: "DELETE",
    }),
  clearUpcomingQueue: () =>
    reqJson<QueueState>("/api/player/queue/clear", {
      method: "POST",
    }),
  transport: (
    action: "play" | "pause" | "toggle" | "next" | "prev" | "prev-force" | "next-category" | "prev-category",
  ) =>
    reqJson<PlaybackTelemetry>(
      action === "prev-force" ? "/api/player/prev?force=true" : `/api/player/${action}`,
      { method: "POST" },
    ),
  seekMs: (position_ms: number) =>
    reqJson<PlaybackTelemetry>("/api/player/seek", {
      method: "POST",
      body: JSON.stringify({ position_ms }),
    }),
  setVolume: (volume: number) =>
    reqJson<PlaybackTelemetry>("/api/player/volume", {
      method: "POST",
      body: JSON.stringify({ volume }),
    }),
  setModes: (modes: { repeat_mode?: RepeatMode; shuffle_mode?: ShuffleMode }) =>
    reqJson<PlaybackTelemetry>("/api/player/modes", {
      method: "POST",
      body: JSON.stringify(modes),
    }),

  getDspConfig: () => reqJson<{ config: DspConfig; response: FrequencyResponse }>("/api/dsp/config"),
  updateDspConfig: (cfg: DspConfig) =>
    reqJson<{ config: DspConfig; response: FrequencyResponse }>("/api/dsp/config", {
      method: "PUT",
      body: JSON.stringify(cfg),
    }),
  switchBandCount: (count: number) =>
    reqJson<{ config: DspConfig; response: FrequencyResponse }>(`/api/dsp/band-count/${count}`, { method: "POST" }),
  listPresets: () => reqJson<EqPreset[]>("/api/dsp/presets"),
  savePreset: (preset: EqPreset) =>
    reqJson<EqPreset>("/api/dsp/presets", { method: "POST", body: JSON.stringify(preset) }),
  deletePreset: (name: string) => reqJson<{ status: string }>(`/api/dsp/presets/${encodeURIComponent(name)}`, { method: "DELETE" }),
  bindDevicePreset: (device_id: string, device_name: string, preset_name: string) =>
    reqJson<{ status: string }>("/api/dsp/bind-device", {
      method: "POST",
      body: JSON.stringify({ device_id, device_name, preset_name }),
    }),

  getAudioDevices: () => reqJson<{ devices: AudioDeviceInfo[]; output_config: OutputConfig }>("/api/audio/devices"),
  setAudioOutput: (cfg: OutputConfig) =>
    reqJson<OutputConfig>("/api/audio/output", { method: "PUT", body: JSON.stringify(cfg) }),

  getLyrics: (trackId: number) => reqJson<LyricsDocument>(`/api/lyrics/${trackId}`),
  setLyricsOffset: (trackId: number, offset_ms: number, write_to_file = false) =>
    reqJson<{ track_id: number; offset_ms: number; wrote_to_file: boolean }>(`/api/lyrics/${trackId}/offset`, {
      method: "POST",
      body: JSON.stringify({ offset_ms, write_to_file }),
    }),
  saveLocalLyrics: (trackId: number, content: string, as_lrc = true) =>
    reqJson<{ saved_path: string; lyrics: LyricsDocument }>(`/api/lyrics/${trackId}/save-local`, {
      method: "POST",
      body: JSON.stringify({ content, as_lrc }),
    }),

  getNotificationsConfig: () =>
    reqJson<{ enabled: boolean; native_toast: boolean }>("/api/notifications/config"),
  setNotificationsConfig: (enabled: boolean) =>
    reqJson<{ enabled: boolean; native_toast: boolean }>("/api/notifications/config", {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  testNotification: () =>
    reqJson<{ status: string; native_toast?: boolean }>("/api/notifications/test", {
      method: "POST",
    }),
};

export function formatTimeMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
