from __future__ import annotations

import asyncio
import json
import os
import sys
import threading
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from .audio_engine import PowerampAudioEngine, list_audio_devices
from .database import ISO_10_BANDS, ISO_15_BANDS, ISO_32_BANDS, LibraryDatabase
from .dsp import compute_frequency_response
from .library import LibraryScanner
from .lyrics import resolve_lyrics_offline, save_lrc_offset_to_file, save_sidecar_lyrics
from .models import DspConfig, EqBand, EqFilterType, EqPreset, OutputConfig, PlaybackTelemetry, RepeatMode, ShuffleMode
from .win_notify import WindowsToastNotifier

APP_ROOT = Path(__file__).resolve().parent.parent
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", APP_ROOT))


def _resolve_data_dir() -> Path:
    if getattr(sys, "frozen", False):
        exe_data = Path(sys.executable).resolve().parent / "data"
        if exe_data.is_dir():
            return exe_data
        local_base = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
        pawar_dir = local_base / "PawarAmp" / "data"
        legacy_dir = local_base / "AetherAmp" / "data"
        if legacy_dir.is_dir() and not pawar_dir.is_dir():
            return legacy_dir
        return pawar_dir
    return APP_ROOT / "data"


DATA_DIR = _resolve_data_dir()
DATA_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DATA_DIR / "aetheramp.db"
ARTWORK_CACHE_DIR = DATA_DIR / "artwork"
IMPORTED_AUDIO_DIR = DATA_DIR / "imported_tracks"
FRONTEND_DIST_DIR = BUNDLE_ROOT / "frontend" / "dist"


class ScanRequest(BaseModel):
    folder_path: str


class PlayQueueRequest(BaseModel):
    track_ids: list[int]
    start_index: int = 0


class QueueTrackRequest(BaseModel):
    track_id: int


class QueueReorderRequest(BaseModel):
    from_index: int
    to_index: int


class QueueJumpRequest(BaseModel):
    index: int


class SeekRequest(BaseModel):
    position_ms: int


class VolumeRequest(BaseModel):
    volume: float


class ModeRequest(BaseModel):
    repeat_mode: Optional[RepeatMode] = None
    shuffle_mode: Optional[ShuffleMode] = None


class RatingRequest(BaseModel):
    rating: int


class LyricsOffsetRequest(BaseModel):
    offset_ms: int
    write_to_file: bool = False


class SaveLyricsRequest(BaseModel):
    content: str
    as_lrc: bool = True


class PlaylistCreateRequest(BaseModel):
    name: str


class PlaylistAddRequest(BaseModel):
    track_id: int


class BindDevicePresetRequest(BaseModel):
    device_id: str
    device_name: str
    preset_name: str


class NotificationConfigRequest(BaseModel):
    enabled: bool


db = LibraryDatabase(DB_PATH)
scanner = LibraryScanner(db, ARTWORK_CACHE_DIR)
ws_clients: set[WebSocket] = set()
main_loop: Optional[asyncio.AbstractEventLoop] = None
win_notifier = WindowsToastNotifier(BUNDLE_ROOT / "assets" / "aetheramp.ico", ARTWORK_CACHE_DIR)
win_notifier.set_enabled(db.get_state("os_notifications", "on") != "off")
_last_notified_sig: Optional[tuple[Optional[int], str]] = None


def _sync_win_notification(tel: PlaybackTelemetry, force: bool = False) -> None:
    global _last_notified_sig
    if not force:
        sig = (tel.track_id, tel.state)
        if sig == _last_notified_sig:
            return
        _last_notified_sig = sig
    if tel.track_id is None or tel.state == "stopped":
        if force:
            win_notifier.notify_from_telemetry(None, "stopped", 0, 0, None, force=True)
        return
    try:
        track_info = db.get_track(tel.track_id)
    except Exception:
        track_info = None
    win_notifier.notify_from_telemetry(
        track_id=tel.track_id,
        state=tel.state,
        position_ms=tel.position_ms,
        duration_ms=tel.duration_ms,
        track_info=track_info,
        force=force,
    )


def _broadcast_telemetry(tel: PlaybackTelemetry) -> None:
    _sync_win_notification(tel, force=False)
    if main_loop is None or not ws_clients:
        return
    payload = tel.model_dump_json()

    async def _send_all() -> None:
        dead: list[WebSocket] = []
        for ws in list(ws_clients):
            try:
                await ws.send_text(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            ws_clients.discard(ws)

    try:
        asyncio.run_coroutine_threadsafe(_send_all(), main_loop)
    except Exception:
        pass


engine = PowerampAudioEngine(db, on_telemetry=_broadcast_telemetry)

app = FastAPI(title="PawarAmp Local Audio Engine", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.on_event("startup")
async def _on_startup() -> None:
    global main_loop
    main_loop = asyncio.get_running_loop()
    win_notifier.start()
    # Initialize default 10-band graphic EQ if empty
    cfg = engine.dsp.get_config()
    if not cfg.bands:
        cfg.bands = [
            EqBand(freq_hz=f, gain_db=0.0, q=1.41, filter_type=EqFilterType.PEAKING, enabled=True)
            for f in ISO_10_BANDS
        ]
        engine.update_dsp_config(cfg)


@app.on_event("shutdown")
async def _on_shutdown() -> None:
    win_notifier.shutdown()
    engine.shutdown()
    db.close()


# --- Library & Folder Scanning ---

@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "offline": True, "dsp_bits": 64}


@app.get("/api/notifications/config")
def get_notifications_config() -> dict[str, Any]:
    enabled = db.get_state("os_notifications", "on") != "off"
    win_notifier.set_enabled(enabled)
    return {
        "enabled": enabled,
        "native_toast": bool(win_notifier.available and os.environ.get("PAWARAMP_ENABLE_WIN_NOTIFY") == "1"),
    }


@app.post("/api/notifications/config")
def set_notifications_config(req: NotificationConfigRequest) -> dict[str, Any]:
    db.set_state("os_notifications", "on" if req.enabled else "off")
    win_notifier.set_enabled(req.enabled)
    if req.enabled:
        _sync_win_notification(engine.get_telemetry(), force=True)
    return {
        "enabled": req.enabled,
        "native_toast": bool(win_notifier.available and os.environ.get("PAWARAMP_ENABLE_WIN_NOTIFY") == "1"),
    }


@app.post("/api/notifications/test")
def trigger_test_notification() -> dict[str, Any]:
    db.set_state("os_notifications", "on")
    win_notifier.set_enabled(True)
    _sync_win_notification(engine.get_telemetry(), force=True)
    return {"status": "shown", "native_toast": win_notifier.available}


@app.post("/api/library/pick-folder")
def pick_local_folder() -> dict[str, Any]:
    """Launch native Windows folder picker dialog to choose a local FLAC/music folder."""
    selected: list[str] = []
    err: list[str] = []

    def _run_dialog() -> None:
        try:
            import tkinter as tk
            from tkinter import filedialog

            root = tk.Tk()
            root.withdraw()
            root.attributes("-topmost", True)
            path = filedialog.askdirectory(title="Select Local Music Folder (FLAC / Audio / LRC)")
            root.destroy()
            if path:
                selected.append(path)
        except Exception as e:
            err.append(str(e))

    t = threading.Thread(target=_run_dialog, daemon=True)
    t.start()
    t.join(timeout=120)
    if err:
        raise HTTPException(status_code=500, detail=err[0])
    if not selected:
        return {"cancelled": True, "folder_path": None}
    res = scanner.scan_directory(selected[0])
    return {"cancelled": False, "folder_path": selected[0], "scan_result": res}


@app.post("/api/library/scan")
def scan_folder(req: ScanRequest) -> dict[str, Any]:
    try:
        return scanner.scan_directory(req.folder_path)
    except FileNotFoundError as e:
        raise HTTPException(status_code=404, detail=str(e))


@app.post("/api/library/rescan-all")
def rescan_all_roots() -> dict[str, Any]:
    roots = db.list_root_folders()
    results = [scanner.scan_directory(r["path"]) for r in roots if Path(r["path"]).is_dir()]
    return {"roots": len(results), "results": results}


@app.get("/api/library/roots")
def get_roots() -> list[dict[str, Any]]:
    return db.list_root_folders()


@app.delete("/api/library/roots/{folder_id}")
def delete_root(folder_id: int) -> dict[str, str]:
    db.remove_root_folder(folder_id)
    return {"status": "removed"}


@app.post("/api/library/import-files")
async def import_dropped_files(files: list[UploadFile] = File(...)) -> dict[str, Any]:
    """Allow dragging local audio + .lrc/.elrc/.txt files straight onto the player."""
    IMPORTED_AUDIO_DIR.mkdir(parents=True, exist_ok=True)
    saved: list[str] = []
    for f in files:
        if not f.filename:
            continue
        safe_name = Path(f.filename).name
        dest = IMPORTED_AUDIO_DIR / safe_name
        content = await f.read()
        dest.write_bytes(content)
        db.unexclude_path(str(dest.resolve()))
        saved.append(str(dest))
    res = scanner.scan_directory(str(IMPORTED_AUDIO_DIR))
    return {"imported_files": saved, "scan_result": res}


@app.get("/api/library/folders")
def list_folders() -> list[dict[str, Any]]:
    return db.list_folders_summary()


@app.get("/api/library/albums")
def list_albums() -> list[dict[str, Any]]:
    return db.list_albums()


@app.get("/api/library/artists")
def list_artists() -> list[dict[str, Any]]:
    return db.list_artists()


@app.get("/api/library/genres")
def list_genres() -> list[dict[str, Any]]:
    return db.list_genres()


@app.get("/api/library/tracks")
def list_tracks(
    folder_id: Optional[int] = None,
    album: Optional[str] = None,
    artist: Optional[str] = None,
    genre: Optional[str] = None,
    sort_by: str = "folder_track",
    q: Optional[str] = None,
) -> list[dict[str, Any]]:
    if q is not None and q.strip():
        return db.search_tracks(q)
    return db.list_tracks(folder_id=folder_id, album=album, artist=artist, genre=genre, sort_by=sort_by)


@app.get("/api/tracks/{track_id}")
def get_track(track_id: int) -> dict[str, Any]:
    t = db.get_track(track_id)
    if not t:
        raise HTTPException(status_code=404, detail="Track not found")
    return t


@app.get("/api/tracks/{track_id}/waveform")
def get_track_waveform(track_id: int) -> dict[str, Any]:
    peaks = db.get_waveform(track_id)
    if peaks is None:
        t = db.get_track(track_id)
        if not t:
            raise HTTPException(status_code=404, detail="Track not found")
        from .decoders import extract_waveform_peaks

        raw_fp = t["file_path"].split("#cue:")[0]
        peaks = extract_waveform_peaks(raw_fp, t.get("cue_index_start_ms"), t.get("cue_index_end_ms"))
        db.save_waveform(track_id, peaks)
    return {"track_id": track_id, "peaks": peaks}


@app.post("/api/tracks/{track_id}/rating")
def set_rating(track_id: int, req: RatingRequest) -> dict[str, Any]:
    db.update_rating(track_id, req.rating)
    return {"track_id": track_id, "rating": req.rating}


@app.delete("/api/tracks/{track_id}")
def remove_track_from_library(track_id: int) -> dict[str, Any]:
    removed = db.remove_track_from_library(track_id)
    if not removed:
        raise HTTPException(status_code=404, detail="Track not found")
    engine.remove_track_id(track_id)
    return {"status": "removed", "track_id": track_id}


@app.post("/api/library/restore-removed")
def restore_removed_tracks() -> dict[str, Any]:
    restored = db.clear_excluded_tracks()
    res = rescan_all_roots()
    return {"restored": restored, **res}


@app.get("/api/artwork/{artwork_hash}")
def get_artwork(artwork_hash: str) -> FileResponse:
    safe_hash = "".join(c for c in artwork_hash if c.isalnum())
    p = ARTWORK_CACHE_DIR / f"{safe_hash}.jpg"
    if not p.is_file():
        raise HTTPException(status_code=404, detail="Artwork not found")
    return FileResponse(p, media_type="image/jpeg")


# --- Playlists ---

@app.get("/api/playlists")
def get_playlists() -> list[dict[str, Any]]:
    return db.list_playlists()


@app.post("/api/playlists")
def create_playlist(req: PlaylistCreateRequest) -> dict[str, Any]:
    return db.create_playlist(req.name)


@app.get("/api/playlists/{playlist_id}/tracks")
def get_playlist_tracks(playlist_id: int) -> list[dict[str, Any]]:
    return db.get_playlist_tracks(playlist_id)


@app.post("/api/playlists/{playlist_id}/tracks")
def add_playlist_track(playlist_id: int, req: PlaylistAddRequest) -> dict[str, str]:
    db.add_to_playlist(playlist_id, req.track_id)
    return {"status": "added"}


# --- Transport & Playback ---

@app.get("/api/player/telemetry")
def get_telemetry() -> PlaybackTelemetry:
    return engine.get_telemetry()


@app.post("/api/player/play-queue")
def play_queue(req: PlayQueueRequest) -> PlaybackTelemetry:
    engine.play_queue(req.track_ids, req.start_index)
    return engine.get_telemetry()


@app.get("/api/player/queue")
def get_queue() -> dict[str, Any]:
    return engine.get_queue_snapshot()


@app.post("/api/player/queue/play-next")
def queue_play_next(req: QueueTrackRequest) -> dict[str, Any]:
    if not engine.enqueue_track(req.track_id, play_next=True):
        raise HTTPException(status_code=404, detail="Track not found")
    return engine.get_queue_snapshot()


@app.post("/api/player/queue/add")
def queue_add_track(req: QueueTrackRequest) -> dict[str, Any]:
    if not engine.enqueue_track(req.track_id, play_next=False):
        raise HTTPException(status_code=404, detail="Track not found")
    return engine.get_queue_snapshot()


@app.post("/api/player/queue/reorder")
def queue_reorder(req: QueueReorderRequest) -> dict[str, Any]:
    if not engine.reorder_queue(req.from_index, req.to_index):
        raise HTTPException(status_code=400, detail="Invalid queue reorder indices")
    return engine.get_queue_snapshot()


@app.post("/api/player/queue/jump")
def queue_jump(req: QueueJumpRequest) -> dict[str, Any]:
    if not engine.jump_queue_index(req.index):
        raise HTTPException(status_code=400, detail="Invalid queue index")
    return engine.get_queue_snapshot()


@app.post("/api/player/queue/clear")
def queue_clear_upcoming() -> dict[str, Any]:
    engine.clear_upcoming_queue()
    return engine.get_queue_snapshot()


@app.delete("/api/player/queue/{index}")
def queue_remove_index(index: int) -> dict[str, Any]:
    if not engine.remove_queue_index(index):
        raise HTTPException(status_code=400, detail="Invalid queue index")
    return engine.get_queue_snapshot()


@app.post("/api/player/seek")
def seek(req: SeekRequest) -> PlaybackTelemetry:
    engine.seek_ms(req.position_ms)
    return engine.get_telemetry()


@app.post("/api/player/volume")
def set_volume(req: VolumeRequest) -> PlaybackTelemetry:
    engine.set_volume(req.volume)
    return engine.get_telemetry()


@app.post("/api/player/modes")
def set_modes(req: ModeRequest) -> PlaybackTelemetry:
    if req.repeat_mode is not None:
        engine.set_repeat_mode(req.repeat_mode)
    if req.shuffle_mode is not None:
        engine.set_shuffle_mode(req.shuffle_mode)
    return engine.get_telemetry()


@app.post("/api/player/{action}")
def transport_action(action: str, force: bool = False) -> PlaybackTelemetry:
    if action == "play":
        engine.play()
    elif action == "pause":
        engine.pause()
    elif action == "toggle":
        engine.toggle_play_pause()
    elif action == "next":
        engine.next_track()
    elif action == "prev":
        engine.prev_track(force=force)
    elif action == "next-category":
        engine.next_category()
    elif action == "prev-category":
        engine.prev_category()
    else:
        raise HTTPException(status_code=400, detail=f"Unknown action: {action}")
    return engine.get_telemetry()


# --- DSP, Equalizer, Tone & Audio Devices ---

@app.get("/api/dsp/config")
def get_dsp_config() -> dict[str, Any]:
    cfg = engine.dsp.get_config()
    return {
        "config": cfg.model_dump(),
        "response": compute_frequency_response(cfg, sample_rate=max(48000, engine.get_telemetry().active_sample_rate or 48000)),
    }


@app.put("/api/dsp/config")
def update_dsp_config(cfg: DspConfig) -> dict[str, Any]:
    engine.update_dsp_config(cfg)
    return {
        "config": cfg.model_dump(),
        "response": compute_frequency_response(cfg, sample_rate=max(48000, engine.get_telemetry().active_sample_rate or 48000)),
    }


@app.post("/api/dsp/band-count/{count}")
def switch_graphic_band_count(count: int) -> dict[str, Any]:
    freqs = ISO_10_BANDS if count <= 10 else (ISO_15_BANDS if count <= 15 else ISO_32_BANDS)
    q = 1.41 if len(freqs) <= 10 else (2.1 if len(freqs) <= 15 else 4.3)
    cfg = engine.dsp.get_config()
    cfg.mode = "graphic"
    cfg.graphic_band_count = len(freqs)
    cfg.bands = [EqBand(freq_hz=f, gain_db=0.0, q=q, filter_type=EqFilterType.PEAKING, enabled=True) for f in freqs]
    engine.update_dsp_config(cfg)
    return {
        "config": cfg.model_dump(),
        "response": compute_frequency_response(cfg, sample_rate=max(48000, engine.get_telemetry().active_sample_rate or 48000)),
    }


@app.get("/api/dsp/presets")
def list_presets() -> list[EqPreset]:
    return db.list_eq_presets()


@app.post("/api/dsp/presets")
def save_preset(preset: EqPreset) -> EqPreset:
    return db.save_eq_preset(preset)


@app.delete("/api/dsp/presets/{name}")
def delete_preset(name: str) -> dict[str, str]:
    db.delete_eq_preset(name)
    return {"status": "deleted"}


@app.post("/api/dsp/bind-device")
def bind_device_preset(req: BindDevicePresetRequest) -> dict[str, str]:
    db.bind_device_preset(req.device_id, req.device_name, req.preset_name)
    return {"status": "bound"}


@app.get("/api/audio/devices")
def get_audio_devices() -> dict[str, Any]:
    return {
        "devices": [d.model_dump() for d in engine.list_audio_devices_safe()],
        "output_config": engine.get_output_config().model_dump(),
    }


@app.put("/api/audio/output")
def set_audio_output(cfg: OutputConfig) -> OutputConfig:
    engine.set_output_config(cfg)
    return engine.get_output_config()


# --- Strictly Offline Lyrics ---

@app.get("/api/lyrics/{track_id}")
def get_lyrics(track_id: int) -> dict[str, Any]:
    t = db.get_track(track_id)
    if not t:
        raise HTTPException(status_code=404, detail="Track not found")
    custom_dirs = db.get_state("custom_lyrics_dirs", [])
    raw_fp = t["file_path"].split("#cue:")[0]
    doc = resolve_lyrics_offline(
        track_id=track_id,
        file_path_str=raw_fp,
        artist=t["artist"],
        title=t["title"],
        db_offset_ms=t.get("lyrics_offset_ms", 0),
        custom_lyrics_dirs=custom_dirs,
    )
    return doc.model_dump()


@app.post("/api/lyrics/{track_id}/offset")
def set_lyrics_offset(track_id: int, req: LyricsOffsetRequest) -> dict[str, Any]:
    t = db.get_track(track_id)
    if not t:
        raise HTTPException(status_code=404, detail="Track not found")
    clamped = max(-10000, min(10000, int(req.offset_ms)))
    db.set_lyrics_offset(track_id, clamped)
    wrote_file = False
    if req.write_to_file:
        custom_dirs = db.get_state("custom_lyrics_dirs", [])
        raw_fp = t["file_path"].split("#cue:")[0]
        doc = resolve_lyrics_offline(track_id, raw_fp, t["artist"], t["title"], clamped, custom_dirs)
        if doc.source_path and doc.source_type in ("sidecar_lrc", "sidecar_elrc"):
            wrote_file = save_lrc_offset_to_file(doc.source_path, clamped)
    engine.reload_current_lyrics()
    return {"track_id": track_id, "offset_ms": clamped, "wrote_to_file": wrote_file}


@app.post("/api/lyrics/{track_id}/save-local")
def save_local_lyrics(track_id: int, req: SaveLyricsRequest) -> dict[str, Any]:
    t = db.get_track(track_id)
    if not t:
        raise HTTPException(status_code=404, detail="Track not found")
    raw_fp = t["file_path"].split("#cue:")[0]
    saved_path = save_sidecar_lyrics(raw_fp, req.content, as_lrc=req.as_lrc)
    doc = resolve_lyrics_offline(track_id, raw_fp, t["artist"], t["title"], t.get("lyrics_offset_ms", 0))
    engine.reload_current_lyrics()
    return {"saved_path": str(saved_path), "lyrics": doc.model_dump()}


# --- Real-time 30Hz/60Hz Telemetry WebSocket ---

@app.websocket("/ws/telemetry")
async def telemetry_ws(websocket: WebSocket) -> None:
    await websocket.accept()
    ws_clients.add(websocket)
    try:
        await websocket.send_text(engine.get_telemetry().model_dump_json())
        while True:
            # Keep socket alive; client may optionally send 'ping'
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_clients.discard(websocket)
    except Exception:
        ws_clients.discard(websocket)


# --- Serve Production Frontend Bundle ---

if FRONTEND_DIST_DIR.is_dir():
    assets_dir = FRONTEND_DIST_DIR / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}")
    def serve_spa(full_path: str):
        if full_path.startswith("api/") or full_path.startswith("ws/"):
            raise HTTPException(status_code=404, detail="API route not found")
        target = FRONTEND_DIST_DIR / full_path
        if full_path and target.is_file():
            if full_path.endswith(".js"):
                return FileResponse(target, media_type="application/javascript")
            return FileResponse(target)
        index_html = FRONTEND_DIST_DIR / "index.html"
        if index_html.is_file():
            return FileResponse(index_html, headers={"Cache-Control": "no-store, max-age=0"})
        return JSONResponse({"detail": "Frontend bundle not built"}, status_code=404)
