from __future__ import annotations

import hashlib
import io
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Callable, Optional

from mutagen import File as MutagenFile
from PIL import Image

from .database import LibraryDatabase
from .decoders import SUPPORTED_AUDIO_EXTENSIONS, extract_waveform_peaks, parse_cue_sheet

_FOLDER_ART_NAMES = ("cover.jpg", "cover.png", "folder.jpg", "folder.png", "front.jpg", "front.png", "album.jpg", "album.png")


def _parse_float_db(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    s = str(raw[0] if isinstance(raw, (list, tuple)) else raw).strip().lower()
    s = s.replace("db", "").strip()
    try:
        return float(s)
    except ValueError:
        return None


def _parse_float(raw: Any) -> Optional[float]:
    if raw is None:
        return None
    s = str(raw[0] if isinstance(raw, (list, tuple)) else raw).strip()
    try:
        return float(s)
    except ValueError:
        return None


def _parse_int_slash(raw: Any) -> Optional[int]:
    if raw is None:
        return None
    if isinstance(raw, (list, tuple)) and raw:
        val = raw[0]
        if isinstance(val, tuple) and val:
            return int(val[0]) if val[0] else None
        raw = val
    s = str(raw).split("/")[0].strip()
    try:
        return int(s)
    except ValueError:
        return None


def _extract_colors_from_bytes(img_bytes: bytes) -> tuple[str, str]:
    try:
        im = Image.open(io.BytesIO(img_bytes)).convert("RGB")
        im.thumbnail((64, 64))
        pal = im.quantize(colors=6, method=Image.Quantize.MEDIANCUT).convert("RGB")
        colors = pal.getcolors(maxcolors=64) or []
        colors.sort(key=lambda x: x[0], reverse=True)
        # Pick rich vibrant tones suitable for Poweramp dark ambient glow
        best = []
        for _, rgb in colors:
            r, g, b = rgb
            mx, mn = max(r, g, b), min(r, g, b)
            sat = (mx - mn) / max(1, mx)
            lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
            score = sat * 1.8 + (1.0 - abs(lum - 0.52))
            best.append((score, rgb))
        best.sort(key=lambda x: x[0], reverse=True)

        def _fmt(rgb: tuple[int, int, int], fallback: str) -> str:
            r, g, b = rgb
            lum = 0.299 * r + 0.587 * g + 0.114 * b
            if lum < 138.0:
                boost = (138.0 - lum) / max(1.0, 255.0 - lum)
                r = min(255, int(r + (255 - r) * boost))
                g = min(255, int(g + (255 - g) * boost))
                b = min(255, int(b + (255 - b) * boost))
            return f"#{r:02x}{g:02x}{b:02x}"

        dom = _fmt(best[0][1], "#ff9e2c") if best else "#ff9e2c"
        sec = _fmt(best[1][1], "#38bdf8") if len(best) > 1 else dom
        return dom, sec
    except Exception:
        return "#ff9e2c", "#38bdf8"


def _extract_cover_bytes(audio: Any, audio_path: Path) -> Optional[bytes]:
    if audio is not None:
        # FLAC
        pics = getattr(audio, "pictures", None)
        if pics:
            return bytes(pics[0].data)
        tags = getattr(audio, "tags", None)
        if tags is not None:
            # ID3 APIC
            if hasattr(tags, "getall"):
                apics = tags.getall("APIC")
                if apics:
                    return bytes(apics[0].data)
            # MP4 covr
            if "covr" in tags and tags["covr"]:
                return bytes(tags["covr"][0])
            # Vorbis METADATA_BLOCK_PICTURE
            if "metadata_block_picture" in tags and tags["metadata_block_picture"]:
                import base64
                from mutagen.flac import Picture

                try:
                    pic = Picture(base64.b64decode(tags["metadata_block_picture"][0]))
                    return bytes(pic.data)
                except Exception:
                    pass
            # ASF WM/Picture
            if "WM/Picture" in tags and tags["WM/Picture"]:
                raw = tags["WM/Picture"][0].value
                # Skip ASF header heuristically to JPEG/PNG magic
                for sig in (b"\xff\xd8\xff", b"\x89PNG\r\n\x1a\n"):
                    idx = raw.find(sig)
                    if idx != -1:
                        return raw[idx:]

    for fname in _FOLDER_ART_NAMES:
        cand = audio_path.parent / fname
        if cand.is_file():
            try:
                return cand.read_bytes()
            except Exception:
                pass
    return None


class LibraryScanner:
    def __init__(self, db: LibraryDatabase, artwork_cache_dir: Path):
        self.db = db
        self.artwork_cache_dir = artwork_cache_dir
        self.artwork_cache_dir.mkdir(parents=True, exist_ok=True)

    def _cache_artwork(self, img_bytes: bytes) -> tuple[str, str, str]:
        h = hashlib.sha256(img_bytes).hexdigest()[:24]
        out_path = self.artwork_cache_dir / f"{h}.jpg"
        dom, sec = _extract_colors_from_bytes(img_bytes)
        if not out_path.is_file():
            try:
                im = Image.open(io.BytesIO(img_bytes)).convert("RGB")
                im.thumbnail((720, 720), Image.Resampling.LANCZOS)
                im.save(out_path, format="JPEG", quality=92)
            except Exception:
                return h, dom, sec
        return h, dom, sec

    def _inspect_audio_file(self, file_path: Path, folder_id: int) -> Optional[dict[str, Any]]:
        stat = file_path.stat()
        ext = file_path.suffix.lower()
        codec_map = {
            ".flac": "FLAC",
            ".alac": "ALAC",
            ".wav": "WAV",
            ".wave": "WAV",
            ".aiff": "AIFF",
            ".aif": "AIFF",
            ".aifc": "AIFF",
            ".wv": "WavPack",
            ".ape": "APE",
            ".tta": "TTA",
            ".dsf": "DSD",
            ".dff": "DSD",
            ".opus": "OPUS",
            ".ogg": "VORBIS",
            ".oga": "VORBIS",
            ".m4a": "AAC/ALAC",
            ".aac": "AAC",
            ".mp3": "MP3",
            ".mpc": "MPC",
            ".wma": "WMA",
        }
        codec = codec_map.get(ext, ext.lstrip(".").upper())

        audio = None
        try:
            audio = MutagenFile(str(file_path))
        except Exception:
            audio = None

        sample_rate = 44100
        bit_depth = 16
        channels = 2
        bitrate_kbps = 0
        duration_ms = 0

        if audio is not None and getattr(audio, "info", None) is not None:
            info = audio.info
            sample_rate = int(getattr(info, "sample_rate", 44100) or 44100)
            channels = int(getattr(info, "channels", 2) or 2)
            bit_depth = int(getattr(info, "bits_per_sample", 0) or 0)
            bitrate_kbps = int((getattr(info, "bitrate", 0) or 0) / 1000)
            duration_ms = int((getattr(info, "length", 0.0) or 0.0) * 1000)
            if type(info).__name__.lower().startswith("alac"):
                codec = "ALAC"

        if duration_ms <= 0:
            try:
                import av
                with av.open(str(file_path)) as c:
                    s = next((st for st in c.streams if st.type == "audio"), None)
                    if s:
                        sample_rate = int(s.rate or 44100)
                        channels = int(s.channels or 2)
                        if c.duration:
                            duration_ms = int((c.duration / av.time_base) * 1000)
                        if s.bit_rate:
                            bitrate_kbps = int(s.bit_rate / 1000)
            except Exception:
                pass

        if bit_depth <= 0:
            bit_depth = 1 if codec == "DSD" else (24 if codec in ("FLAC", "ALAC", "WAV", "AIFF", "WavPack", "APE") else 16)
        if bitrate_kbps <= 0 and duration_ms > 0:
            bitrate_kbps = int((stat.st_size * 8) / max(1, duration_ms))

        title = file_path.stem
        artist = "Unknown Artist"
        album_artist = None
        album = file_path.parent.name or "Unknown Album"
        genre = None
        track_number = None
        disc_number = None
        year = None
        rg_tg = rg_tp = rg_ag = rg_ap = None
        has_embedded_lyrics = 0

        tags = getattr(audio, "tags", None) if audio is not None else None
        if tags is not None:
            lower_tags = {str(k).lower(): v for k, v in tags.items()} if hasattr(tags, "items") else {}

            def _pick(*keys: str) -> Optional[str]:
                for k in keys:
                    v = lower_tags.get(k.lower())
                    if v is not None:
                        val = v[0] if isinstance(v, (list, tuple)) else v
                        s = str(val).strip()
                        if s:
                            return s
                return None

            title = _pick("title", "TIT2", "\xa9nam", "Title") or title
            artist = _pick("artist", "TPE1", "\xa9ART", "Author") or artist
            album_artist = _pick("albumartist", "album_artist", "TPE2", "aART")
            album = _pick("album", "TALB", "\xa9alb", "WM/AlbumTitle") or album
            genre = _pick("genre", "TCON", "\xa9gen", "WM/Genre")
            track_number = _parse_int_slash(
                lower_tags.get("tracknumber") or lower_tags.get("trck") or lower_tags.get("trkn")
            )
            disc_number = _parse_int_slash(
                lower_tags.get("discnumber") or lower_tags.get("tpos") or lower_tags.get("disk")
            )
            yr_str = _pick("date", "year", "TDRC", "TYER", "\xa9day", "WM/Year")
            if yr_str:
                try:
                    year = int(yr_str[:4])
                except ValueError:
                    pass

            rg_tg = _parse_float_db(lower_tags.get("replaygain_track_gain") or lower_tags.get("txxx:replaygain_track_gain"))
            rg_tp = _parse_float(lower_tags.get("replaygain_track_peak") or lower_tags.get("txxx:replaygain_track_peak"))
            rg_ag = _parse_float_db(lower_tags.get("replaygain_album_gain") or lower_tags.get("txxx:replaygain_album_gain"))
            rg_ap = _parse_float(lower_tags.get("replaygain_album_peak") or lower_tags.get("txxx:replaygain_album_peak"))

            if any(k in lower_tags for k in ("lyrics", "syncedlyrics", "unsyncedlyrics", "\xa9lyr")) or (
                hasattr(tags, "getall") and (tags.getall("SYLT") or tags.getall("USLT"))
            ):
                has_embedded_lyrics = 1

        artwork_hash = None
        dom_color = "#ff9e2c"
        sec_color = "#38bdf8"
        cover_bytes = _extract_cover_bytes(audio, file_path)
        if cover_bytes:
            artwork_hash, dom_color, sec_color = self._cache_artwork(cover_bytes)

        return {
            "folder_id": folder_id,
            "file_path": str(file_path),
            "file_size": stat.st_size,
            "mtime_ns": stat.st_mtime_ns,
            "cue_sheet_path": None,
            "cue_index_start_ms": None,
            "cue_index_end_ms": None,
            "title": title,
            "artist": artist,
            "album_artist": album_artist,
            "album": album,
            "genre": genre,
            "track_number": track_number,
            "disc_number": disc_number,
            "year": year,
            "duration_ms": duration_ms,
            "codec": codec,
            "sample_rate": sample_rate,
            "bit_depth": bit_depth,
            "channels": channels,
            "bitrate_kbps": bitrate_kbps,
            "rg_track_gain_db": rg_tg,
            "rg_track_peak": rg_tp,
            "rg_album_gain_db": rg_ag,
            "rg_album_peak": rg_ap,
            "added_at": int(time.time()),
            "artwork_hash": artwork_hash,
            "dominant_color": dom_color,
            "secondary_color": sec_color,
            "has_embedded_lyrics": has_embedded_lyrics,
        }

    def scan_directory(
        self,
        root_dir: str,
        progress_cb: Optional[Callable[[dict[str, Any]], None]] = None,
    ) -> dict[str, Any]:
        root_path = Path(root_dir).resolve()
        if not root_path.is_dir():
            raise FileNotFoundError(f"Folder not found: {root_dir}")

        root_id = self.db.upsert_folder(str(root_path), root_path.name or str(root_path), None, is_root=True)
        folder_ids: dict[str, int] = {str(root_path): root_id}

        audio_files: list[tuple[Path, int]] = []
        cue_files: list[tuple[Path, int]] = []

        for dirpath, _, filenames in os.walk(root_path):
            dp = Path(dirpath).resolve()
            parent_id = folder_ids.get(str(dp.parent), root_id) if dp != root_path else None
            fid = self.db.upsert_folder(str(dp), dp.name or str(dp), parent_id, is_root=(dp == root_path))
            folder_ids[str(dp)] = fid
            for fn in filenames:
                p = dp / fn
                ext = p.suffix.lower()
                if ext == ".cue":
                    cue_files.append((p, fid))
                elif ext in SUPPORTED_AUDIO_EXTENSIONS:
                    audio_files.append((p, fid))

        # Parse CUE sheets first to register virtual sub-tracks cleanly
        cue_referenced_audio: set[str] = set()
        valid_paths: set[str] = set()
        indexed = 0
        skipped = 0

        for cue_path, fid in cue_files:
            subtracks = parse_cue_sheet(cue_path)
            for st in subtracks:
                audio_p = Path(st["file_path"])
                cue_referenced_audio.add(str(audio_p.resolve()))
                virtual_key = f"{audio_p.resolve()}#cue:{st['track_number']}"
                if self.db.is_path_excluded(virtual_key):
                    continue
                valid_paths.add(virtual_key)
                base_meta = self._inspect_audio_file(audio_p, fid)
                if base_meta:
                    start_ms = st["start_ms"]
                    end_ms = st["end_ms"] or base_meta["duration_ms"]
                    base_meta["file_path"] = virtual_key
                    base_meta["cue_sheet_path"] = str(cue_path)
                    base_meta["cue_index_start_ms"] = start_ms
                    base_meta["cue_index_end_ms"] = end_ms
                    base_meta["title"] = st["title"]
                    base_meta["artist"] = st["artist"]
                    base_meta["album"] = st["album"]
                    base_meta["album_artist"] = st["album_artist"]
                    base_meta["track_number"] = st["track_number"]
                    base_meta["duration_ms"] = max(0, end_ms - start_ms)
                    tid = self.db.upsert_track(base_meta)
                    if self.db.get_waveform(tid) is None:
                        peaks = extract_waveform_peaks(str(audio_p), start_ms, end_ms)
                        self.db.save_waveform(tid, peaks)
                    indexed += 1

        pending_files: list[tuple[Path, int]] = []
        for p, fid in audio_files:
            rp = str(p.resolve())
            if rp in cue_referenced_audio or self.db.is_path_excluded(rp):
                continue
            valid_paths.add(rp)
            mtime_ns = p.stat().st_mtime_ns
            existing_mtime = self.db.get_track_mtime(rp)
            if existing_mtime == mtime_ns:
                skipped += 1
            else:
                pending_files.append((p, fid))

        total = len(pending_files)
        with ThreadPoolExecutor(max_workers=6) as pool:
            futures = [pool.submit(self._inspect_audio_file, p, fid) for p, fid in pending_files]
            for idx, fut in enumerate(futures):
                meta = fut.result()
                if meta is not None:
                    tid = self.db.upsert_track(meta)
                    if self.db.get_waveform(tid) is None:
                        peaks = extract_waveform_peaks(meta["file_path"])
                        self.db.save_waveform(tid, peaks)
                    indexed += 1
                if progress_cb and (idx % 10 == 0 or idx + 1 == total):
                    progress_cb({"scanned": idx + 1, "total": total, "indexed": indexed})

        pruned = self.db.prune_missing_tracks_in_root(str(root_path), valid_paths)
        return {"root": str(root_path), "indexed": indexed, "skipped": skipped, "pruned": pruned}
