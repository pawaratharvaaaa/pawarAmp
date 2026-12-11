package com.pawar.aetheramp.dsp

import android.media.audiofx.BassBoost
import android.media.audiofx.Equalizer
import android.media.audiofx.PresetReverb
import com.pawar.aetheramp.model.DspConfigData
import com.pawar.aetheramp.model.EqBandData
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.log10
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

class AndroidDspController {

    private var sessionId: Int = 0
    private var equalizer: Equalizer? = null
    private var bassBoost: BassBoost? = null
    private var presetReverb: PresetReverb? = null

    @Volatile
    private var config: DspConfigData = DspConfigData()

    fun getConfig(): DspConfigData = config

    fun attachAudioSession(audioSessionId: Int) {
        if (audioSessionId <= 0 || audioSessionId == sessionId) {
            applyEffectsToHardware()
            return
        }
        releaseEffects()
        sessionId = audioSessionId
        try {
            equalizer = Equalizer(0, audioSessionId)
            bassBoost = BassBoost(0, audioSessionId)
            presetReverb = PresetReverb(0, audioSessionId)
        } catch (_: Exception) {
        }
        applyEffectsToHardware()
    }

    fun updateConfig(newCfg: DspConfigData) {
        config = newCfg
        applyEffectsToHardware()
    }

    fun releaseEffects() {
        try { equalizer?.release() } catch (_: Exception) {}
        try { bassBoost?.release() } catch (_: Exception) {}
        try { presetReverb?.release() } catch (_: Exception) {}
        equalizer = null
        bassBoost = null
        presetReverb = null
    }

    private fun applyEffectsToHardware() {
        val cfg = config
        val bypass = cfg.bitPerfectBypass

        equalizer?.let { eq ->
            try {
                eq.enabled = !bypass && (cfg.eqEnabled || cfg.toneEnabled)
                if (eq.enabled) {
                    val range = eq.bandLevelRange
                    val minMb = range[0].toInt()
                    val maxMb = range[1].toInt()
                    val numBands = eq.numberOfBands.toInt()
                    for (b in 0 until numBands) {
                        val centerHz = eq.getCenterFreq(b.toShort()) / 1000.0
                        val dbGain = totalEqAndToneGainAtHz(cfg, centerHz)
                        val targetMb = (dbGain * 100.0).toInt().coerceIn(minMb, maxMb).toShort()
                        eq.setBandLevel(b.toShort(), targetMb)
                    }
                }
            } catch (_: Exception) {
            }
        }

        bassBoost?.let { bb ->
            try {
                val wantBass = !bypass && cfg.toneEnabled && cfg.bassKnob > 1.0
                bb.enabled = wantBass && bb.strengthSupported
                if (bb.enabled) {
                    val strength = ((cfg.bassKnob / 100.0) * 1000.0).toInt().coerceIn(0, 1000).toShort()
                    bb.setStrength(strength)
                }
            } catch (_: Exception) {
            }
        }

        presetReverb?.let { rev ->
            try {
                rev.enabled = !bypass && cfg.reverbEnabled
                if (rev.enabled) {
                    rev.preset = when {
                        cfg.reverbRoom >= 75 -> PresetReverb.PRESET_LARGEHALL
                        cfg.reverbRoom >= 45 -> PresetReverb.PRESET_MEDIUMHALL
                        else -> PresetReverb.PRESET_SMALLROOM
                    }
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun totalEqAndToneGainAtHz(cfg: DspConfigData, hz: Double): Double {
        var db = if (cfg.eqEnabled) cfg.preampDb else 0.0
        if (cfg.eqEnabled && cfg.bands.isNotEmpty()) {
            // Interpolate / pick nearest configured EQ band + tone shelves
            var bestDist = Double.MAX_VALUE
            var nearestGain = 0.0
            for (band in cfg.bands) {
                if (!band.enabled) continue
                val d = kotlin.math.abs(log10(hz.coerceAtLeast(10.0)) - log10(band.freqHz.coerceAtLeast(10.0)))
                if (d < bestDist) {
                    bestDist = d
                    nearestGain = band.gainDb
                }
            }
            if (bestDist < 0.45) db += nearestGain
        }
        if (cfg.toneEnabled) {
            if (hz <= cfg.bassFreqHz * 2.0) {
                db += (cfg.bassKnob / 100.0) * 12.0 * (1.0 - (hz / (cfg.bassFreqHz * 3.0)).coerceIn(0.0, 0.8))
            }
            if (hz >= cfg.trebleFreqHz * 0.5) {
                db += (cfg.trebleKnob / 100.0) * 12.0 * ((hz / cfg.trebleFreqHz).coerceIn(0.2, 1.0))
            }
        }
        return db
    }

    fun computeFrequencyResponse(cfg: DspConfigData = config, sampleRate: Int = 48000): JSONObject {
        val sr = sampleRate.coerceAtLeast(44100).toDouble()
        val points = 96
        val freqs = DoubleArray(points) { i ->
            20.0 * (20000.0 / 20.0).pow(i.toDouble() / (points - 1))
        }

        if (cfg.bitPerfectBypass) {
            return JSONObject()
                .put("freqs", JSONArray(freqs.toList()))
                .put("gains_db", JSONArray(List(points) { 0.0 }))
        }

        val activeFilters = mutableListOf<DoubleArray>() // b0, b1, b2, a0, a1, a2
        if (cfg.eqEnabled) {
            for (b in cfg.bands) {
                if (b.enabled && b.freqHz > 5.0 && b.freqHz < sr * 0.49) {
                    activeFilters += designBiquad(b, sr)
                }
            }
        }
        if (cfg.toneEnabled) {
            if (kotlin.math.abs(cfg.bassKnob) > 0.05) {
                activeFilters += designBiquad(
                    EqBandData(cfg.bassFreqHz, (cfg.bassKnob / 100.0) * 12.0, 0.71, "low_shelf", true),
                    sr,
                )
            }
            if (kotlin.math.abs(cfg.trebleKnob) > 0.05) {
                activeFilters += designBiquad(
                    EqBandData(cfg.trebleFreqHz, (cfg.trebleKnob / 100.0) * 12.0, 0.71, "high_shelf", true),
                    sr,
                )
            }
        }

        val basePreamp = if (cfg.eqEnabled) cfg.preampDb else 0.0
        val gains = DoubleArray(points) { i ->
            val w = 2.0 * PI * freqs[i] / sr
            var totalDb = basePreamp
            val c1 = cos(w); val s1 = sin(w)
            val c2 = cos(2.0 * w); val s2 = sin(2.0 * w)
            for (c in activeFilters) {
                val numRe = c[0] + c[1] * c1 + c[2] * c2
                val numIm = -(c[1] * s1 + c[2] * s2)
                val denRe = c[3] + c[4] * c1 + c[5] * c2
                val denIm = -(c[4] * s1 + c[5] * s2)
                val mag = hypot(numRe, numIm) / hypot(denRe, denIm).coerceAtLeast(1e-9)
                totalDb += 20.0 * log10(mag.coerceAtLeast(1e-6))
            }
            (kotlin.math.round(totalDb * 100.0) / 100.0).coerceIn(-36.0, 36.0)
        }

        return JSONObject()
            .put("freqs", JSONArray(freqs.toList()))
            .put("gains_db", JSONArray(gains.toList()))
    }

    private fun designBiquad(band: EqBandData, sr: Double): DoubleArray {
        val a = 10.0.pow(band.gainDb / 40.0)
        val w0 = 2.0 * PI * band.freqHz.coerceIn(10.0, sr * 0.48) / sr
        val cosW0 = cos(w0)
        val sinW0 = sin(w0)
        val q = band.q.coerceIn(0.1, 20.0)
        val alpha = sinW0 / (2.0 * q)

        return when (band.filterType) {
            "low_shelf" -> {
                val beta = 2.0 * sqrt(a) * (sinW0 / (2.0 * q.coerceAtLeast(0.3)))
                doubleArrayOf(
                    a * ((a + 1.0) - (a - 1.0) * cosW0 + beta),
                    2.0 * a * ((a - 1.0) - (a + 1.0) * cosW0),
                    a * ((a + 1.0) - (a - 1.0) * cosW0 - beta),
                    (a + 1.0) + (a - 1.0) * cosW0 + beta,
                    -2.0 * ((a - 1.0) + (a + 1.0) * cosW0),
                    (a + 1.0) + (a - 1.0) * cosW0 - beta,
                )
            }
            "high_shelf" -> {
                val beta = 2.0 * sqrt(a) * (sinW0 / (2.0 * q.coerceAtLeast(0.3)))
                doubleArrayOf(
                    a * ((a + 1.0) + (a - 1.0) * cosW0 + beta),
                    -2.0 * a * ((a - 1.0) + (a + 1.0) * cosW0),
                    a * ((a + 1.0) + (a - 1.0) * cosW0 - beta),
                    (a + 1.0) - (a - 1.0) * cosW0 + beta,
                    2.0 * ((a - 1.0) - (a + 1.0) * cosW0),
                    (a + 1.0) - (a - 1.0) * cosW0 - beta,
                )
            }
            "low_pass" -> doubleArrayOf(
                (1.0 - cosW0) / 2.0, 1.0 - cosW0, (1.0 - cosW0) / 2.0,
                1.0 + alpha, -2.0 * cosW0, 1.0 - alpha,
            )
            "high_pass" -> doubleArrayOf(
                (1.0 + cosW0) / 2.0, -(1.0 + cosW0), (1.0 + cosW0) / 2.0,
                1.0 + alpha, -2.0 * cosW0, 1.0 - alpha,
            )
            "band_pass" -> doubleArrayOf(
                alpha, 0.0, -alpha,
                1.0 + alpha, -2.0 * cosW0, 1.0 - alpha,
            )
            else -> doubleArrayOf(
                1.0 + alpha * a, -2.0 * cosW0, 1.0 - alpha * a,
                1.0 + alpha / a, -2.0 * cosW0, 1.0 - alpha / a,
            )
        }
    }
}
