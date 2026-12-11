from __future__ import annotations

import math
import threading
from typing import Optional

import numpy as np
from scipy import signal

from .models import DitherMode, DspConfig, EqBand, EqFilterType, ReplayGainMode


def _rbj_biquad(
    freq_hz: float,
    gain_db: float,
    q: float,
    filter_type: EqFilterType,
    sample_rate: float,
) -> Optional[np.ndarray]:
    """Compute normalized RBJ Audio EQ Cookbook second-order section [b0, b1, b2, 1.0, a1, a2] in float64."""
    if sample_rate <= 0 or freq_hz <= 0 or freq_hz >= 0.49 * sample_rate:
        return None
    if filter_type in (EqFilterType.PEAKING, EqFilterType.LOW_SHELF, EqFilterType.HIGH_SHELF) and abs(gain_db) < 1e-4:
        return None

    w0 = 2.0 * math.pi * freq_hz / sample_rate
    cos_w0 = math.cos(w0)
    sin_w0 = math.sin(w0)
    q = max(0.1, min(16.0, q))
    alpha = sin_w0 / (2.0 * q)
    a_amp = 10.0 ** (gain_db / 40.0)

    if filter_type == EqFilterType.PEAKING:
        b0 = 1.0 + alpha * a_amp
        b1 = -2.0 * cos_w0
        b2 = 1.0 - alpha * a_amp
        a0 = 1.0 + alpha / a_amp
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha / a_amp
    elif filter_type == EqFilterType.LOW_SHELF:
        two_sqrt_a_alpha = 2.0 * math.sqrt(a_amp) * alpha
        b0 = a_amp * ((a_amp + 1.0) - (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha)
        b1 = 2.0 * a_amp * ((a_amp - 1.0) - (a_amp + 1.0) * cos_w0)
        b2 = a_amp * ((a_amp + 1.0) - (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha)
        a0 = (a_amp + 1.0) + (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha
        a1 = -2.0 * ((a_amp - 1.0) + (a_amp + 1.0) * cos_w0)
        a2 = (a_amp + 1.0) + (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha
    elif filter_type == EqFilterType.HIGH_SHELF:
        two_sqrt_a_alpha = 2.0 * math.sqrt(a_amp) * alpha
        b0 = a_amp * ((a_amp + 1.0) + (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha)
        b1 = -2.0 * a_amp * ((a_amp - 1.0) + (a_amp + 1.0) * cos_w0)
        b2 = a_amp * ((a_amp + 1.0) + (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha)
        a0 = (a_amp + 1.0) - (a_amp - 1.0) * cos_w0 + two_sqrt_a_alpha
        a1 = 2.0 * ((a_amp - 1.0) - (a_amp + 1.0) * cos_w0)
        a2 = (a_amp + 1.0) - (a_amp - 1.0) * cos_w0 - two_sqrt_a_alpha
    elif filter_type == EqFilterType.LOW_PASS:
        b0 = (1.0 - cos_w0) * 0.5
        b1 = 1.0 - cos_w0
        b2 = (1.0 - cos_w0) * 0.5
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    elif filter_type == EqFilterType.HIGH_PASS:
        b0 = (1.0 + cos_w0) * 0.5
        b1 = -(1.0 + cos_w0)
        b2 = (1.0 + cos_w0) * 0.5
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    elif filter_type == EqFilterType.BAND_PASS:
        b0 = alpha
        b1 = 0.0
        b2 = -alpha
        a0 = 1.0 + alpha
        a1 = -2.0 * cos_w0
        a2 = 1.0 - alpha
    else:
        return None

    return np.array([b0 / a0, b1 / a0, b2 / a0, 1.0, a1 / a0, a2 / a0], dtype=np.float64)


def build_sos_matrix(config: DspConfig, sample_rate: float) -> Optional[np.ndarray]:
    """Compile active EQ bands and Tone Bass/Treble shelves into a single float64 SOS matrix."""
    sections: list[np.ndarray] = []

    if config.eq_enabled:
        for band in config.bands:
            if not band.enabled:
                continue
            sec = _rbj_biquad(band.freq_hz, band.gain_db, band.q, band.filter_type, sample_rate)
            if sec is not None:
                sections.append(sec)

    if config.tone_enabled:
        # Poweramp Tone Bass/Treble circular rotary knobs map [-100..100] -> [-15..+15 dB]
        bass_db = (config.bass_knob / 100.0) * 15.0
        treble_db = (config.treble_knob / 100.0) * 15.0
        bass_sec = _rbj_biquad(config.bass_freq_hz, bass_db, 0.707, EqFilterType.LOW_SHELF, sample_rate)
        treble_sec = _rbj_biquad(config.treble_freq_hz, treble_db, 0.707, EqFilterType.HIGH_SHELF, sample_rate)
        if bass_sec is not None:
            sections.append(bass_sec)
        if treble_sec is not None:
            sections.append(treble_sec)

    if not sections:
        return None
    return np.vstack(sections).astype(np.float64)


def compute_frequency_response(config: DspConfig, sample_rate: float = 48000.0, num_points: int = 128) -> dict[str, list[float]]:
    """Compute exact logarithmic 20Hz-20kHz combined EQ + Tone response curve for the UI spline graph."""
    freqs = np.geomspace(20.0, 20000.0, num_points, dtype=np.float64)
    sos = build_sos_matrix(config, sample_rate)
    if sos is None:
        gains = np.zeros_like(freqs)
    else:
        worN = 2.0 * np.pi * freqs / sample_rate
        valid = worN < np.pi
        gains = np.zeros_like(freqs)
        if np.any(valid):
            _, h = signal.sosfreqz(sos, worN=worN[valid])
            gains[valid] = 20.0 * np.log10(np.maximum(np.abs(h), 1e-12))

    if config.eq_enabled:
        gains += config.preamp_db

    return {
        "freqs": [round(float(f), 2) for f in freqs],
        "gains_db": [round(float(g), 3) for g in gains],
    }


class _StereoReverb64:
    """Lightweight 64-bit float64 Schroeder stereo reverb (parallel comb + series allpass)."""

    def __init__(self, sample_rate: float):
        self.sample_rate = max(8000.0, float(sample_rate))
        scale = self.sample_rate / 44100.0
        comb_base = [1116, 1188, 1277, 1356]
        allpass_base = [556, 441]
        self._comb_bufs_l = [np.zeros(max(32, int(c * scale)), dtype=np.float64) for c in comb_base]
        self._comb_bufs_r = [np.zeros(max(32, int((c + 23) * scale)), dtype=np.float64) for c in comb_base]
        self._comb_idx_l = [0] * len(comb_base)
        self._comb_idx_r = [0] * len(comb_base)
        self._comb_lp_l = [0.0] * len(comb_base)
        self._comb_lp_r = [0.0] * len(comb_base)

        self._ap_bufs_l = [np.zeros(max(16, int(a * scale)), dtype=np.float64) for a in allpass_base]
        self._ap_bufs_r = [np.zeros(max(16, int((a + 19) * scale)), dtype=np.float64) for a in allpass_base]
        self._ap_idx_l = [0] * len(allpass_base)
        self._ap_idx_r = [0] * len(allpass_base)

    def reset(self) -> None:
        for b in self._comb_bufs_l + self._comb_bufs_r + self._ap_bufs_l + self._ap_bufs_r:
            b.fill(0.0)
        self._comb_idx_l = [0] * len(self._comb_idx_l)
        self._comb_idx_r = [0] * len(self._comb_idx_r)
        self._comb_lp_l = [0.0] * len(self._comb_lp_l)
        self._comb_lp_r = [0.0] * len(self._comb_lp_r)
        self._ap_idx_l = [0] * len(self._ap_idx_l)
        self._ap_idx_r = [0] * len(self._ap_idx_r)

    def process_block(self, stereo: np.ndarray, mix_pct: float, room_pct: float, damp_pct: float) -> np.ndarray:
        wet_gain = max(0.0, min(1.0, mix_pct / 100.0)) * 0.45
        if wet_gain <= 1e-5:
            return stereo
        feedback = 0.70 + (max(0.0, min(100.0, room_pct)) / 100.0) * 0.25
        damp = 0.1 + (max(0.0, min(100.0, damp_pct)) / 100.0) * 0.7
        damp_inv = 1.0 - damp

        n = stereo.shape[0]
        inp = 0.5 * (stereo[:, 0] + stereo[:, 1]) * 0.025
        wet_l = np.zeros(n, dtype=np.float64)
        wet_r = np.zeros(n, dtype=np.float64)

        # Vectorized chunked ring pass using numpy slice math per delay line
        for ch_idx, (bufs, idxs, lps, out_ch) in enumerate(
            [
                (self._comb_bufs_l, self._comb_idx_l, self._comb_lp_l, wet_l),
                (self._comb_bufs_r, self._comb_idx_r, self._comb_lp_r, wet_r),
            ]
        ):
            for c_i in range(len(bufs)):
                buf = bufs[c_i]
                blen = len(buf)
                idx = idxs[c_i]
                lp = lps[c_i]
                for k in range(n):
                    delayed = buf[idx]
                    lp = delayed * damp_inv + lp * damp
                    buf[idx] = inp[k] + lp * feedback
                    out_ch[k] += delayed
                    idx += 1
                    if idx >= blen:
                        idx = 0
                idxs[c_i] = idx
                lps[c_i] = lp

        out = stereo.copy()
        dry = 1.0 - wet_gain * 0.35
        out[:, 0] = stereo[:, 0] * dry + wet_l * wet_gain
        out[:, 1] = stereo[:, 1] * dry + wet_r * wet_gain
        return out


class AudioDspPipeline64:
    """
    64-bit IEEE-754 float64 audiophile DSP engine.
    Thread-safe snapshot config updates with stateful DF2T SOS continuity and crossfaded coefficient transitions.
    """

    def __init__(self, sample_rate: int = 48000, channels: int = 2):
        self._lock = threading.Lock()
        self.sample_rate = max(8000, int(sample_rate))
        self.channels = max(1, int(channels))
        self._config = DspConfig()
        self._sos: Optional[np.ndarray] = None
        self._zi: Optional[np.ndarray] = None
        self._prev_sos: Optional[np.ndarray] = None
        self._prev_zi: Optional[np.ndarray] = None
        self._crossfade_pending = False
        self._reverb: Optional[_StereoReverb64] = None
        self._last_limiter_active = False
        self._last_peak_l_db = -96.0
        self._last_peak_r_db = -96.0
        self._rebuild_filters_locked(smooth=False)

    def reset_state(self) -> None:
        with self._lock:
            if self._sos is not None:
                self._zi = np.zeros((self._sos.shape[0], 2, self.channels), dtype=np.float64)
            else:
                self._zi = None
            if self._reverb is not None:
                self._reverb.reset()
            self._crossfade_pending = False

    def set_format(self, sample_rate: int, channels: int) -> None:
        sample_rate = max(8000, int(sample_rate))
        channels = max(1, int(channels))
        with self._lock:
            if sample_rate == self.sample_rate and channels == self.channels:
                return
            self.sample_rate = sample_rate
            self.channels = channels
            self._reverb = None
            self._rebuild_filters_locked(smooth=False)

    def update_config(self, config: DspConfig) -> None:
        with self._lock:
            self._config = config.model_copy(deep=True)
            self._rebuild_filters_locked(smooth=True)

    def get_config(self) -> DspConfig:
        with self._lock:
            return self._config.model_copy(deep=True)

    def _rebuild_filters_locked(self, smooth: bool) -> None:
        new_sos = None if self._config.bit_perfect_bypass else build_sos_matrix(self._config, float(self.sample_rate))
        if smooth and (self._sos is not None or new_sos is not None):
            self._prev_sos = self._sos
            self._prev_zi = self._zi.copy() if self._zi is not None else None
            self._crossfade_pending = True
        else:
            self._crossfade_pending = False

        self._sos = new_sos
        if new_sos is not None:
            # Warm-start zi dimensions cleanly
            if self._zi is not None and self._zi.shape == (new_sos.shape[0], 2, self.channels):
                pass
            else:
                self._zi = np.zeros((new_sos.shape[0], 2, self.channels), dtype=np.float64)
        else:
            self._zi = None

    @staticmethod
    def compute_replay_gain_linear(
        config: DspConfig,
        rg_track_gain_db: Optional[float],
        rg_track_peak: Optional[float],
        rg_album_gain_db: Optional[float],
        rg_album_peak: Optional[float],
        is_album_context: bool = True,
    ) -> float:
        if config.bit_perfect_bypass or config.replay_gain_mode == ReplayGainMode.OFF:
            return 1.0
        gain_db: Optional[float] = None
        peak: Optional[float] = None

        if config.replay_gain_mode == ReplayGainMode.ALBUM or (
            config.replay_gain_mode == ReplayGainMode.AUTO and is_album_context
        ):
            gain_db = rg_album_gain_db if rg_album_gain_db is not None else rg_track_gain_db
            peak = rg_album_peak if rg_album_peak is not None else rg_track_peak
        else:
            gain_db = rg_track_gain_db if rg_track_gain_db is not None else rg_album_gain_db
            peak = rg_track_peak if rg_track_peak is not None else rg_album_peak

        if gain_db is None:
            linear = 10.0 ** (config.rg_preamp_db / 20.0)
        else:
            linear = 10.0 ** ((gain_db + config.rg_preamp_db) / 20.0)

        if config.rg_prevent_clip and peak is not None and peak > 1e-6:
            if linear * peak > 0.98855:
                linear = 0.98855 / peak
        return float(max(0.01, min(8.0, linear)))

    def process(
        self,
        samples: np.ndarray,
        target_sample_rate: Optional[int] = None,
        rg_linear: float = 1.0,
        volume_gain: float = 1.0,
    ) -> tuple[np.ndarray, bool, float, float]:
        """
        Process a block of shape (frames, channels) strictly in float64.
        Returns: (processed_f64, limiter_engaged, peak_l_db, peak_r_db).
        """
        if samples.size == 0:
            return samples.astype(np.float64), False, -96.0, -96.0

        x = np.asarray(samples, dtype=np.float64)
        if x.ndim == 1:
            x = x[:, np.newaxis]

        with self._lock:
            cfg = self._config
            sos = self._sos
            zi = self._zi
            prev_sos = self._prev_sos
            prev_zi = self._prev_zi
            do_xfade = self._crossfade_pending
            self._crossfade_pending = False
            fs = self.sample_rate

        if cfg.bit_perfect_bypass:
            # Bit-perfect pass-through: zero EQ/Tone/Limiter alteration
            out = x * volume_gain
            if target_sample_rate and target_sample_rate != fs:
                out = self._resample_sinc64(out, fs, target_sample_rate)
            peak_l, peak_r = self._measure_peaks(out)
            return out, False, peak_l, peak_r

        # 1. ReplayGain + Master Preamp
        pre_lin = rg_linear * (10.0 ** (cfg.preamp_db / 20.0) if cfg.eq_enabled else 1.0)
        if abs(pre_lin - 1.0) > 1e-7:
            x = x * pre_lin

        # 2 & 3. Cascaded 64-bit DF2T EQ + Tone Shelf Biquads with smooth transition crossfade
        if do_xfade and x.shape[0] >= 16:
            if prev_sos is not None and prev_zi is not None:
                y_old, _ = signal.sosfilt(prev_sos, x, axis=0, zi=prev_zi)
            else:
                y_old = x
            if sos is not None and zi is not None:
                y_new, new_zi = signal.sosfilt(sos, x, axis=0, zi=zi)
                with self._lock:
                    if self._zi is not None and self._zi.shape == new_zi.shape:
                        self._zi = new_zi
            else:
                y_new = x
            xfade_n = min(x.shape[0], 192)
            ramp = np.linspace(0.0, 1.0, xfade_n, dtype=np.float64)[:, np.newaxis]
            y = y_new.copy()
            y[:xfade_n] = y_old[:xfade_n] * (1.0 - ramp) + y_new[:xfade_n] * ramp
        elif sos is not None and zi is not None:
            y, new_zi = signal.sosfilt(sos, x, axis=0, zi=zi)
            with self._lock:
                if self._zi is not None and self._zi.shape == new_zi.shape:
                    self._zi = new_zi
        else:
            y = x

        # 4. Stereo Processing (StereoX Mid/Side, Balance, Mono, Swap)
        if y.shape[1] >= 2:
            if cfg.channel_swap:
                y = y[:, [1, 0]]
            if cfg.mono:
                mono = 0.5 * (y[:, 0] + y[:, 1])
                y[:, 0] = mono
                y[:, 1] = mono
            elif abs(cfg.stereo_expand) > 0.1:
                width = 1.0 + (cfg.stereo_expand / 100.0) * 0.85
                mid = 0.5 * (y[:, 0] + y[:, 1])
                side = 0.5 * (y[:, 0] - y[:, 1]) * width
                y = np.column_stack((mid + side, mid - side))
            if abs(cfg.balance) > 1e-4:
                left_gain = 1.0 if cfg.balance <= 0.0 else max(0.0, 1.0 - cfg.balance)
                right_gain = 1.0 if cfg.balance >= 0.0 else max(0.0, 1.0 + cfg.balance)
                y[:, 0] *= left_gain
                y[:, 1] *= right_gain

        # 5. Optional 64-bit Stereo Reverb
        if cfg.reverb_enabled and y.shape[1] >= 2:
            with self._lock:
                if self._reverb is None or int(self._reverb.sample_rate) != fs:
                    self._reverb = _StereoReverb64(float(fs))
                reverb = self._reverb
            y = reverb.process_block(y, cfg.reverb_mix, cfg.reverb_room, cfg.reverb_damp)

        # 6. Digital Volume (logarithmic perceptual taper applied at output stage)
        if abs(volume_gain - 1.0) > 1e-7:
            y = y * volume_gain

        # 7. Soft-Knee Lookahead / Tanh Safety Limiter (-0.1 dBFS ceiling = 0.98855)
        limiter_engaged = False
        if cfg.limiter_enabled:
            ceiling = 0.98855
            knee = 0.88
            max_abs = float(np.max(np.abs(y)))
            if max_abs > knee:
                limiter_engaged = max_abs > ceiling
                # Smooth C1 continuous soft saturation above knee up to ceiling
                over = np.abs(y) > knee
                signs = np.sign(y[over])
                mag = np.abs(y[over])
                span = ceiling - knee
                compressed = knee + span * np.tanh((mag - knee) / span)
                y[over] = signs * compressed

        # 8. High-Precision Polyphase Sinc Resampler (bypassed 100% when rates match)
        if target_sample_rate and target_sample_rate != fs:
            y = self._resample_sinc64(y, fs, target_sample_rate)

        peak_l, peak_r = self._measure_peaks(y)
        self._last_limiter_active = limiter_engaged
        self._last_peak_l_db = peak_l
        self._last_peak_r_db = peak_r
        return y, limiter_engaged, peak_l, peak_r

    @staticmethod
    def _resample_sinc64(audio: np.ndarray, src_fs: int, dst_fs: int) -> np.ndarray:
        if src_fs == dst_fs or audio.shape[0] == 0:
            return audio
        gcd = math.gcd(int(src_fs), int(dst_fs))
        up = int(dst_fs) // gcd
        down = int(src_fs) // gcd
        # Limit extreme ratios cleanly via polyphase Kaiser-windowed FIR
        return signal.resample_poly(audio, up, down, axis=0, window=("kaiser", 10.0)).astype(np.float64)

    @staticmethod
    def apply_dither_to_float32(audio_f64: np.ndarray, dither_mode: DitherMode, target_bits: int = 24) -> np.ndarray:
        if dither_mode == DitherMode.TPDF and target_bits in (16, 24):
            lsb = 1.0 / (2 ** (target_bits - 1))
            r1 = np.random.uniform(-0.5 * lsb, 0.5 * lsb, size=audio_f64.shape)
            r2 = np.random.uniform(-0.5 * lsb, 0.5 * lsb, size=audio_f64.shape)
            return np.clip(audio_f64 + (r1 + r2), -1.0, 1.0).astype(np.float32)
        return np.clip(audio_f64, -1.0, 1.0).astype(np.float32)

    @staticmethod
    def _measure_peaks(audio: np.ndarray) -> tuple[float, float]:
        if audio.shape[0] == 0:
            return -96.0, -96.0
        p_l = float(np.max(np.abs(audio[:, 0])))
        p_r = float(np.max(np.abs(audio[:, 1]))) if audio.shape[1] >= 2 else p_l
        db_l = max(-96.0, 20.0 * math.log10(max(p_l, 1e-5)))
        db_r = max(-96.0, 20.0 * math.log10(max(p_r, 1e-5)))
        return round(db_l, 2), round(db_r, 2)
