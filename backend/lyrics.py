from __future__ import annotations

import re
from pathlib import Path
from typing import Optional

from charset_normalizer import from_bytes
from mutagen import File as MutagenFile
from mutagen.id3 import ID3

from .models import LyricLine, LyricWord, LyricsDocument

_LINE_TS_RE = re.compile(r"\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]")
_WORD_TS_RE = re.compile(r"<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>")
_OFFSET_RE = re.compile(r"^\[offset:\s*([+-]?\d+)\s*\]$", re.IGNORECASE)
_META_TAG_RE = re.compile(r"^\[(?:ar|ti|al|au|by|length|re|ve|id):.*\]$", re.IGNORECASE)


def _ts_to_ms(minutes: str, seconds: str, frac: Optional[str]) -> int:
    m = int(minutes)
    s = int(seconds)
    ms = 0
    if frac:
        if len(frac) == 1:
            ms = int(frac) * 100
        elif len(frac) == 2:
            ms = int(frac) * 10
        else:
            ms = int(frac[:3])
    return (m * 60 + s) * 1000 + ms


def decode_bytes_offline(raw: bytes) -> tuple[str, str]:
    """Decode local lyric bytes offline without mojibake (UTF-8 BOM -> UTF-8 -> charset_normalizer)."""
    if not raw:
        return "", "utf-8"
    if raw.startswith(b"\xef\xbb\xbf"):
        return raw[3:].decode("utf-8", errors="replace"), "utf-8-sig"
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace"), "utf-16"
    try:
        return raw.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        best = from_bytes(raw).best()
        if best is not None:
            return str(best), best.encoding or "detected"
        return raw.decode("latin-1", errors="replace"), "latin-1"


def parse_lrc_text(raw_text: str, track_id: int, source_type: str, source_path: Optional[str], encoding: str, db_offset_ms: int) -> LyricsDocument:
    """Parse standard .lrc, Enhanced .elrc (<mm:ss.xx> words), or plain unsynced text."""
    lines_out: list[LyricLine] = []
    file_offset_ms = 0
    has_timestamps = False
    has_word_timestamps = False

    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    for raw_line in normalized.split("\n"):
        stripped = raw_line.strip()
        if not stripped:
            continue

        offset_match = _OFFSET_RE.match(stripped)
        if offset_match:
            try:
                file_offset_ms = int(offset_match.group(1))
            except ValueError:
                pass
            continue

        if _META_TAG_RE.match(stripped):
            continue

        ts_matches = list(_LINE_TS_RE.finditer(stripped))
        if ts_matches:
            has_timestamps = True
            body = _LINE_TS_RE.sub("", stripped).strip()
            words: list[LyricWord] = []
            word_matches = list(_WORD_TS_RE.finditer(body))
            if word_matches:
                has_word_timestamps = True
                for idx, wm in enumerate(word_matches):
                    w_start = _ts_to_ms(wm.group(1), wm.group(2), wm.group(3))
                    text_start = wm.end()
                    text_end = word_matches[idx + 1].start() if idx + 1 < len(word_matches) else len(body)
                    words.append(LyricWord(start_ms=w_start, text=body[text_start:text_end]))
                clean_body = _WORD_TS_RE.sub("", body).strip()
            else:
                clean_body = body

            for tm in ts_matches:
                ts_ms = _ts_to_ms(tm.group(1), tm.group(2), tm.group(3))
                lines_out.append(LyricLine(timestamp_ms=ts_ms, text=clean_body, words=words))

    if has_timestamps:
        lines_out.sort(key=lambda ln: ln.timestamp_ms if ln.timestamp_ms is not None else 0)
        return LyricsDocument(
            track_id=track_id,
            synced=True,
            enhanced=has_word_timestamps,
            source_type=source_type,
            source_path=source_path,
            encoding=encoding,
            offset_ms=db_offset_ms if db_offset_ms != 0 else file_offset_ms,
            raw_text=raw_text,
            lines=lines_out,
        )

    # Unsynchronized plain lyrics fallback
    plain_lines = [LyricLine(timestamp_ms=None, text=ln.rstrip()) for ln in normalized.split("\n")]
    # Trim leading/trailing completely empty lines
    while plain_lines and not plain_lines[0].text.strip():
        plain_lines.pop(0)
    while plain_lines and not plain_lines[-1].text.strip():
        plain_lines.pop()

    return LyricsDocument(
        track_id=track_id,
        synced=False,
        enhanced=False,
        source_type=source_type,
        source_path=source_path,
        encoding=encoding,
        offset_ms=db_offset_ms,
        raw_text=raw_text,
        lines=plain_lines,
    )


def _extract_embedded_lyrics(file_path: Path) -> tuple[Optional[LyricsDocument], Optional[tuple[str, str]]]:
    """
    Inspect embedded audio metadata for synchronized first, then unsynchronized lyrics.
    Returns (synced_doc, (unsynced_text, unsynced_source_type)).
    """
    try:
        audio = MutagenFile(str(file_path))
    except Exception:
        return None, None
    if audio is None:
        return None, None

    unsynced_candidate: Optional[tuple[str, str]] = None

    # 1. ID3v2 frames (MP3 / AIFF / WAV / DSF)
    tags = getattr(audio, "tags", None)
    if isinstance(tags, ID3) or (hasattr(tags, "getall")):
        try:
            sylt_frames = tags.getall("SYLT")
            if sylt_frames:
                frame = sylt_frames[0]
                if getattr(frame, "format", 2) == 2 and getattr(frame, "text", None):
                    # format=2 means timestamps are in milliseconds
                    lines = [
                        LyricLine(timestamp_ms=int(ts), text=str(txt).strip())
                        for txt, ts in frame.text
                    ]
                    lines.sort(key=lambda ln: ln.timestamp_ms or 0)
                    raw_lrc = "\n".join(
                        f"[{ (ln.timestamp_ms or 0)//60000:02d}:{((ln.timestamp_ms or 0)%60000)/1000:05.2f}]{ln.text}"
                        for ln in lines
                    )
                    return (
                        LyricsDocument(
                            track_id=0,
                            synced=True,
                            source_type="embedded_sylt",
                            source_path=str(file_path),
                            raw_text=raw_lrc,
                            lines=lines,
                        ),
                        None,
                    )
        except Exception:
            pass

        try:
            uslt_frames = tags.getall("USLT")
            if uslt_frames and getattr(uslt_frames[0], "text", None):
                txt = str(uslt_frames[0].text)
                if _LINE_TS_RE.search(txt):
                    return parse_lrc_text(txt, 0, "embedded_uslt_synced", str(file_path), "utf-8", 0), None
                unsynced_candidate = (txt, "embedded_uslt")
        except Exception:
            pass

    # 2. Vorbis / FLAC / Opus / APEv2 / MP4 dict-like tags
    if tags is not None and hasattr(tags, "items"):
        lower_map = {str(k).lower(): v for k, v in tags.items()}
        key_candidates = [
            ("syncedlyrics", "embedded_vorbis"),
            ("lyrics", "embedded_vorbis"),
            ("unsyncedlyrics", "embedded_vorbis"),
            ("\xa9lyr", "embedded_mp4"),
        ]
        for key, src_label in key_candidates:
            val = lower_map.get(key.lower())
            if not val:
                continue
            text_val = "\n".join(str(x) for x in val) if isinstance(val, (list, tuple)) else str(val)
            if not text_val.strip():
                continue
            if _LINE_TS_RE.search(text_val):
                return parse_lrc_text(text_val, 0, src_label, str(file_path), "utf-8", 0), None
            if unsynced_candidate is None:
                unsynced_candidate = (text_val, src_label)

    return None, unsynced_candidate


def resolve_lyrics_offline(
    track_id: int,
    file_path_str: str,
    artist: str,
    title: str,
    db_offset_ms: int = 0,
    custom_lyrics_dirs: Optional[list[str]] = None,
) -> LyricsDocument:
    """
    Strictly offline lyrics resolution waterfall (zero network access):
      1. Embedded synchronized tags (SYLT / synced Vorbis / MP4 ©lyr / APEv2)
      2. Local sidecar .elrc / .lrc files (track directory + custom local lyrics folder)
      3. Local sidecar .txt plain text file
      4. Embedded unsynchronized tags (USLT / plain LYRICS)
    """
    file_path = Path(file_path_str)
    stem = file_path.stem
    parent = file_path.parent

    # Step 1: Embedded Synced
    synced_embedded, unsynced_embedded = _extract_embedded_lyrics(file_path)
    if synced_embedded is not None:
        synced_embedded.track_id = track_id
        synced_embedded.offset_ms = db_offset_ms
        return synced_embedded

    # Step 2: Sidecar .elrc / .lrc
    search_dirs = [parent]
    if custom_lyrics_dirs:
        for d in custom_lyrics_dirs:
            p = Path(d)
            if p.is_dir() and p not in search_dirs:
                search_dirs.append(p)

    safe_artist_title = f"{artist} - {title}".strip(" -")
    sidecar_candidates: list[tuple[Path, str]] = []
    for d in search_dirs:
        sidecar_candidates.append((d / f"{stem}.elrc", "sidecar_elrc"))
        sidecar_candidates.append((d / f"{stem}.lrc", "sidecar_lrc"))
        if safe_artist_title:
            sidecar_candidates.append((d / f"{safe_artist_title}.elrc", "sidecar_elrc"))
            sidecar_candidates.append((d / f"{safe_artist_title}.lrc", "sidecar_lrc"))

    for cand_path, src_type in sidecar_candidates:
        if cand_path.is_file():
            raw_bytes = cand_path.read_bytes()
            text, enc = decode_bytes_offline(raw_bytes)
            return parse_lrc_text(text, track_id, src_type, str(cand_path), enc, db_offset_ms)

    # Step 3: Sidecar .txt
    for d in search_dirs:
        txt_path = d / f"{stem}.txt"
        if txt_path.is_file():
            raw_bytes = txt_path.read_bytes()
            text, enc = decode_bytes_offline(raw_bytes)
            return parse_lrc_text(text, track_id, "sidecar_txt", str(txt_path), enc, db_offset_ms)

    # Step 4: Embedded Unsynced
    if unsynced_embedded is not None:
        raw_txt, src_type = unsynced_embedded
        return parse_lrc_text(raw_txt, track_id, src_type, str(file_path), "utf-8", db_offset_ms)

    return LyricsDocument(
        track_id=track_id,
        synced=False,
        source_type="none",
        offset_ms=db_offset_ms,
        lines=[],
    )


def save_lrc_offset_to_file(lrc_path_str: str, offset_ms: int) -> bool:
    """Persist [offset:±ms] header directly into a local .lrc/.elrc sidecar file."""
    lrc_path = Path(lrc_path_str)
    if not lrc_path.is_file() or lrc_path.suffix.lower() not in (".lrc", ".elrc"):
        return False
    text, _ = decode_bytes_offline(lrc_path.read_bytes())
    lines = text.replace("\r\n", "\n").split("\n")
    new_lines: list[str] = []
    replaced = False
    for ln in lines:
        if _OFFSET_RE.match(ln.strip()):
            new_lines.append(f"[offset:{offset_ms}]")
            replaced = True
        else:
            new_lines.append(ln)
    if not replaced:
        new_lines.insert(0, f"[offset:{offset_ms}]")
    lrc_path.write_text("\n".join(new_lines), encoding="utf-8")
    return True


def save_sidecar_lyrics(audio_file_path: str, content: str, as_lrc: bool = True) -> Path:
    """Save local pasted/edited lyrics directly next to the audio file as .lrc or .txt."""
    audio_path = Path(audio_file_path)
    ext = ".lrc" if as_lrc or _LINE_TS_RE.search(content) else ".txt"
    target = audio_path.with_suffix(ext)
    target.write_text(content, encoding="utf-8")
    return target
