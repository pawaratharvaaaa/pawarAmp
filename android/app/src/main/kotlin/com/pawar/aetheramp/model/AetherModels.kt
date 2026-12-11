package com.pawar.aetheramp.model

import org.json.JSONArray
import org.json.JSONObject

object IsoBands {
    val ISO_10 = listOf(31.25, 62.5, 125.0, 250.0, 500.0, 1000.0, 2000.0, 4000.0, 8000.0, 16000.0)
    val ISO_15 = listOf(25.0, 40.0, 63.0, 100.0, 160.0, 250.0, 400.0, 630.0, 1000.0, 1600.0, 2500.0, 4000.0, 6300.0, 10000.0, 16000.0)
    val ISO_32 = listOf(
        20.0, 25.0, 31.5, 40.0, 50.0, 63.0, 80.0, 100.0,
        125.0, 160.0, 200.0, 250.0, 315.0, 400.0, 500.0, 630.0,
        800.0, 1000.0, 1250.0, 1600.0, 2000.0, 2500.0, 3150.0, 4000.0,
        5000.0, 6300.0, 8000.0, 10000.0, 12500.0, 14000.0, 16000.0, 20000.0,
    )

    fun makeGraphicBands(gains: List<Double>, freqs: List<Double> = ISO_10): List<EqBandData> {
        val q = when {
            freqs.size <= 10 -> 1.41
            freqs.size <= 15 -> 2.1
            else -> 4.3
        }
        return freqs.mapIndexed { idx, f ->
            EqBandData(
                freqHz = f,
                gainDb = if (idx < gains.size) gains[idx] else 0.0,
                q = q,
                filterType = "peaking",
                enabled = true,
            )
        }
    }
}

data class EqBandData(
    val freqHz: Double,
    val gainDb: Double,
    val q: Double = 1.41,
    val filterType: String = "peaking",
    val enabled: Boolean = true,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("freq_hz", freqHz)
        .put("gain_db", gainDb)
        .put("q", q)
        .put("filter_type", filterType)
        .put("enabled", enabled)

    companion object {
        fun fromJson(o: JSONObject): EqBandData = EqBandData(
            freqHz = o.optDouble("freq_hz", 1000.0),
            gainDb = o.optDouble("gain_db", 0.0),
            q = o.optDouble("q", 1.41),
            filterType = o.optString("filter_type", "peaking"),
            enabled = o.optBoolean("enabled", true),
        )
    }
}

data class DspConfigData(
    val eqEnabled: Boolean = true,
    val toneEnabled: Boolean = true,
    val limiterEnabled: Boolean = true,
    val mode: String = "graphic",
    val graphicBandCount: Int = 10,
    val preampDb: Double = 0.0,
    val bassKnob: Double = 0.0,
    val trebleKnob: Double = 0.0,
    val bassFreqHz: Double = 85.0,
    val trebleFreqHz: Double = 10000.0,
    val stereoExpand: Double = 0.0,
    val balance: Double = 0.0,
    val mono: Boolean = false,
    val channelSwap: Boolean = false,
    val reverbEnabled: Boolean = false,
    val reverbMix: Double = 18.0,
    val reverbRoom: Double = 45.0,
    val reverbDamp: Double = 50.0,
    val tempo: Double = 1.0,
    val replayGainMode: String = "auto",
    val rgPreampDb: Double = 0.0,
    val rgPreventClip: Boolean = true,
    val ditherMode: String = "tpdf",
    val bitPerfectBypass: Boolean = false,
    val bands: List<EqBandData> = IsoBands.makeGraphicBands(List(10) { 0.0 }),
    val activePresetName: String = "Flat",
) {
    fun toJson(): JSONObject = JSONObject()
        .put("eq_enabled", eqEnabled)
        .put("tone_enabled", toneEnabled)
        .put("limiter_enabled", limiterEnabled)
        .put("mode", mode)
        .put("graphic_band_count", graphicBandCount)
        .put("preamp_db", preampDb)
        .put("bass_knob", bassKnob)
        .put("treble_knob", trebleKnob)
        .put("bass_freq_hz", bassFreqHz)
        .put("treble_freq_hz", trebleFreqHz)
        .put("stereo_expand", stereoExpand)
        .put("balance", balance)
        .put("mono", mono)
        .put("channel_swap", channelSwap)
        .put("reverb_enabled", reverbEnabled)
        .put("reverb_mix", reverbMix)
        .put("reverb_room", reverbRoom)
        .put("reverb_damp", reverbDamp)
        .put("tempo", tempo)
        .put("replay_gain_mode", replayGainMode)
        .put("rg_preamp_db", rgPreampDb)
        .put("rg_prevent_clip", rgPreventClip)
        .put("dither_mode", ditherMode)
        .put("bit_perfect_bypass", bitPerfectBypass)
        .put("bands", JSONArray().apply { bands.forEach { put(it.toJson()) } })
        .put("active_preset_name", activePresetName)

    companion object {
        fun fromJson(o: JSONObject): DspConfigData {
            val arr = o.optJSONArray("bands")
            val parsedBands = mutableListOf<EqBandData>()
            if (arr != null) {
                for (i in 0 until arr.length()) {
                    arr.optJSONObject(i)?.let { parsedBands.add(EqBandData.fromJson(it)) }
                }
            }
            return DspConfigData(
                eqEnabled = o.optBoolean("eq_enabled", true),
                toneEnabled = o.optBoolean("tone_enabled", true),
                limiterEnabled = o.optBoolean("limiter_enabled", true),
                mode = o.optString("mode", "graphic"),
                graphicBandCount = o.optInt("graphic_band_count", 10),
                preampDb = o.optDouble("preamp_db", 0.0),
                bassKnob = o.optDouble("bass_knob", 0.0),
                trebleKnob = o.optDouble("treble_knob", 0.0),
                bassFreqHz = o.optDouble("bass_freq_hz", 85.0),
                trebleFreqHz = o.optDouble("treble_freq_hz", 10000.0),
                stereoExpand = o.optDouble("stereo_expand", 0.0),
                balance = o.optDouble("balance", 0.0),
                mono = o.optBoolean("mono", false),
                channelSwap = o.optBoolean("channel_swap", false),
                reverbEnabled = o.optBoolean("reverb_enabled", false),
                reverbMix = o.optDouble("reverb_mix", 18.0),
                reverbRoom = o.optDouble("reverb_room", 45.0),
                reverbDamp = o.optDouble("reverb_damp", 50.0),
                tempo = o.optDouble("tempo", 1.0),
                replayGainMode = o.optString("replay_gain_mode", "auto"),
                rgPreampDb = o.optDouble("rg_preamp_db", 0.0),
                rgPreventClip = o.optBoolean("rg_prevent_clip", true),
                ditherMode = o.optString("dither_mode", "tpdf"),
                bitPerfectBypass = o.optBoolean("bit_perfect_bypass", false),
                bands = if (parsedBands.isNotEmpty()) parsedBands else IsoBands.makeGraphicBands(List(10) { 0.0 }),
                activePresetName = o.optString("active_preset_name", "Flat"),
            )
        }
    }
}

data class EqPresetData(
    val id: Long = 0,
    val name: String,
    val isBuiltin: Boolean = false,
    val mode: String = "graphic",
    val preampDb: Double = 0.0,
    val bassKnob: Double = 0.0,
    val trebleKnob: Double = 0.0,
    val stereoExpand: Double = 0.0,
    val limiterEnabled: Boolean = true,
    val bands: List<EqBandData>,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("id", id)
        .put("name", name)
        .put("is_builtin", isBuiltin)
        .put("mode", mode)
        .put("preamp_db", preampDb)
        .put("bass_knob", bassKnob)
        .put("treble_knob", trebleKnob)
        .put("stereo_expand", stereoExpand)
        .put("limiter_enabled", limiterEnabled)
        .put("bands", JSONArray().apply { bands.forEach { put(it.toJson()) } })
}

data class OutputConfigData(
    val deviceId: String? = null,
    val exclusiveMode: Boolean = false,
    val targetSampleRate: Int? = null,
    val bufferMs: Int = 60,
    val crossfadeMs: Int = 0,
    val gapless: Boolean = true,
    val volume: Double = 0.85,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("device_id", deviceId ?: JSONObject.NULL)
        .put("exclusive_mode", exclusiveMode)
        .put("target_sample_rate", targetSampleRate ?: JSONObject.NULL)
        .put("buffer_ms", bufferMs)
        .put("crossfade_ms", crossfadeMs)
        .put("gapless", gapless)
        .put("volume", volume)

    companion object {
        fun fromJson(o: JSONObject): OutputConfigData = OutputConfigData(
            deviceId = if (o.isNull("device_id")) null else o.optString("device_id").ifBlank { null },
            exclusiveMode = o.optBoolean("exclusive_mode", false),
            targetSampleRate = if (o.isNull("target_sample_rate")) null else o.optInt("target_sample_rate").takeIf { it > 0 },
            bufferMs = o.optInt("buffer_ms", 60),
            crossfadeMs = o.optInt("crossfade_ms", 0),
            gapless = o.optBoolean("gapless", true),
            volume = o.optDouble("volume", 0.85),
        )
    }
}

data class TrackData(
    val id: Long,
    val folderId: Long,
    val filePath: String,
    val title: String,
    val artist: String,
    val albumArtist: String? = null,
    val album: String = "Unknown Album",
    val genre: String? = null,
    val trackNumber: Int? = null,
    val discNumber: Int? = null,
    val year: Int? = null,
    val durationMs: Long = 0,
    val codec: String = "AUDIO",
    val sampleRate: Int = 48000,
    val bitDepth: Int = 16,
    val channels: Int = 2,
    val bitrateKbps: Int = 0,
    val rgTrackGainDb: Double? = null,
    val rgTrackPeak: Double? = null,
    val rgAlbumGainDb: Double? = null,
    val rgAlbumPeak: Double? = null,
    val rating: Int = 0,
    val playCount: Int = 0,
    val artworkHash: String? = null,
    val dominantColor: String = "#ff9e2c",
    val secondaryColor: String = "#38bdf8",
    val hasEmbeddedLyrics: Boolean = false,
    val lyricsOffsetMs: Int = 0,
) {
    fun toJson(queuePos: Int? = null): JSONObject = JSONObject().apply {
        put("id", id)
        put("folder_id", folderId)
        put("file_path", filePath)
        put("cue_sheet_path", JSONObject.NULL)
        put("cue_index_start_ms", JSONObject.NULL)
        put("cue_index_end_ms", JSONObject.NULL)
        put("title", title)
        put("artist", artist)
        put("album_artist", albumArtist ?: JSONObject.NULL)
        put("album", album)
        put("genre", genre ?: JSONObject.NULL)
        put("track_number", trackNumber ?: JSONObject.NULL)
        put("disc_number", discNumber ?: JSONObject.NULL)
        put("year", year ?: JSONObject.NULL)
        put("duration_ms", durationMs)
        put("codec", codec)
        put("sample_rate", sampleRate)
        put("bit_depth", bitDepth)
        put("channels", channels)
        put("bitrate_kbps", bitrateKbps)
        put("rg_track_gain_db", rgTrackGainDb ?: JSONObject.NULL)
        put("rg_track_peak", rgTrackPeak ?: JSONObject.NULL)
        put("rg_album_gain_db", rgAlbumGainDb ?: JSONObject.NULL)
        put("rg_album_peak", rgAlbumPeak ?: JSONObject.NULL)
        put("rating", rating)
        put("play_count", playCount)
        put("artwork_hash", artworkHash ?: JSONObject.NULL)
        put("dominant_color", dominantColor)
        put("secondary_color", secondaryColor)
        put("has_embedded_lyrics", hasEmbeddedLyrics)
        put("lyrics_offset_ms", lyricsOffsetMs)
        if (queuePos != null) put("queue_position", queuePos)
    }
}

data class LyricWordData(val startMs: Int, val text: String) {
    fun toJson(): JSONObject = JSONObject().put("start_ms", startMs).put("text", text)
}

data class LyricLineData(
    val timestampMs: Int?,
    val text: String,
    val words: List<LyricWordData> = emptyList(),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("timestamp_ms", timestampMs ?: JSONObject.NULL)
        .put("text", text)
        .put("words", JSONArray().apply { words.forEach { put(it.toJson()) } })
}

data class LyricsDocData(
    val trackId: Long,
    val synced: Boolean,
    val enhanced: Boolean,
    val sourceType: String,
    val sourcePath: String?,
    val encoding: String,
    val offsetMs: Int,
    val rawText: String,
    val lines: List<LyricLineData>,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("track_id", trackId)
        .put("synced", synced)
        .put("enhanced", enhanced)
        .put("source_type", sourceType)
        .put("source_path", sourcePath ?: JSONObject.NULL)
        .put("encoding", encoding)
        .put("offset_ms", offsetMs)
        .put("raw_text", rawText)
        .put("lines", JSONArray().apply { lines.forEach { put(it.toJson()) } })
}

data class PlaybackTelemetryData(
    val trackId: Long? = null,
    val state: String = "stopped",
    val positionMs: Long = 0,
    val durationMs: Long = 0,
    val peakLDb: Double = -96.0,
    val peakRDb: Double = -96.0,
    val limiterActive: Boolean = false,
    val sourceSampleRate: Int = 0,
    val sourceBitDepth: Int = 0,
    val sourceCodec: String = "",
    val activeSampleRate: Int = 48000,
    val activeBitDepth: Int = 32,
    val resamplerActive: Boolean = false,
    val outputBackendLabel: String = "Android Media3 / AudioTrack",
    val repeatMode: String = "repeat_list",
    val shuffleMode: String = "off",
    val volume: Double = 0.85,
    val queueIndex: Int = -1,
    val queueLength: Int = 0,
    val activeLyricIndex: Int = -1,
    val spectrumBands: List<Double> = emptyList(),
) {
    fun toJson(): JSONObject = JSONObject()
        .put("track_id", trackId ?: JSONObject.NULL)
        .put("state", state)
        .put("position_ms", positionMs)
        .put("duration_ms", durationMs)
        .put("peak_l_db", peakLDb)
        .put("peak_r_db", peakRDb)
        .put("limiter_active", limiterActive)
        .put("source_sample_rate", sourceSampleRate)
        .put("source_bit_depth", sourceBitDepth)
        .put("source_codec", sourceCodec)
        .put("active_sample_rate", activeSampleRate)
        .put("active_bit_depth", activeBitDepth)
        .put("resampler_active", resamplerActive)
        .put("output_backend_label", outputBackendLabel)
        .put("repeat_mode", repeatMode)
        .put("shuffle_mode", shuffleMode)
        .put("volume", volume)
        .put("queue_index", queueIndex)
        .put("queue_length", queueLength)
        .put("active_lyric_index", activeLyricIndex)
        .put("spectrum_bands", JSONArray(spectrumBands))
}
