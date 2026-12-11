from __future__ import annotations

import collections
import math
import random
import threading
import time
from pathlib import Path
from typing import Any, Callable, Optional

import numpy as np
import sounddevice as sd

from .database import LibraryDatabase
from .decoders import AudioFrameStream
from .dsp import AudioDspPipeline64
from .lyrics import resolve_lyrics_offline
from .models import (
    AudioDeviceInfo,
    DspConfig,
    LyricsDocument,
    OutputConfig,
    PlaybackTelemetry,
    RepeatMode,
    ShuffleMode,
)


class _SampleRingBuffer:
    """Thread-safe circular PCM buffer storing float32 frames ready for PortAudio callback."""

    def __init__(self, capacity_frames: int = 16384, channels: int = 2):
        self.channels = channels
        self.capacity = capacity_frames
        self._buf = np.zeros((capacity_frames, channels), dtype=np.float32)
        self._meta: collections.deque[tuple[int, Optional[int], int]] = collections.deque()
        # Each chunk metadata entry: (frame_count, track_id, end_pos_ms)
        self._write_pos = 0
        self._read_pos = 0
        self._available = 0
        self._lock = threading.Lock()
        self.last_played_track_id: Optional[int] = None
        self.last_played_pos_ms: int = 0

    def clear(self) -> None:
        with self._lock:
            self._write_pos = 0
            self._read_pos = 0
            self._available = 0
            self._meta.clear()

    def available_frames(self) -> int:
        with self._lock:
            return self._available

    def free_frames(self) -> int:
        with self._lock:
            return self.capacity - self._available

    def push(self, frames: np.ndarray, track_id: Optional[int], end_pos_ms: int) -> int:
        if frames.shape[0] == 0:
            return 0
        data = np.asarray(frames, dtype=np.float32)
        if data.ndim == 1:
            data = np.repeat(data[:, np.newaxis], self.channels, axis=1)
        elif data.shape[1] == 1 and self.channels == 2:
            data = np.repeat(data, 2, axis=1)
        elif data.shape[1] > self.channels:
            data = data[:, : self.channels]

        n = data.shape[0]
        with self._lock:
            if n > self.capacity - self._available:
                n = self.capacity - self._available
            if n <= 0:
                return 0
            first = min(n, self.capacity - self._write_pos)
            self._buf[self._write_pos : self._write_pos + first] = data[:first]
            if n > first:
                self._buf[0 : n - first] = data[first:n]
            self._write_pos = (self._write_pos + n) % self.capacity
            self._available += n
            self._meta.append((n, track_id, end_pos_ms))
            return n

    def pop_into(self, outdata: np.ndarray) -> int:
        need = outdata.shape[0]
        with self._lock:
            take = min(need, self._available)
            if take > 0:
                first = min(take, self.capacity - self._read_pos)
                outdata[:first] = self._buf[self._read_pos : self._read_pos + first]
                if take > first:
                    outdata[first:take] = self._buf[0 : take - first]
                self._read_pos = (self._read_pos + take) % self.capacity
                self._available -= take

                # Advance position metadata cleanly
                rem = take
                while rem > 0 and self._meta:
                    m_cnt, m_tid, m_pos = self._meta[0]
                    if m_cnt <= rem:
                        rem -= m_cnt
                        self._meta.popleft()
                        self.last_played_track_id = m_tid
                        self.last_played_pos_ms = m_pos
                    else:
                        self._meta[0] = (m_cnt - rem, m_tid, m_pos)
                        self.last_played_track_id = m_tid
                        # Interpolate inside chunk
                        self.last_played_pos_ms = m_pos
                        rem = 0

            if take < need:
                outdata[take:].fill(0.0)
            return take


_PORTAUDIO_LOCK = threading.RLock()


def _reinitialize_portaudio() -> None:
    """Force PortAudio to re-enumerate Windows WASAPI/MME endpoints after device hot-plug."""
    with _PORTAUDIO_LOCK:
        try:
            term = getattr(sd, "_terminate", None)
            init = getattr(sd, "_initialize", None)
            if callable(term) and callable(init):
                term()
                init()
        except Exception:
            pass


def list_audio_devices(allow_reinit: bool = False) -> list[AudioDeviceInfo]:
    """Enumerate Windows output audio endpoints via PortAudio (WASAPI / DirectSound / WDM-KS / ASIO)."""
    devices: list[AudioDeviceInfo] = []
    with _PORTAUDIO_LOCK:
        if allow_reinit:
            _reinitialize_portaudio()
        try:
            hostapis = sd.query_hostapis()
            all_devs = sd.query_devices()
            raw_def = sd.default.device
            raw_out = raw_def[1] if hasattr(raw_def, "__getitem__") else raw_def
            default_out_idx = int(raw_out) if raw_out is not None else -1
        except Exception as exc:
            import sys
            print(f"[AetherAmp] list_audio_devices failed: {exc!r}", file=sys.stderr)
            return devices

        for idx, dev in enumerate(all_devs):
            if int(dev.get("max_output_channels", 0)) < 1:
                continue
            ha_idx = int(dev.get("hostapi", 0))
            ha_name = str(hostapis[ha_idx].get("name", "Unknown")) if ha_idx < len(hostapis) else "Unknown"
            supports_excl = "wasapi" in ha_name.lower() or "asio" in ha_name.lower()
            devices.append(
                AudioDeviceInfo(
                    id=f"{ha_idx}:{idx}",
                    index=idx,
                    name=str(dev.get("name", f"Device {idx}")),
                    host_api=ha_name,
                    max_output_channels=int(dev.get("max_output_channels", 2)),
                    default_samplerate=int(dev.get("default_samplerate", 48000)),
                    supports_exclusive=supports_excl,
                    is_default=(idx == default_out_idx),
                )
            )
    # Prefer WASAPI devices at top for audiophile convenience
    devices.sort(key=lambda d: (0 if "wasapi" in d.host_api.lower() else (1 if "asio" in d.host_api.lower() else 2), not d.is_default, d.index))
    return devices


class PowerampAudioEngine:
    """
    Real-time 64-bit gapless local audio engine:
      - Producer thread decodes FLAC/WAV/ALAC/MP3/DSD/CUE -> 64-bit f64 DSP -> Ring Buffer
      - PortAudio OutputStream callback consumes Ring Buffer (WASAPI Exclusive / Shared / Auto rate)
      - Poweramp transport state, repeat/shuffle modes, category skipping, and telemetry
    """

    def __init__(self, db: LibraryDatabase, on_telemetry: Optional[Callable[[PlaybackTelemetry], None]] = None):
        self.db = db
        self.on_telemetry = on_telemetry
        self.dsp = AudioDspPipeline64(sample_rate=48000, channels=2)

        self._ctrl_lock = threading.RLock()
        self._decode_lock = threading.Lock()
        self._wake_event = threading.Event()
        self._stop_flag = False
        self._seek_epoch = 0

        self._queue_ids: list[int] = []
        self._play_order: list[int] = []
        self._order_cursor: int = -1
        self._state: str = "stopped"
        self._repeat_mode = RepeatMode.REPEAT_LIST
        self._shuffle_mode = ShuffleMode.OFF
        self._output_cfg = OutputConfig()

        self._cur_track: Optional[dict] = None
        self._cur_decoder: Optional[AudioFrameStream] = None
        self._next_track: Optional[dict] = None
        self._next_decoder: Optional[AudioFrameStream] = None
        self._cur_lyrics: Optional[LyricsDocument] = None

        self._stream: Optional[sd.OutputStream] = None
        self._active_device_rate = 48000
        self._active_device_label = "Default Output"
        self._ring = _SampleRingBuffer(capacity_frames=8192, channels=2)  # ~170ms max at 48kHz for low latency

        self._fade_in_remaining = 0
        self._fade_in_total = 0
        self._spectrum_bands: list[float] = [0.0] * 24
        self._last_peak_l = -96.0
        self._last_peak_r = -96.0
        self._last_limiter = False
        self._active_resampler = False
        self._count_recorded_for_id: Optional[int] = None

        # Restore persisted DSP & Output config
        saved_dsp = self.db.get_state("dsp_config")
        if saved_dsp:
            try:
                self.dsp.update_config(DspConfig(**saved_dsp))
            except Exception:
                pass
        saved_out = self.db.get_state("output_config")
        if saved_out:
            try:
                self._output_cfg = OutputConfig(**saved_out)
            except Exception:
                pass
        self._vol_gain_target = self._vol_to_linear(self._output_cfg.volume)
        self._vol_gain_cur = self._vol_gain_target

        # Restore last played track in paused state so queue, cover, and Waveseek survive restarts
        last_tid = self.db.get_state("last_track_id")
        if last_tid:
            try:
                all_tracks = self.db.list_tracks(sort_by="folder_track")
                ids = [int(t["id"]) for t in all_tracks]
                if int(last_tid) in ids:
                    self._queue_ids = ids
                    self._rebuild_play_order(keep_track_id=int(last_tid))
                    self._load_track_at_cursor(autoplay=False)
            except Exception:
                pass

        self._producer_thread = threading.Thread(target=self._producer_loop, name="AetherAmp-AudioProducer", daemon=True)
        self._producer_thread.start()
        self._telemetry_thread = threading.Thread(target=self._telemetry_loop, name="AetherAmp-Telemetry", daemon=True)
        self._telemetry_thread.start()

    def shutdown(self) -> None:
        self._stop_flag = True
        self._wake_event.set()
        self._close_stream()
        self._close_decoders()

    def _close_decoders(self) -> None:
        if self._cur_decoder is not None:
            self._cur_decoder.close()
            self._cur_decoder = None
        if self._next_decoder is not None:
            self._next_decoder.close()
            self._next_decoder = None

    def _close_stream(self) -> None:
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            except Exception:
                pass
            self._stream = None

    def list_audio_devices_safe(self) -> list[AudioDeviceInfo]:
        with self._ctrl_lock:
            can_reinit = self._stream is None or self._state != "playing"
            if can_reinit:
                self._close_stream()
            devs = list_audio_devices(allow_reinit=can_reinit)
            if can_reinit and self._cur_decoder is not None:
                self._ensure_stream(self._cur_decoder.sample_rate)
            return devs

    def _resolve_device_index(self, allow_reinit: bool = False) -> tuple[Optional[int], str, bool]:
        devs = list_audio_devices(allow_reinit=False)
        if allow_reinit and not devs:
            devs = list_audio_devices(allow_reinit=True)
        target_id = self._output_cfg.device_id
        if target_id:
            for d in devs:
                if d.id == target_id:
                    return d.index, f"{d.host_api}: {d.name}", d.supports_exclusive
            # Selected device might have been hot-plugged or changed index; retry once after reinit
            if allow_reinit:
                devs = list_audio_devices(allow_reinit=True)
                for d in devs:
                    if d.id == target_id:
                        return d.index, f"{d.host_api}: {d.name}", d.supports_exclusive
        # Prefer default WASAPI device if exclusive requested, otherwise system default
        if self._output_cfg.exclusive_mode:
            for d in devs:
                if "wasapi" in d.host_api.lower():
                    return d.index, f"{d.host_api}: {d.name}", True
        for d in devs:
            if d.is_default:
                return d.index, f"{d.host_api}: {d.name}", d.supports_exclusive
        if devs:
            d = devs[0]
            return d.index, f"{d.host_api}: {d.name}", d.supports_exclusive
        return None, "System Default", False

    def _ensure_stream(self, desired_rate: int) -> None:
        target_rate = self._output_cfg.target_sample_rate or desired_rate
        dev_idx, dev_label, supports_excl = self._resolve_device_index(
            allow_reinit=(self._stream is None or not getattr(self._stream, "active", False))
        )
        use_excl = self._output_cfg.exclusive_mode and supports_excl

        if (
            self._stream is not None
            and getattr(self._stream, "active", False)
            and self._active_device_rate == target_rate
            and getattr(self._stream, "_aether_label", None) == (dev_idx, use_excl)
        ):
            return

        self._close_stream()
        # Size ring buffer proportionally (~120ms) for snappy EQ feedback + zero xruns
        ring_cap = max(4096, min(65536, int(target_rate * (self._output_cfg.buffer_ms / 1000.0) * 2.5)))
        self._ring = _SampleRingBuffer(capacity_frames=ring_cap, channels=2)

        def _callback(outdata: np.ndarray, frames: int, time_info, status) -> None:
            self._ring.pop_into(outdata)
            self._apply_realtime_volume(outdata, frames)

        extra = sd.WasapiSettings(exclusive=True) if use_excl else None
        try:
            stream = sd.OutputStream(
                samplerate=target_rate,
                blocksize=1024,
                device=dev_idx,
                channels=2,
                dtype="float32",
                extra_settings=extra,
                callback=_callback,
            )
            stream._aether_label = (dev_idx, use_excl)  # type: ignore[attr-defined]
            stream.start()
            self._stream = stream
            self._active_device_rate = target_rate
            mode_tag = "WASAPI Exclusive" if use_excl else "Shared"
            self._active_device_label = f"{dev_label} ({mode_tag})"
        except Exception:
            # Graceful fallback to default samplerate Shared mode if DAC rejects exclusive/rate
            fallback_rate = 48000
            try:
                dev_info = sd.query_devices(dev_idx, "output") if dev_idx is not None else sd.query_devices(kind="output")
                fallback_rate = int(dev_info.get("default_samplerate", 48000))
            except Exception:
                pass
            for cand_dev, cand_rate, cand_label in (
                (dev_idx, fallback_rate, f"{dev_label} (Shared Fallback)"),
                (None, 48000, "System Default (Shared Fallback)"),
                (None, 44100, "System Default (Shared Fallback)"),
            ):
                try:
                    stream = sd.OutputStream(
                        samplerate=cand_rate,
                        blocksize=1024,
                        device=cand_dev,
                        channels=2,
                        dtype="float32",
                        callback=_callback,
                    )
                    stream._aether_label = (cand_dev, False)  # type: ignore[attr-defined]
                    stream.start()
                    self._stream = stream
                    self._active_device_rate = cand_rate
                    self._active_device_label = cand_label
                    return
                except Exception:
                    continue
            # Headless / locked audio device fallback so API & tests keep running
            self._stream = None
            self._active_device_rate = fallback_rate
            self._active_device_label = f"{dev_label} (Device Unavailable)"

    @staticmethod
    def _raw_file_path(track: dict) -> str:
        fp = track["file_path"]
        return fp.split("#cue:")[0] if "#cue:" in fp else fp

    def _open_track_decoder(self, track: dict) -> AudioFrameStream:
        return AudioFrameStream(
            self._raw_file_path(track),
            start_ms=track.get("cue_index_start_ms"),
            end_ms=track.get("cue_index_end_ms"),
        )

    def _preload_next_decoder(self) -> None:
        if self._next_decoder is not None:
            self._next_decoder.close()
            self._next_decoder = None
        self._next_track = None

        next_tid = self._peek_next_track_id()
        if next_tid is None:
            return
        t = self.db.get_track(next_tid)
        if t:
            try:
                self._next_track = t
                self._next_decoder = self._open_track_decoder(t)
            except Exception:
                self._next_track = None
                self._next_decoder = None

    def _peek_next_track_id(self) -> Optional[int]:
        if not self._play_order:
            return None
        if self._repeat_mode == RepeatMode.REPEAT_SONG and 0 <= self._order_cursor < len(self._play_order):
            return self._play_order[self._order_cursor]
        nxt = self._order_cursor + 1
        if nxt < len(self._play_order):
            return self._play_order[nxt]
        if self._repeat_mode == RepeatMode.REPEAT_LIST:
            return self._play_order[0]
        return None

    def _rebuild_play_order(self, keep_track_id: Optional[int] = None) -> None:
        ids = list(self._queue_ids)
        if not ids:
            self._play_order = []
            self._order_cursor = -1
            return

        if self._shuffle_mode == ShuffleMode.OFF:
            self._play_order = ids
        elif self._shuffle_mode in (ShuffleMode.ALL, ShuffleMode.SONGS):
            rest = [tid for tid in ids if tid != keep_track_id]
            random.shuffle(rest)
            self._play_order = ([keep_track_id] + rest) if keep_track_id in ids else rest
        else:
            # Shuffle categories (folders) while optionally shuffling tracks inside
            by_cat: dict[int, list[int]] = collections.defaultdict(list)
            for tid in ids:
                t = self.db.get_track(tid)
                fid = int(t["folder_id"]) if t else 0
                by_cat[fid].append(tid)
            cats = list(by_cat.keys())
            random.shuffle(cats)
            ordered: list[int] = []
            for c in cats:
                grp = by_cat[c]
                if self._shuffle_mode == ShuffleMode.SONGS_AND_CATEGORIES:
                    random.shuffle(grp)
                ordered.extend(grp)
            if keep_track_id in ordered:
                ordered.remove(keep_track_id)
                ordered.insert(0, keep_track_id)
            self._play_order = ordered

        if keep_track_id is not None and keep_track_id in self._play_order:
            self._order_cursor = self._play_order.index(keep_track_id)
        else:
            self._order_cursor = 0

    def play_queue(self, track_ids: list[int], start_index: int = 0) -> None:
        if not track_ids:
            return
        start_index = max(0, min(len(track_ids) - 1, start_index))
        start_tid = track_ids[start_index]
        with self._ctrl_lock:
            self._queue_ids = list(track_ids)
            self._rebuild_play_order(keep_track_id=start_tid)
            self._load_track_at_cursor(autoplay=True)

    def get_queue_snapshot(self) -> dict[str, Any]:
        with self._ctrl_lock:
            order = list(self._play_order)
            cur_idx = self._order_cursor
        tracks: list[dict[str, Any]] = []
        for idx, tid in enumerate(order):
            t = self.db.get_track(tid)
            if t:
                tracks.append({**t, "queue_position": idx})
        return {
            "current_index": cur_idx,
            "tracks": tracks,
            "telemetry": self.get_telemetry().model_dump(),
        }

    def enqueue_track(self, track_id: int, play_next: bool = False) -> bool:
        """Insert a track immediately after the current song (play_next=True) or append to queue."""
        if not self.db.get_track(track_id):
            return False
        with self._ctrl_lock:
            if not self._play_order or self._order_cursor < 0 or self._order_cursor >= len(self._play_order):
                self._queue_ids = [track_id]
                self._play_order = [track_id]
                self._order_cursor = 0
                self._load_track_at_cursor(autoplay=True)
                return True
            if play_next:
                insert_at = self._order_cursor + 1
                self._play_order.insert(insert_at, track_id)
                cur_id = self._play_order[self._order_cursor]
                if self._shuffle_mode == ShuffleMode.OFF:
                    self._queue_ids = list(self._play_order)
                elif cur_id in self._queue_ids:
                    self._queue_ids.insert(self._queue_ids.index(cur_id) + 1, track_id)
                else:
                    self._queue_ids.append(track_id)
                self._preload_next_decoder()
            else:
                was_last = self._order_cursor == len(self._play_order) - 1
                self._play_order.append(track_id)
                self._queue_ids.append(track_id)
                if was_last:
                    self._preload_next_decoder()
        return True

    def reorder_queue(self, from_index: int, to_index: int) -> bool:
        with self._ctrl_lock:
            n = len(self._play_order)
            if not (0 <= from_index < n and 0 <= to_index < n):
                return False
            if from_index == to_index:
                return True
            item = self._play_order.pop(from_index)
            self._play_order.insert(to_index, item)
            cur = self._order_cursor
            if cur == from_index:
                self._order_cursor = to_index
            elif from_index < cur <= to_index:
                self._order_cursor -= 1
            elif to_index <= cur < from_index:
                self._order_cursor += 1
            if self._shuffle_mode == ShuffleMode.OFF:
                self._queue_ids = list(self._play_order)
            self._preload_next_decoder()
        return True

    def jump_queue_index(self, index: int) -> bool:
        with self._ctrl_lock:
            if not (0 <= index < len(self._play_order)):
                return False
            self._order_cursor = index
            self._load_track_at_cursor(autoplay=True)
        return True

    def remove_queue_index(self, index: int) -> bool:
        with self._ctrl_lock:
            n = len(self._play_order)
            if not (0 <= index < n):
                return False
            self._play_order.pop(index)
            if self._shuffle_mode == ShuffleMode.OFF:
                self._queue_ids = list(self._play_order)
            if not self._play_order:
                self._order_cursor = -1
                self._state = "stopped"
                self._ring.clear()
                self._close_decoders()
                self._cur_track = None
                self._cur_lyrics = None
                return True
            if index < self._order_cursor:
                self._order_cursor -= 1
            elif index == self._order_cursor:
                was_playing = self._state == "playing"
                self._order_cursor = min(index, len(self._play_order) - 1)
                self._load_track_at_cursor(autoplay=was_playing)
                return True
            self._preload_next_decoder()
        return True

    def remove_track_id(self, track_id: int) -> bool:
        """Remove all queue occurrences of a deleted library track without touching storage files."""
        removed_any = False
        with self._ctrl_lock:
            while track_id in self._play_order:
                idx = self._play_order.index(track_id)
                self.remove_queue_index(idx)
                removed_any = True
            self._queue_ids = [tid for tid in self._queue_ids if tid != track_id]
        return removed_any

    def clear_upcoming_queue(self) -> None:
        with self._ctrl_lock:
            if 0 <= self._order_cursor < len(self._play_order):
                cur_id = self._play_order[self._order_cursor]
                self._play_order = [cur_id]
                self._order_cursor = 0
                self._queue_ids = [cur_id]
            else:
                self._play_order = []
                self._order_cursor = -1
                self._queue_ids = []
            self._preload_next_decoder()

    def _load_track_at_cursor(self, autoplay: bool) -> None:
        if not (0 <= self._order_cursor < len(self._play_order)):
            self._state = "stopped"
            return
        tid = self._play_order[self._order_cursor]
        track = self.db.get_track(tid)
        if not track:
            return

        self._ring.clear()
        self._close_decoders()
        self._cur_track = track
        self._count_recorded_for_id = None
        self._cur_decoder = self._open_track_decoder(track)
        self.dsp.set_format(self._cur_decoder.sample_rate, self._cur_decoder.channels)
        self.dsp.reset_state()
        self._ensure_stream(self._cur_decoder.sample_rate)

        self._ring.last_played_track_id = tid
        self._ring.last_played_pos_ms = 0
        self._fade_in_total = int(0.020 * self._active_device_rate)
        self._fade_in_remaining = self._fade_in_total
        self._preload_next_decoder()

        # Preload offline lyrics cleanly in background
        try:
            self._cur_lyrics = resolve_lyrics_offline(
                tid,
                self._raw_file_path(track),
                track["artist"],
                track["title"],
                track.get("lyrics_offset_ms", 0),
            )
        except Exception:
            self._cur_lyrics = None

        self._state = "playing" if autoplay else "paused"
        self.db.set_state("last_track_id", tid)
        self._wake_event.set()

    def play(self) -> None:
        with self._ctrl_lock:
            if self._cur_track is None and self._play_order:
                self._load_track_at_cursor(autoplay=True)
                return
            if self._cur_track is not None:
                if self._stream is None or not getattr(self._stream, "active", False):
                    desired_sr = self._cur_decoder.sample_rate if self._cur_decoder is not None else 48000
                    self._ensure_stream(desired_sr)
                self._fade_in_total = int(0.018 * self._active_device_rate)
                self._fade_in_remaining = self._fade_in_total
                self._state = "playing"
                self._wake_event.set()

    def pause(self) -> None:
        with self._ctrl_lock:
            if self._state == "playing":
                self._state = "paused"
                self._ring.clear()

    def toggle_play_pause(self) -> None:
        with self._ctrl_lock:
            if self._state == "playing":
                self.pause()
            else:
                self.play()

    def seek_ms(self, pos_ms: int) -> None:
        with self._ctrl_lock:
            if self._cur_decoder is None or self._cur_track is None:
                return
            dur_ms = self._cur_track["duration_ms"] or self._cur_decoder.duration_ms()
            clamped = max(0, min(dur_ms, int(pos_ms))) if dur_ms > 0 else max(0, int(pos_ms))
            self._seek_epoch += 1
            with self._decode_lock:
                self._cur_decoder.seek_ms(clamped)
                self.dsp.reset_state()
            self._ring.clear()
            self._ring.last_played_pos_ms = clamped
            self._fade_in_total = int(0.015 * self._active_device_rate)
            self._fade_in_remaining = self._fade_in_total
            self._wake_event.set()

    def _expand_single_track_queue_if_needed(self) -> None:
        if len(self._play_order) != 1:
            return
        cur_id = self._play_order[0]
        all_tracks = self.db.list_tracks(sort_by="folder_track")
        if len(all_tracks) > 1:
            self._queue_ids = [int(t["id"]) for t in all_tracks]
            self._rebuild_play_order(keep_track_id=cur_id)

    def next_track(self) -> None:
        with self._ctrl_lock:
            if not self._play_order:
                return
            self._expand_single_track_queue_if_needed()
            if self._order_cursor + 1 < len(self._play_order):
                self._order_cursor += 1
            elif self._repeat_mode in (RepeatMode.REPEAT_LIST, RepeatMode.ADVANCE_LIST):
                self._order_cursor = 0
            else:
                self._state = "stopped"
                self._ring.clear()
                return
            self._load_track_at_cursor(autoplay=True)

    def prev_track(self, force: bool = False) -> None:
        with self._ctrl_lock:
            if not self._play_order:
                return
            # Poweramp behavior: restart current song if elapsed > 3s (unless forced by cover swipe)
            if not force and self._ring.last_played_pos_ms > 3000:
                self.seek_ms(0)
                return
            self._expand_single_track_queue_if_needed()
            if self._order_cursor > 0:
                self._order_cursor -= 1
            else:
                self._order_cursor = len(self._play_order) - 1
            self._load_track_at_cursor(autoplay=True)

    def next_category(self) -> None:
        with self._ctrl_lock:
            if not self._play_order or not self._cur_track:
                return
            cur_folder = self._cur_track["folder_id"]
            for offset in range(1, len(self._play_order) + 1):
                idx = (self._order_cursor + offset) % len(self._play_order)
                t = self.db.get_track(self._play_order[idx])
                if t and t["folder_id"] != cur_folder:
                    self._order_cursor = idx
                    self._load_track_at_cursor(autoplay=True)
                    return
            self.next_track()

    def prev_category(self) -> None:
        with self._ctrl_lock:
            if not self._play_order or not self._cur_track:
                return
            cur_folder = self._cur_track["folder_id"]
            for offset in range(1, len(self._play_order) + 1):
                idx = (self._order_cursor - offset) % len(self._play_order)
                t = self.db.get_track(self._play_order[idx])
                if t and t["folder_id"] != cur_folder:
                    # Jump to first track of that previous folder
                    target_folder = t["folder_id"]
                    while idx > 0:
                        prev_t = self.db.get_track(self._play_order[idx - 1])
                        if prev_t and prev_t["folder_id"] == target_folder:
                            idx -= 1
                        else:
                            break
                    self._order_cursor = idx
                    self._load_track_at_cursor(autoplay=True)
                    return
            self.prev_track()

    def set_repeat_mode(self, mode: RepeatMode) -> None:
        with self._ctrl_lock:
            self._repeat_mode = mode
            self._preload_next_decoder()

    def set_shuffle_mode(self, mode: ShuffleMode) -> None:
        with self._ctrl_lock:
            self._shuffle_mode = mode
            cur_id = self._cur_track["id"] if self._cur_track else None
            self._rebuild_play_order(keep_track_id=cur_id)
            self._preload_next_decoder()

    @staticmethod
    def _vol_to_linear(volume: float) -> float:
        v = max(0.0, min(1.0, float(volume)))
        return (v ** 2.2) if v > 0.001 else 0.0

    def _apply_realtime_volume(self, outdata: np.ndarray, frames: int) -> None:
        tgt = self._vol_gain_target
        cur = self._vol_gain_cur
        if abs(tgt - cur) > 1e-5 and frames > 0:
            ramp = np.linspace(cur, tgt, frames, dtype=np.float32)[:, np.newaxis]
            outdata *= ramp
            self._vol_gain_cur = tgt
        elif tgt <= 0.0001:
            outdata.fill(0.0)
            self._vol_gain_cur = 0.0
        elif abs(tgt - 1.0) > 1e-6:
            outdata *= tgt
            self._vol_gain_cur = tgt
        else:
            self._vol_gain_cur = 1.0

    def set_volume(self, volume: float) -> None:
        v = max(0.0, min(1.0, float(volume)))
        self._vol_gain_target = self._vol_to_linear(v)
        with self._ctrl_lock:
            self._output_cfg.volume = v
            self.db.set_state("output_config", self._output_cfg.model_dump())

    def set_output_config(self, cfg: OutputConfig) -> None:
        self._vol_gain_target = self._vol_to_linear(cfg.volume)
        with self._ctrl_lock:
            self._output_cfg = cfg
            self.db.set_state("output_config", cfg.model_dump())
            # Auto-apply preset bound to selected output device if any
            if cfg.device_id:
                bound = self.db.get_device_preset(cfg.device_id)
                if bound:
                    cur_dsp = self.dsp.get_config()
                    cur_dsp.mode = bound.mode
                    cur_dsp.preamp_db = bound.preamp_db
                    cur_dsp.bass_knob = bound.bass_knob
                    cur_dsp.treble_knob = bound.treble_knob
                    cur_dsp.stereo_expand = bound.stereo_expand
                    cur_dsp.limiter_enabled = bound.limiter_enabled
                    cur_dsp.bands = bound.bands
                    cur_dsp.active_preset_name = bound.name
                    self.update_dsp_config(cur_dsp)
            if self._cur_decoder is not None:
                self._ring.clear()
                self._ensure_stream(self._cur_decoder.sample_rate)

    def get_output_config(self) -> OutputConfig:
        with self._ctrl_lock:
            return self._output_cfg.model_copy()

    def update_dsp_config(self, cfg: DspConfig) -> None:
        self.dsp.update_config(cfg)
        self.db.set_state("dsp_config", cfg.model_dump())

    def reload_current_lyrics(self) -> Optional[LyricsDocument]:
        with self._ctrl_lock:
            if not self._cur_track:
                return None
            t = self.db.get_track(self._cur_track["id"]) or self._cur_track
            self._cur_track = t
            self._cur_lyrics = resolve_lyrics_offline(
                t["id"],
                self._raw_file_path(t),
                t["artist"],
                t["title"],
                t.get("lyrics_offset_ms", 0),
            )
            return self._cur_lyrics

    def _compute_active_lyric_index(self, pos_ms: int) -> int:
        doc = self._cur_lyrics
        if not doc or not doc.synced or not doc.lines:
            return -1
        adj_ms = pos_ms - doc.offset_ms
        active = -1
        for i, ln in enumerate(doc.lines):
            if ln.timestamp_ms is not None and ln.timestamp_ms <= adj_ms:
                active = i
            elif ln.timestamp_ms is not None and ln.timestamp_ms > adj_ms:
                break
        return active

    def get_telemetry(self) -> PlaybackTelemetry:
        with self._ctrl_lock:
            t = self._cur_track
            pos_ms = self._ring.last_played_pos_ms if t else 0
            if t and self._state == "playing" and pos_ms > 5000 and self._count_recorded_for_id != t["id"]:
                self._count_recorded_for_id = t["id"]
                self.db.increment_play_count(t["id"])

            return PlaybackTelemetry(
                track_id=t["id"] if t else None,
                state=self._state,  # type: ignore[arg-type]
                position_ms=pos_ms,
                duration_ms=(t["duration_ms"] or (self._cur_decoder.duration_ms() if self._cur_decoder else 0)) if t else 0,
                peak_l_db=self._last_peak_l,
                peak_r_db=self._last_peak_r,
                limiter_active=self._last_limiter,
                source_sample_rate=t["sample_rate"] if t else 0,
                source_bit_depth=t["bit_depth"] if t else 0,
                source_codec=t["codec"] if t else "",
                active_sample_rate=self._active_device_rate,
                active_bit_depth=64,
                resampler_active=self._active_resampler,
                output_backend_label=self._active_device_label,
                repeat_mode=self._repeat_mode,
                shuffle_mode=self._shuffle_mode,
                volume=self._output_cfg.volume,
                queue_index=self._order_cursor,
                queue_length=len(self._play_order),
                active_lyric_index=self._compute_active_lyric_index(pos_ms),
                spectrum_bands=list(self._spectrum_bands),
            )

    def _producer_loop(self) -> None:
        chunk_frames = 1024
        last_stream_retry = 0.0
        while not self._stop_flag:
            with self._ctrl_lock:
                state = self._state
                dec = self._cur_decoder
                track = self._cur_track
                epoch = self._seek_epoch

            if state != "playing" or dec is None or track is None:
                self._wake_event.wait(timeout=0.05)
                self._wake_event.clear()
                continue

            if self._ring.free_frames() < chunk_frames * 2:
                if self._stream is None or not getattr(self._stream, "active", False):
                    now_mono = time.monotonic()
                    if now_mono - last_stream_retry >= 1.5:
                        last_stream_retry = now_mono
                        with self._ctrl_lock:
                            if self._cur_decoder is not None and (
                                self._stream is None or not getattr(self._stream, "active", False)
                            ):
                                self._ensure_stream(self._cur_decoder.sample_rate)
                    time.sleep(0.05)
                else:
                    time.sleep(0.008)
                continue

            with self._decode_lock:
                if epoch != self._seek_epoch or dec is not self._cur_decoder:
                    continue
                pcm64 = dec.read_frames(chunk_frames)
                dec_pos_ms = dec.position_ms()
                dec_sr = dec.sample_rate
            if pcm64.shape[0] == 0:
                # Sample-accurate gapless transition to pre-opened next_decoder!
                with self._ctrl_lock:
                    if self._repeat_mode == RepeatMode.REPEAT_SONG:
                        dec.seek_ms(0)
                        self._ring.last_played_pos_ms = 0
                        continue
                    nxt_idx = self._order_cursor + 1
                    has_next = nxt_idx < len(self._play_order)
                    if not has_next and self._repeat_mode == RepeatMode.REPEAT_LIST and self._play_order:
                        nxt_idx = 0
                        has_next = True

                    if has_next and self._next_decoder is not None and self._next_track is not None:
                        self._cur_decoder.close()
                        self._order_cursor = nxt_idx
                        self._cur_track = self._next_track
                        self._cur_decoder = self._next_decoder
                        self._next_decoder = None
                        self._next_track = None
                        self._count_recorded_for_id = None
                        self.dsp.set_format(self._cur_decoder.sample_rate, self._cur_decoder.channels)
                        self._ensure_stream(self._cur_decoder.sample_rate)
                        self._preload_next_decoder()
                        try:
                            self._cur_lyrics = resolve_lyrics_offline(
                                self._cur_track["id"],
                                self._raw_file_path(self._cur_track),
                                self._cur_track["artist"],
                                self._cur_track["title"],
                                self._cur_track.get("lyrics_offset_ms", 0),
                            )
                        except Exception:
                            self._cur_lyrics = None
                        continue
                    else:
                        self._state = "stopped"
                        continue

            dsp_cfg = self.dsp.get_config()
            rg_lin = self.dsp.compute_replay_gain_linear(
                dsp_cfg,
                track.get("rg_track_gain_db"),
                track.get("rg_track_peak"),
                track.get("rg_album_gain_db"),
                track.get("rg_album_peak"),
            )
            # Realtime perceptual volume curve is applied directly in the PortAudio callback for <25ms latency even under Bit-Perfect Bypass
            vol_gain = 1.0

            target_fs = self._active_device_rate
            self._active_resampler = dec_sr != target_fs

            proc64, lim, pk_l, pk_r = self.dsp.process(
                pcm64,
                target_sample_rate=target_fs,
                rg_linear=rg_lin,
                volume_gain=vol_gain,
            )

            # Anti-pop cosine ramp on resume/seek
            if self._fade_in_remaining > 0 and proc64.shape[0] > 0:
                take_f = min(proc64.shape[0], self._fade_in_remaining)
                done_f = self._fade_in_total - self._fade_in_remaining
                t_idx = np.arange(done_f, done_f + take_f, dtype=np.float64) / max(1, self._fade_in_total)
                ramp = 0.5 * (1.0 - np.cos(np.pi * t_idx))[:, np.newaxis]
                proc64[:take_f] *= ramp
                self._fade_in_remaining -= take_f

            out32 = self.dsp.apply_dither_to_float32(proc64, dsp_cfg.dither_mode, 24)
            with self._ctrl_lock:
                if epoch != self._seek_epoch or dec is not self._cur_decoder:
                    continue
                self._last_limiter = lim
                self._last_peak_l = pk_l
                self._last_peak_r = pk_r
                self._update_spectrum(proc64, target_fs)
                self._ring.push(out32, track["id"], dec_pos_ms)

    def _update_spectrum(self, audio_f64: np.ndarray, fs: int) -> None:
        if audio_f64.shape[0] < 256:
            return
        mono = 0.5 * (audio_f64[:, 0] + audio_f64[:, 1]) if audio_f64.shape[1] >= 2 else audio_f64[:, 0]
        n = min(1024, mono.shape[0])
        seg = mono[:n] * np.hanning(n)
        spec = np.abs(np.fft.rfft(seg)) / (n * 0.5)
        freqs = np.fft.rfftfreq(n, d=1.0 / max(8000, fs))
        edges = np.geomspace(30.0, min(18000.0, fs * 0.48), 25)
        bands: list[float] = []
        for i in range(24):
            mask = (freqs >= edges[i]) & (freqs < edges[i + 1])
            val = float(np.max(spec[mask])) if np.any(mask) else 0.0
            db = 20.0 * math.log10(max(val, 1e-4))
            norm = max(0.0, min(1.0, (db + 64.0) / 64.0))
            # Smooth decay
            prev = self._spectrum_bands[i] if i < len(self._spectrum_bands) else 0.0
            bands.append(round(max(norm, prev * 0.72), 3))
        self._spectrum_bands = bands

    def _telemetry_loop(self) -> None:
        while not self._stop_flag:
            if self.on_telemetry is not None:
                try:
                    self.on_telemetry(self.get_telemetry())
                except Exception:
                    pass
            time.sleep(1.0 / 30.0 if self._state == "playing" else 0.25)
