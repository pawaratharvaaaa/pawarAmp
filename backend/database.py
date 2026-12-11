from __future__ import annotations

import json
import sqlite3
import threading
import time
from pathlib import Path
from typing import Any, Optional

from .models import EqBand, EqFilterType, EqPreset

ISO_10_BANDS = [31.25, 62.5, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0]
ISO_15_BANDS = [25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0]
ISO_32_BANDS = [
    20.0, 25.0, 31.5, 40.0, 50.0, 63.0, 80.0, 100.0,
    125.0, 160.0, 200.0, 250.0, 315.0, 400.0, 500.0, 630.0,
    800.0, 1000.0, 1250.0, 1600.0, 2000.0, 2500.0, 3150.0, 4000.0,
    5000.0, 6300.0, 8000.0, 10000.0, 12500.0, 14000.0, 16000.0, 20000.0,
]


def _make_graphic_bands(gains: list[float], freqs: list[float] = ISO_10_BANDS) -> list[dict[str, Any]]:
    q = 1.41 if len(freqs) <= 10 else (2.1 if len(freqs) <= 15 else 4.3)
    return [
        {
            "freq_hz": f,
            "gain_db": gains[i] if i < len(gains) else 0.0,
            "q": q,
            "filter_type": EqFilterType.PEAKING.value,
            "enabled": True,
        }
        for i, f in enumerate(freqs)
    ]


BUILTIN_PRESETS: list[dict[str, Any]] = [
    {
        "name": "Flat",
        "mode": "graphic",
        "preamp_db": 0.0,
        "bass_knob": 0.0,
        "treble_knob": 0.0,
        "stereo_expand": 0.0,
        "bands": _make_graphic_bands([0.0] * 10),
    },
    {
        "name": "Bass & Treble",
        "mode": "graphic",
        "preamp_db": -1.5,
        "bass_knob": 28.0,
        "treble_knob": 22.0,
        "stereo_expand": 8.0,
        "bands": _make_graphic_bands([5.0, 4.0, 2.0, 0.0, -1.5, -1.0, 1.0, 3.0, 4.5, 5.0]),
    },
    {
        "name": "Audiophile Warm",
        "mode": "graphic",
        "preamp_db": -1.0,
        "bass_knob": 14.0,
        "treble_knob": 8.0,
        "stereo_expand": 5.0,
        "bands": _make_graphic_bands([2.0, 2.5, 1.5, 0.5, 0.0, 0.0, 0.8, 1.5, 2.0, 1.5]),
    },
    {
        "name": "Rock",
        "mode": "graphic",
        "preamp_db": -2.0,
        "bass_knob": 18.0,
        "treble_knob": 16.0,
        "stereo_expand": 10.0,
        "bands": _make_graphic_bands([4.5, 3.5, 1.5, -1.0, -2.0, -0.5, 2.0, 3.5, 4.5, 4.0]),
    },
    {
        "name": "Pop",
        "mode": "graphic",
        "preamp_db": -1.0,
        "bass_knob": 10.0,
        "treble_knob": 12.0,
        "stereo_expand": 6.0,
        "bands": _make_graphic_bands([-1.0, 1.5, 3.0, 3.5, 1.5, -0.5, -1.0, 1.5, 2.5, 3.0]),
    },
    {
        "name": "Jazz",
        "mode": "graphic",
        "preamp_db": -1.0,
        "bass_knob": 8.0,
        "treble_knob": 10.0,
        "stereo_expand": 12.0,
        "bands": _make_graphic_bands([2.5, 1.5, 0.5, 1.5, -1.5, -1.0, 0.5, 2.0, 3.0, 2.5]),
    },
    {
        "name": "Classical",
        "mode": "graphic",
        "preamp_db": -0.5,
        "bass_knob": 5.0,
        "treble_knob": 12.0,
        "stereo_expand": 15.0,
        "bands": _make_graphic_bands([2.0, 1.5, 0.0, 0.0, 0.0, 0.0, -1.0, 1.5, 2.5, 3.5]),
    },
    {
        "name": "Vocal Clarity",
        "mode": "graphic",
        "preamp_db": -1.0,
        "bass_knob": -10.0,
        "treble_knob": 10.0,
        "stereo_expand": 0.0,
        "bands": _make_graphic_bands([-3.5, -2.5, -1.0, 1.5, 3.5, 4.5, 3.5, 2.0, 0.5, -1.0]),
    },
    {
        "name": "Techno / EDM",
        "mode": "graphic",
        "preamp_db": -2.5,
        "bass_knob": 35.0,
        "treble_knob": 20.0,
        "stereo_expand": 18.0,
        "bands": _make_graphic_bands([6.0, 5.0, 2.5, 0.0, -2.0, 0.0, 1.5, 3.5, 4.5, 4.0]),
    },
    {
        "name": "Harman IEM Target (Parametric)",
        "mode": "parametric",
        "preamp_db": -3.0,
        "bass_knob": 0.0,
        "treble_knob": 0.0,
        "stereo_expand": 0.0,
        "bands": [
            {"freq_hz": 105.0, "gain_db": 3.5, "q": 0.71, "filter_type": "low_shelf", "enabled": True},
            {"freq_hz": 220.0, "gain_db": -1.8, "q": 1.2, "filter_type": "peaking", "enabled": True},
            {"freq_hz": 1650.0, "gain_db": 1.5, "q": 1.8, "filter_type": "peaking", "enabled": True},
            {"freq_hz": 3200.0, "gain_db": 2.4, "q": 2.2, "filter_type": "peaking", "enabled": True},
            {"freq_hz": 7800.0, "gain_db": -2.2, "q": 3.2, "filter_type": "peaking", "enabled": True},
            {"freq_hz": 11500.0, "gain_db": 1.5, "q": 0.71, "filter_type": "high_shelf", "enabled": True},
        ],
    },
]


class LibraryDatabase:
    def __init__(self, db_path: Path):
        self.db_path = db_path
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock:
            cur = self._conn.cursor()
            cur.executescript(
                """
                PRAGMA journal_mode = WAL;
                PRAGMA synchronous = NORMAL;
                PRAGMA foreign_keys = ON;

                CREATE TABLE IF NOT EXISTS folders (
                    id INTEGER PRIMARY KEY,
                    path TEXT NOT NULL UNIQUE,
                    parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
                    display_name TEXT NOT NULL,
                    is_root INTEGER NOT NULL DEFAULT 0,
                    last_scanned_at INTEGER NOT NULL DEFAULT 0
                );

                CREATE TABLE IF NOT EXISTS tracks (
                    id INTEGER PRIMARY KEY,
                    folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
                    file_path TEXT NOT NULL UNIQUE,
                    file_size INTEGER NOT NULL,
                    mtime_ns INTEGER NOT NULL,
                    cue_sheet_path TEXT,
                    cue_index_start_ms INTEGER,
                    cue_index_end_ms INTEGER,
                    title TEXT NOT NULL,
                    artist TEXT NOT NULL DEFAULT 'Unknown Artist',
                    album_artist TEXT,
                    album TEXT NOT NULL DEFAULT 'Unknown Album',
                    genre TEXT,
                    track_number INTEGER,
                    disc_number INTEGER,
                    year INTEGER,
                    duration_ms INTEGER NOT NULL,
                    codec TEXT NOT NULL,
                    sample_rate INTEGER NOT NULL,
                    bit_depth INTEGER NOT NULL,
                    channels INTEGER NOT NULL,
                    bitrate_kbps INTEGER NOT NULL,
                    rg_track_gain_db REAL,
                    rg_track_peak REAL,
                    rg_album_gain_db REAL,
                    rg_album_peak REAL,
                    rating INTEGER NOT NULL DEFAULT 0,
                    play_count INTEGER NOT NULL DEFAULT 0,
                    last_played_at INTEGER,
                    added_at INTEGER NOT NULL,
                    artwork_hash TEXT,
                    dominant_color TEXT NOT NULL DEFAULT '#ff9e2c',
                    secondary_color TEXT NOT NULL DEFAULT '#38bdf8',
                    has_embedded_lyrics INTEGER NOT NULL DEFAULT 0,
                    lyrics_offset_ms INTEGER NOT NULL DEFAULT 0
                );

                CREATE VIRTUAL TABLE IF NOT EXISTS tracks_fts USING fts5(
                    title, artist, album, file_path,
                    content='tracks', content_rowid='id'
                );

                CREATE TRIGGER IF NOT EXISTS tracks_ai AFTER INSERT ON tracks BEGIN
                    INSERT INTO tracks_fts(rowid, title, artist, album, file_path)
                    VALUES (new.id, new.title, new.artist, new.album, new.file_path);
                END;

                CREATE TRIGGER IF NOT EXISTS tracks_ad AFTER DELETE ON tracks BEGIN
                    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, file_path)
                    VALUES ('delete', old.id, old.title, old.artist, old.album, old.file_path);
                END;

                CREATE TRIGGER IF NOT EXISTS tracks_au AFTER UPDATE ON tracks BEGIN
                    INSERT INTO tracks_fts(tracks_fts, rowid, title, artist, album, file_path)
                    VALUES ('delete', old.id, old.title, old.artist, old.album, old.file_path);
                    INSERT INTO tracks_fts(rowid, title, artist, album, file_path)
                    VALUES (new.id, new.title, new.artist, new.album, new.file_path);
                END;

                CREATE TABLE IF NOT EXISTS waveforms (
                    track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
                    sample_count INTEGER NOT NULL,
                    peaks BLOB NOT NULL
                );

                CREATE TABLE IF NOT EXISTS eq_presets (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE,
                    is_builtin INTEGER NOT NULL DEFAULT 0,
                    mode TEXT NOT NULL CHECK(mode IN ('graphic', 'parametric')),
                    preamp_db REAL NOT NULL DEFAULT 0.0,
                    bass_knob REAL NOT NULL DEFAULT 0.0,
                    treble_knob REAL NOT NULL DEFAULT 0.0,
                    stereo_expand REAL NOT NULL DEFAULT 0.0,
                    limiter_enabled INTEGER NOT NULL DEFAULT 1,
                    bands_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS device_preset_bindings (
                    device_id TEXT PRIMARY KEY,
                    device_name TEXT NOT NULL,
                    preset_id INTEGER NOT NULL REFERENCES eq_presets(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS playlists (
                    id INTEGER PRIMARY KEY,
                    name TEXT NOT NULL UNIQUE,
                    m3u_path TEXT,
                    created_at INTEGER NOT NULL,
                    updated_at INTEGER NOT NULL
                );

                CREATE TABLE IF NOT EXISTS playlist_items (
                    playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                    position INTEGER NOT NULL,
                    track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
                    PRIMARY KEY (playlist_id, position)
                );

                CREATE TABLE IF NOT EXISTS app_state (
                    key TEXT PRIMARY KEY,
                    value_json TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS excluded_tracks (
                    id INTEGER PRIMARY KEY,
                    file_path TEXT NOT NULL UNIQUE,
                    created_at INTEGER NOT NULL DEFAULT 0
                );
                """
            )
            for preset in BUILTIN_PRESETS:
                cur.execute(
                    """
                    INSERT OR IGNORE INTO eq_presets
                        (name, is_builtin, mode, preamp_db, bass_knob, treble_knob, stereo_expand, limiter_enabled, bands_json)
                    VALUES (?, 1, ?, ?, ?, ?, ?, 1, ?)
                    """,
                    (
                        preset["name"],
                        preset["mode"],
                        preset["preamp_db"],
                        preset["bass_knob"],
                        preset["treble_knob"],
                        preset["stereo_expand"],
                        json.dumps(preset["bands"]),
                    ),
                )
            self._conn.commit()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def get_state(self, key: str, default: Any = None) -> Any:
        with self._lock:
            row = self._conn.execute("SELECT value_json FROM app_state WHERE key = ?", (key,)).fetchone()
            if not row:
                return default
            return json.loads(row["value_json"])

    def set_state(self, key: str, value: Any) -> None:
        with self._lock:
            self._conn.execute(
                "INSERT INTO app_state(key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                (key, json.dumps(value)),
            )
            self._conn.commit()

    def upsert_folder(self, path: str, display_name: str, parent_id: Optional[int], is_root: bool) -> int:
        now = int(time.time())
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO folders(path, parent_id, display_name, is_root, last_scanned_at)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(path) DO UPDATE SET
                    parent_id = COALESCE(excluded.parent_id, folders.parent_id),
                    display_name = excluded.display_name,
                    is_root = MAX(folders.is_root, excluded.is_root),
                    last_scanned_at = excluded.last_scanned_at
                """,
                (path, parent_id, display_name, 1 if is_root else 0, now),
            )
            row = self._conn.execute("SELECT id FROM folders WHERE path = ?", (path,)).fetchone()
            self._conn.commit()
            return int(row["id"])

    def list_root_folders(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, path, display_name, last_scanned_at FROM folders WHERE is_root = 1 ORDER BY display_name"
            ).fetchall()
            return [dict(r) for r in rows]

    def remove_root_folder(self, folder_id: int) -> None:
        with self._lock:
            row = self._conn.execute("SELECT path FROM folders WHERE id = ?", (folder_id,)).fetchone()
            if not row:
                return
            root_path = row["path"]
            self._conn.execute("DELETE FROM folders WHERE path = ? OR path LIKE ?", (root_path, f"{root_path}%"))
            self._conn.commit()

    def get_track_mtime(self, file_path: str) -> Optional[int]:
        with self._lock:
            row = self._conn.execute("SELECT mtime_ns FROM tracks WHERE file_path = ?", (file_path,)).fetchone()
            return int(row["mtime_ns"]) if row else None

    def upsert_track(self, data: dict[str, Any]) -> int:
        with self._lock:
            cols = [
                "folder_id", "file_path", "file_size", "mtime_ns",
                "cue_sheet_path", "cue_index_start_ms", "cue_index_end_ms",
                "title", "artist", "album_artist", "album", "genre",
                "track_number", "disc_number", "year", "duration_ms",
                "codec", "sample_rate", "bit_depth", "channels", "bitrate_kbps",
                "rg_track_gain_db", "rg_track_peak", "rg_album_gain_db", "rg_album_peak",
                "added_at", "artwork_hash", "dominant_color", "secondary_color",
                "has_embedded_lyrics",
            ]
            placeholders = ", ".join("?" for _ in cols)
            col_list = ", ".join(cols)
            updates = ", ".join(f"{c} = excluded.{c}" for c in cols if c not in ("file_path", "added_at"))
            self._conn.execute(
                f"""
                INSERT INTO tracks ({col_list})
                VALUES ({placeholders})
                ON CONFLICT(file_path) DO UPDATE SET {updates}
                """,
                [data.get(c) for c in cols],
            )
            row = self._conn.execute("SELECT id FROM tracks WHERE file_path = ?", (data["file_path"],)).fetchone()
            self._conn.commit()
            return int(row["id"])

    def prune_missing_tracks_in_root(self, root_path: str, valid_paths: set[str]) -> int:
        with self._lock:
            rows = self._conn.execute(
                "SELECT id, file_path FROM tracks WHERE file_path = ? OR file_path LIKE ?",
                (root_path, f"{root_path}%"),
            ).fetchall()
            to_delete = [int(r["id"]) for r in rows if r["file_path"] not in valid_paths]
            if to_delete:
                self._conn.executemany("DELETE FROM tracks WHERE id = ?", [(tid,) for tid in to_delete])
                self._conn.commit()
            return len(to_delete)

    def get_track(self, track_id: int) -> Optional[dict[str, Any]]:
        with self._lock:
            row = self._conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
            return dict(row) if row else None

    def is_path_excluded(self, file_path: str) -> bool:
        with self._lock:
            row = self._conn.execute(
                "SELECT 1 FROM excluded_tracks WHERE file_path = ? LIMIT 1",
                (file_path,),
            ).fetchone()
            return row is not None

    def unexclude_path(self, file_path: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM excluded_tracks WHERE file_path = ?", (file_path,))
            self._conn.commit()

    def clear_excluded_tracks(self) -> int:
        with self._lock:
            cur = self._conn.execute("DELETE FROM excluded_tracks")
            self._conn.commit()
            return int(cur.rowcount or 0)

    def remove_track_from_library(self, track_id: int) -> Optional[dict[str, Any]]:
        """Remove a song from AetherAmp's library only; never deletes the audio file from disk."""
        with self._lock:
            row = self._conn.execute("SELECT * FROM tracks WHERE id = ?", (track_id,)).fetchone()
            if not row:
                return None
            track = dict(row)
            self._conn.execute(
                "INSERT OR REPLACE INTO excluded_tracks(file_path, created_at) VALUES (?, ?)",
                (track["file_path"], int(time.time())),
            )
            self._conn.execute("DELETE FROM tracks WHERE id = ?", (track_id,))
            last_row = self._conn.execute("SELECT value_json FROM app_state WHERE key = 'last_track_id'").fetchone()
            if last_row and str(last_row["value_json"]).strip() == str(track_id):
                self._conn.execute("DELETE FROM app_state WHERE key = 'last_track_id'")
            self._conn.commit()
            return track

    def list_tracks(
        self,
        folder_id: Optional[int] = None,
        album: Optional[str] = None,
        artist: Optional[str] = None,
        genre: Optional[str] = None,
        sort_by: str = "folder_track",
        limit: int = 5000,
    ) -> list[dict[str, Any]]:
        clauses = []
        params: list[Any] = []
        if folder_id is not None:
            clauses.append("folder_id = ?")
            params.append(folder_id)
        if album is not None:
            clauses.append("album = ?")
            params.append(album)
        if artist is not None:
            clauses.append("(artist = ? OR album_artist = ?)")
            params.extend([artist, artist])
        if genre is not None:
            clauses.append("genre = ?")
            params.append(genre)
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        order_map = {
            "folder_track": "folder_id ASC, COALESCE(disc_number, 1) ASC, COALESCE(track_number, 9999) ASC, title COLLATE NOCASE ASC",
            "title": "title COLLATE NOCASE ASC",
            "recent": "added_at DESC, id DESC",
            "most_played": "play_count DESC, last_played_at DESC, title COLLATE NOCASE ASC",
            "rating": "rating DESC, title COLLATE NOCASE ASC",
        }
        order_sql = order_map.get(sort_by, order_map["folder_track"])
        params.append(limit)
        with self._lock:
            rows = self._conn.execute(
                f"SELECT * FROM tracks {where_sql} ORDER BY {order_sql} LIMIT ?",
                params,
            ).fetchall()
            return [dict(r) for r in rows]

    def search_tracks(self, query: str, limit: int = 200) -> list[dict[str, Any]]:
        q = query.strip()
        if not q:
            return self.list_tracks(limit=limit)
        like = f"%{q}%"
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM tracks
                WHERE title LIKE ? OR artist LIKE ? OR album LIKE ? OR file_path LIKE ? OR COALESCE(genre, '') LIKE ?
                ORDER BY title COLLATE NOCASE ASC
                LIMIT ?
                """,
                (like, like, like, like, like, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def list_folders_summary(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT f.id, f.path, f.parent_id, f.display_name, f.is_root,
                       COUNT(t.id) AS track_count,
                       MIN(t.artwork_hash) AS artwork_hash,
                       COALESCE(SUM(t.duration_ms), 0) AS total_duration_ms
                FROM folders f
                LEFT JOIN tracks t ON t.folder_id = f.id
                GROUP BY f.id
                HAVING track_count > 0 OR f.is_root = 1
                ORDER BY f.path COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def list_albums(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT album AS name,
                       COALESCE(NULLIF(album_artist, ''), artist) AS artist,
                       COUNT(*) AS track_count,
                       MIN(year) AS year,
                       MAX(codec) AS codec,
                       MAX(sample_rate) AS max_sample_rate,
                       MAX(bit_depth) AS max_bit_depth,
                       MIN(artwork_hash) AS artwork_hash,
                       MIN(dominant_color) AS dominant_color,
                       COALESCE(SUM(duration_ms), 0) AS total_duration_ms
                FROM tracks
                GROUP BY album
                ORDER BY album COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def list_artists(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT artist AS name,
                       COUNT(*) AS track_count,
                       COUNT(DISTINCT album) AS album_count,
                       MIN(artwork_hash) AS artwork_hash
                FROM tracks
                GROUP BY artist
                ORDER BY artist COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def list_genres(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT COALESCE(NULLIF(genre, ''), 'Unknown Genre') AS name,
                       COUNT(*) AS track_count
                FROM tracks
                GROUP BY name
                ORDER BY name COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def get_waveform(self, track_id: int) -> Optional[list[int]]:
        with self._lock:
            row = self._conn.execute("SELECT peaks FROM waveforms WHERE track_id = ?", (track_id,)).fetchone()
            if not row:
                return None
            return list(bytes(row["peaks"]))

    def save_waveform(self, track_id: int, peaks: list[int]) -> None:
        blob = bytes(max(0, min(255, int(p))) for p in peaks)
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO waveforms(track_id, sample_count, peaks)
                VALUES (?, ?, ?)
                ON CONFLICT(track_id) DO UPDATE SET sample_count = excluded.sample_count, peaks = excluded.peaks
                """,
                (track_id, len(peaks), blob),
            )
            self._conn.commit()

    def update_rating(self, track_id: int, rating: int) -> None:
        with self._lock:
            self._conn.execute("UPDATE tracks SET rating = ? WHERE id = ?", (max(0, min(5, rating)), track_id))
            self._conn.commit()

    def increment_play_count(self, track_id: int) -> None:
        now = int(time.time())
        with self._lock:
            self._conn.execute(
                "UPDATE tracks SET play_count = play_count + 1, last_played_at = ? WHERE id = ?",
                (now, track_id),
            )
            self._conn.commit()

    def set_lyrics_offset(self, track_id: int, offset_ms: int) -> None:
        with self._lock:
            self._conn.execute("UPDATE tracks SET lyrics_offset_ms = ? WHERE id = ?", (offset_ms, track_id))
            self._conn.commit()

    def list_eq_presets(self) -> list[EqPreset]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM eq_presets ORDER BY is_builtin DESC, name COLLATE NOCASE ASC"
            ).fetchall()
            presets: list[EqPreset] = []
            for r in rows:
                bands = [EqBand(**b) for b in json.loads(r["bands_json"])]
                presets.append(
                    EqPreset(
                        id=int(r["id"]),
                        name=r["name"],
                        is_builtin=bool(r["is_builtin"]),
                        mode=r["mode"],
                        preamp_db=float(r["preamp_db"]),
                        bass_knob=float(r["bass_knob"]),
                        treble_knob=float(r["treble_knob"]),
                        stereo_expand=float(r["stereo_expand"]),
                        limiter_enabled=bool(r["limiter_enabled"]),
                        bands=bands,
                    )
                )
            return presets

    def save_eq_preset(self, preset: EqPreset) -> EqPreset:
        with self._lock:
            bands_json = json.dumps([b.model_dump() for b in preset.bands])
            self._conn.execute(
                """
                INSERT INTO eq_presets(name, is_builtin, mode, preamp_db, bass_knob, treble_knob, stereo_expand, limiter_enabled, bands_json)
                VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(name) DO UPDATE SET
                    mode = excluded.mode,
                    preamp_db = excluded.preamp_db,
                    bass_knob = excluded.bass_knob,
                    treble_knob = excluded.treble_knob,
                    stereo_expand = excluded.stereo_expand,
                    limiter_enabled = excluded.limiter_enabled,
                    bands_json = excluded.bands_json
                """,
                (
                    preset.name,
                    preset.mode,
                    preset.preamp_db,
                    preset.bass_knob,
                    preset.treble_knob,
                    preset.stereo_expand,
                    1 if preset.limiter_enabled else 0,
                    bands_json,
                ),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT id FROM eq_presets WHERE name = ?", (preset.name,)).fetchone()
            preset.id = int(row["id"])
            return preset

    def delete_eq_preset(self, name: str) -> None:
        with self._lock:
            self._conn.execute("DELETE FROM eq_presets WHERE name = ? AND is_builtin = 0", (name,))
            self._conn.commit()

    def bind_device_preset(self, device_id: str, device_name: str, preset_name: str) -> None:
        with self._lock:
            row = self._conn.execute("SELECT id FROM eq_presets WHERE name = ?", (preset_name,)).fetchone()
            if not row:
                return
            self._conn.execute(
                """
                INSERT INTO device_preset_bindings(device_id, device_name, preset_id)
                VALUES (?, ?, ?)
                ON CONFLICT(device_id) DO UPDATE SET device_name = excluded.device_name, preset_id = excluded.preset_id
                """,
                (device_id, device_name, int(row["id"])),
            )
            self._conn.commit()

    def get_device_preset(self, device_id: str) -> Optional[EqPreset]:
        with self._lock:
            row = self._conn.execute(
                """
                SELECT p.* FROM device_preset_bindings b
                JOIN eq_presets p ON p.id = b.preset_id
                WHERE b.device_id = ?
                """,
                (device_id,),
            ).fetchone()
            if not row:
                return None
            return EqPreset(
                id=int(row["id"]),
                name=row["name"],
                is_builtin=bool(row["is_builtin"]),
                mode=row["mode"],
                preamp_db=float(row["preamp_db"]),
                bass_knob=float(row["bass_knob"]),
                treble_knob=float(row["treble_knob"]),
                stereo_expand=float(row["stereo_expand"]),
                limiter_enabled=bool(row["limiter_enabled"]),
                bands=[EqBand(**b) for b in json.loads(row["bands_json"])],
            )

    def list_playlists(self) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT p.id, p.name, p.created_at, p.updated_at, COUNT(pi.track_id) AS track_count
                FROM playlists p
                LEFT JOIN playlist_items pi ON pi.playlist_id = p.id
                GROUP BY p.id
                ORDER BY p.name COLLATE NOCASE ASC
                """
            ).fetchall()
            return [dict(r) for r in rows]

    def create_playlist(self, name: str) -> dict[str, Any]:
        now = int(time.time())
        with self._lock:
            self._conn.execute(
                "INSERT OR IGNORE INTO playlists(name, created_at, updated_at) VALUES (?, ?, ?)",
                (name, now, now),
            )
            self._conn.commit()
            row = self._conn.execute("SELECT * FROM playlists WHERE name = ?", (name,)).fetchone()
            return dict(row)

    def add_to_playlist(self, playlist_id: int, track_id: int) -> None:
        now = int(time.time())
        with self._lock:
            pos_row = self._conn.execute(
                "SELECT COALESCE(MAX(position), -1) + 1 AS next_pos FROM playlist_items WHERE playlist_id = ?",
                (playlist_id,),
            ).fetchone()
            self._conn.execute(
                "INSERT INTO playlist_items(playlist_id, position, track_id) VALUES (?, ?, ?)",
                (playlist_id, int(pos_row["next_pos"]), track_id),
            )
            self._conn.execute("UPDATE playlists SET updated_at = ? WHERE id = ?", (now, playlist_id))
            self._conn.commit()

    def get_playlist_tracks(self, playlist_id: int) -> list[dict[str, Any]]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT t.* FROM playlist_items pi
                JOIN tracks t ON t.id = pi.track_id
                WHERE pi.playlist_id = ?
                ORDER BY pi.position ASC
                """,
                (playlist_id,),
            ).fetchall()
            return [dict(r) for r in rows]
