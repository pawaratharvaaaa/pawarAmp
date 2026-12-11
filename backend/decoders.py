from __future__ import annotations

import math
import re
import threading
from pathlib import Path
from typing import Optional

import av
import numpy as np
import soundfile as sf

SUPPORTED_AUDIO_EXTENSIONS = {
    ".flac", ".alac", ".wav", ".wave", ".aiff", ".aif", ".aifc",
    ".wv", ".ape", ".tta", ".dsf", ".dff",
    ".opus", ".ogg", ".oga", ".m4a", ".aac", ".mp3", ".mpc", ".wma",
}

_SOUNDFILE_EXTENSIONS = {".flac", ".wav", ".wave", ".aiff", ".aif", ".aifc", ".ogg", ".oga"}


class AudioFrameStream:
    """
    Unified streaming 64-bit float64 PCM decoder supporting:
      - Fast native libsndfile (FLAC, WAV, AIFF, OGG)
      - Universal PyAV / FFmpeg fallback (ALAC, WavPack, APE, TTA, DSD, Opus, AAC, MP3, MPC, WMA)
      - CUE sub-track virtual boundaries (start_ms .. end_ms)
    """

    def __init__(
        self,
        file_path: str,
        start_ms: Optional[int] = None,
        end_ms: Optional[int] = None,
    ):
        self.file_path = file_path
        self.start_ms = max(0, start_ms or 0)
        self.end_ms = end_ms
        self._lock = threading.Lock()
        self._sf: Optional[sf.SoundFile] = None
        self._container: Optional[av.container.InputContainer] = None
        self._stream: Optional[av.audio.AudioStream] = None
        self._resampler: Optional[av.AudioResampler] = None
        self._packet_iter = None
        self._pending_buf = np.zeros((0, 2), dtype=np.float64)
        self._closed = False

        self.sample_rate = 44100
        self.channels = 2
        self.total_frames = 0
        self.current_frame = 0
        self.start_frame = 0
        self.end_frame: Optional[int] = None

        self._open()

    def _open(self) -> None:
        ext = Path(self.file_path).suffix.lower()
        if ext in _SOUNDFILE_EXTENSIONS:
            try:
                f = sf.SoundFile(self.file_path, mode="r")
                self._sf = f
                self.sample_rate = int(f.samplerate)
                self.channels = max(1, min(2, int(f.channels))) if f.channels <= 2 else int(f.channels)
                self._raw_channels = int(f.channels)
                self.total_frames = int(f.frames)
                self.start_frame = int((self.start_ms / 1000.0) * self.sample_rate)
                if self.end_ms is not None and self.end_ms > self.start_ms:
                    self.end_frame = min(self.total_frames, int((self.end_ms / 1000.0) * self.sample_rate))
                if self.start_frame > 0:
                    f.seek(min(self.start_frame, max(0, self.total_frames - 1)))
                self.current_frame = self.start_frame
                return
            except Exception:
                if self._sf is not None:
                    try:
                        self._sf.close()
                    except Exception:
                        pass
                    self._sf = None

        # PyAV universal decoder (ALAC, MP3, AAC, Opus, DSD, APE, WavPack, etc.)
        container = av.open(self.file_path)
        audio_stream = next((s for s in container.streams if s.type == "audio"), None)
        if audio_stream is None:
            container.close()
            raise ValueError(f"No audio stream found in {self.file_path}")
        audio_stream.thread_type = "AUTO"
        self._container = container
        self._stream = audio_stream
        self.sample_rate = int(audio_stream.rate or 44100)
        self.channels = 2 if (audio_stream.channels or 2) >= 2 else 1
        self._resampler = av.AudioResampler(
            format="dblp",  # Planar IEEE-754 64-bit float!
            layout="stereo" if self.channels == 2 else "mono",
            rate=self.sample_rate,
        )
        if audio_stream.duration is not None and audio_stream.time_base is not None:
            dur_s = float(audio_stream.duration * audio_stream.time_base)
            self.total_frames = int(dur_s * self.sample_rate)
        elif container.duration is not None:
            self.total_frames = int((container.duration / av.time_base) * self.sample_rate)

        self.start_frame = int((self.start_ms / 1000.0) * self.sample_rate)
        if self.end_ms is not None and self.end_ms > self.start_ms:
            self.end_frame = int((self.end_ms / 1000.0) * self.sample_rate)

        if self.start_ms > 0:
            self._seek_av_ms(self.start_ms)
        else:
            self._packet_iter = container.demux(audio_stream)
            self.current_frame = 0

    def _seek_av_ms(self, target_ms: int) -> None:
        if self._container is None or self._stream is None:
            return
        ts = int((target_ms / 1000.0) / float(self._stream.time_base)) if self._stream.time_base else int(target_ms * 1000)
        self._container.seek(max(0, ts), stream=self._stream, backward=True, any_frame=False)
        self._pending_buf = np.zeros((0, self.channels), dtype=np.float64)
        self._packet_iter = self._container.demux(self._stream)
        target_frame = int((target_ms / 1000.0) * self.sample_rate)

        # Trim exact pre-roll frames after keyframe seek for sample accuracy
        for packet in self._packet_iter:
            for frame in packet.decode():
                arr = self._convert_av_frame(frame)
                if arr.shape[0] == 0:
                    continue
                if frame.pts is not None and self._stream.time_base is not None:
                    frame_start_s = float(frame.pts * self._stream.time_base)
                    frame_start_idx = int(round(frame_start_s * self.sample_rate))
                else:
                    frame_start_idx = target_frame
                frame_end_idx = frame_start_idx + arr.shape[0]
                if frame_end_idx <= target_frame:
                    continue
                offset = max(0, target_frame - frame_start_idx)
                self._pending_buf = arr[offset:]
                self.current_frame = target_frame
                return
        self.current_frame = target_frame

    def _convert_av_frame(self, frame: av.AudioFrame) -> np.ndarray:
        if self._resampler is None:
            return np.zeros((0, self.channels), dtype=np.float64)
        resampled_frames = self._resampler.resample(frame)
        chunks = []
        for rf in resampled_frames:
            # Planar dblp -> shape (channels, samples) -> transpose to (samples, channels)
            arr = rf.to_ndarray()
            if arr.ndim == 2:
                chunks.append(arr.T.astype(np.float64, copy=False))
            else:
                chunks.append(arr.reshape(-1, self.channels).astype(np.float64, copy=False))
        if not chunks:
            return np.zeros((0, self.channels), dtype=np.float64)
        return np.vstack(chunks)

    def seek_ms(self, position_ms: int) -> None:
        with self._lock:
            if self._closed:
                return
            abs_ms = self.start_ms + max(0, int(position_ms))
            if self.end_ms is not None:
                abs_ms = min(abs_ms, self.end_ms)
            target_frame = int((abs_ms / 1000.0) * self.sample_rate)
            if self._sf is not None:
                clamped = min(max(0, target_frame), max(0, self.total_frames - 1))
                self._sf.seek(clamped)
                self.current_frame = clamped
            elif self._container is not None:
                self._seek_av_ms(abs_ms)

    def read_frames(self, num_frames: int) -> np.ndarray:
        """Read up to num_frames of normalized stereo/mono float64 PCM."""
        with self._lock:
            if self._closed or num_frames <= 0:
                return np.zeros((0, self.channels), dtype=np.float64)

            if self.end_frame is not None:
                remaining = self.end_frame - self.current_frame
                if remaining <= 0:
                    return np.zeros((0, self.channels), dtype=np.float64)
                num_frames = min(num_frames, remaining)

            if self._sf is not None:
                data = self._sf.read(num_frames, dtype="float64", always_2d=True)
                if data.shape[1] == 1 and self.channels == 2:
                    data = np.repeat(data, 2, axis=1)
                elif data.shape[1] > 2:
                    data = data[:, :2]
                self.current_frame += data.shape[0]
                return data

            # PyAV pull loop
            if self._container is None or self._packet_iter is None:
                return np.zeros((0, self.channels), dtype=np.float64)

            while self._pending_buf.shape[0] < num_frames:
                try:
                    packet = next(self._packet_iter)
                except StopIteration:
                    # Flush resampler
                    if self._resampler is not None:
                        flushed = self._resampler.resample(None)
                        for rf in flushed:
                            arr = rf.to_ndarray().T.astype(np.float64, copy=False)
                            self._pending_buf = np.vstack((self._pending_buf, arr))
                    break
                for frame in packet.decode():
                    arr = self._convert_av_frame(frame)
                    if arr.shape[0] > 0:
                        self._pending_buf = np.vstack((self._pending_buf, arr))

            take = min(num_frames, self._pending_buf.shape[0])
            if take == 0:
                return np.zeros((0, self.channels), dtype=np.float64)
            out = self._pending_buf[:take]
            self._pending_buf = self._pending_buf[take:]
            self.current_frame += take
            return out

    def position_ms(self) -> int:
        rel_frames = max(0, self.current_frame - self.start_frame)
        return int((rel_frames / max(1, self.sample_rate)) * 1000)

    def duration_ms(self) -> int:
        end_f = self.end_frame if self.end_frame is not None else self.total_frames
        return max(0, int(((end_f - self.start_frame) / max(1, self.sample_rate)) * 1000))

    def close(self) -> None:
        with self._lock:
            self._closed = True
            if self._sf is not None:
                try:
                    self._sf.close()
                except Exception:
                    pass
                self._sf = None
            if self._container is not None:
                try:
                    self._container.close()
                except Exception:
                    pass
                self._container = None


def extract_waveform_peaks(
    file_path: str,
    cue_start_ms: Optional[int] = None,
    cue_end_ms: Optional[int] = None,
    num_bars: int = 200,
) -> list[int]:
    """
    Extract quantized [18..255] amplitude peaks for Poweramp's Waveseek bar.
    Fast strided seek on soundfile (<15ms for FLAC/WAV) with PyAV streaming fallback.
    """
    ext = Path(file_path).suffix.lower()
    if ext in _SOUNDFILE_EXTENSIONS:
        try:
            with sf.SoundFile(file_path, mode="r") as f:
                fs = max(1, int(f.samplerate))
                start_f = int(((cue_start_ms or 0) / 1000.0) * fs)
                end_f = int((cue_end_ms / 1000.0) * fs) if cue_end_ms else int(f.frames)
                end_f = min(int(f.frames), max(start_f + 1, end_f))
                span = end_f - start_f
                step = max(1, span // num_bars)
                win = min(1024, step)
                peaks: list[float] = []
                for i in range(num_bars):
                    pos = min(end_f - 1, start_f + i * step)
                    f.seek(pos)
                    blk = f.read(win, dtype="float32", always_2d=True)
                    if blk.size == 0:
                        peaks.append(0.05)
                    else:
                        rms = float(np.sqrt(np.mean(np.square(blk))))
                        pk = float(np.max(np.abs(blk)))
                        peaks.append(0.55 * pk + 0.45 * rms)
                return _normalize_peaks(peaks)
        except Exception:
            pass

    # PyAV fallback (reads compressed packet chunks or decodes quickly)
    try:
        stream = AudioFrameStream(file_path, cue_start_ms, cue_end_ms)
        total_f = max(1, (stream.end_frame or stream.total_frames) - stream.start_frame)
        chunk_size = 4096
        bucket_size = max(1, total_f // num_bars)
        buckets: list[float] = [0.0] * num_bars
        counts: list[int] = [0] * num_bars
        cursor = 0
        while True:
            blk = stream.read_frames(chunk_size)
            if blk.shape[0] == 0:
                break
            b_idx = min(num_bars - 1, cursor // bucket_size)
            val = float(0.55 * np.max(np.abs(blk)) + 0.45 * np.sqrt(np.mean(np.square(blk))))
            buckets[b_idx] = max(buckets[b_idx], val)
            counts[b_idx] += 1
            cursor += blk.shape[0]
        stream.close()
        return _normalize_peaks(buckets)
    except Exception:
        return [64 + ((i * 37) % 110) for i in range(num_bars)]


def _normalize_peaks(raw: list[float]) -> list[int]:
    if not raw:
        return [64] * 200
    mx = max(raw)
    if mx <= 1e-6:
        return [24] * len(raw)
    out: list[int] = []
    for v in raw:
        norm = math.pow(max(0.0, min(1.0, v / mx)), 0.78)
        out.append(int(20 + norm * 235))
    return out


_CUE_FILE_RE = re.compile(r'^\s*FILE\s+"([^"]+)"\s+\w+', re.IGNORECASE)
_CUE_TRACK_RE = re.compile(r'^\s*TRACK\s+(\d+)\s+AUDIO', re.IGNORECASE)
_CUE_TITLE_RE = re.compile(r'^\s*TITLE\s+"([^"]*)"', re.IGNORECASE)
_CUE_PERFORMER_RE = re.compile(r'^\s*PERFORMER\s+"([^"]*)"', re.IGNORECASE)
_CUE_INDEX01_RE = re.compile(r'^\s*INDEX\s+01\s+(\d+):(\d{2}):(\d{2})', re.IGNORECASE)


def parse_cue_sheet(cue_path: Path) -> list[dict]:
    """Parse an external .cue sheet into virtual sub-track descriptors."""
    try:
        raw = cue_path.read_bytes()
        text = raw.decode("utf-8-sig", errors="replace")
    except Exception:
        return []

    album_title = cue_path.stem
    album_artist = "Unknown Artist"
    current_file: Optional[Path] = None
    tracks: list[dict] = []
    cur: Optional[dict] = None

    for line in text.replace("\r\n", "\n").split("\n"):
        if m := _CUE_FILE_RE.match(line):
            cand = cue_path.parent / m.group(1)
            if cand.is_file():
                current_file = cand
            continue
        if m := _CUE_TRACK_RE.match(line):
            if cur is not None and cur.get("start_ms") is not None:
                tracks.append(cur)
            cur = {
                "track_number": int(m.group(1)),
                "title": f"Track {int(m.group(1)):02d}",
                "artist": album_artist,
                "album": album_title,
                "album_artist": album_artist,
                "file_path": str(current_file) if current_file else None,
                "cue_sheet_path": str(cue_path),
                "start_ms": None,
            }
            continue
        if m := _CUE_TITLE_RE.match(line):
            if cur is None:
                album_title = m.group(1)
            else:
                cur["title"] = m.group(1)
            continue
        if m := _CUE_PERFORMER_RE.match(line):
            if cur is None:
                album_artist = m.group(1)
            else:
                cur["artist"] = m.group(1)
            continue
        if cur is not None and (m := _CUE_INDEX01_RE.match(line)):
            mm, ss, ff = int(m.group(1)), int(m.group(2)), int(m.group(3))
            cur["start_ms"] = (mm * 60 + ss) * 1000 + int((ff / 75.0) * 1000)

    if cur is not None and cur.get("start_ms") is not None:
        tracks.append(cur)

    for i in range(len(tracks)):
        tracks[i]["album"] = album_title
        tracks[i]["album_artist"] = album_artist
        if i + 1 < len(tracks) and tracks[i + 1]["file_path"] == tracks[i]["file_path"]:
            tracks[i]["end_ms"] = tracks[i + 1]["start_ms"]
        else:
            tracks[i]["end_ms"] = None

    return [t for t in tracks if t["file_path"] is not None]
