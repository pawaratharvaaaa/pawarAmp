package com.pawar.aetheramp.service

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.annotation.OptIn
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import com.pawar.aetheramp.MainActivity
import com.pawar.aetheramp.data.LibraryDatabase
import com.pawar.aetheramp.dsp.AndroidDspController
import com.pawar.aetheramp.media.AudioMetadataExtractor
import com.pawar.aetheramp.media.LyricsResolver
import com.pawar.aetheramp.model.DspConfigData
import com.pawar.aetheramp.model.LyricsDocData
import com.pawar.aetheramp.model.OutputConfigData
import com.pawar.aetheramp.model.PlaybackTelemetryData
import com.pawar.aetheramp.model.TrackData
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.Executors
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

@OptIn(UnstableApi::class)
class AetherPlaybackService : MediaSessionService() {

    companion object {
        @Volatile
        var instance: AetherPlaybackService? = null
            private set

        @Volatile
        var telemetryListener: ((PlaybackTelemetryData) -> Unit)? = null

        fun ensureStarted(context: Context) {
            if (instance == null) {
                val intent = Intent(context.applicationContext, AetherPlaybackService::class.java)
                context.applicationContext.startService(intent)
            }
        }
    }

    private lateinit var mainHandler: Handler
    lateinit var db: LibraryDatabase
        private set
    lateinit var extractor: AudioMetadataExtractor
        private set
    lateinit var lyricsResolver: LyricsResolver
        private set
    val dspController = AndroidDspController()

    private lateinit var player: ExoPlayer
    private var mediaSession: MediaSession? = null

    private val queueLock = Any()
    private val queueTracks = mutableListOf<TrackData>()
    private var currentIndex: Int = -1
    private var repeatModeStr: String = "repeat_list"
    private var shuffleModeStr: String = "off"
    private var volume: Double = 0.85
    private var outputConfig: OutputConfigData = OutputConfigData()
    private var currentLyricsDoc: LyricsDocData? = null
    private var spectrumTick: Int = 0
    private val ioExecutor = Executors.newSingleThreadExecutor()

    private val telemetryRunnable = object : Runnable {
        override fun run() {
            if (player.isPlaying) {
                telemetryListener?.invoke(getTelemetrySync())
                mainHandler.postDelayed(this, 100L)
            }
        }
    }

    private fun ensureTelemetryLoop(playing: Boolean) {
        mainHandler.removeCallbacks(telemetryRunnable)
        if (playing) {
            mainHandler.postDelayed(telemetryRunnable, 100L)
        }
    }

    override fun onCreate() {
        super.onCreate()
        instance = this
        mainHandler = Handler(Looper.getMainLooper())
        db = LibraryDatabase.getInstance(this)
        extractor = AudioMetadataExtractor(this)
        lyricsResolver = LyricsResolver(this, extractor)

        // Hydrate saved DSP & output configs
        db.getState("dsp_config")?.let { raw ->
            try {
                dspController.updateConfig(DspConfigData.fromJson(JSONObject(raw)))
            } catch (_: Exception) {}
        }
        db.getState("output_config")?.let { raw ->
            try {
                outputConfig = OutputConfigData.fromJson(JSONObject(raw))
                volume = outputConfig.volume.coerceIn(0.0, 1.0)
            } catch (_: Exception) {}
        }

        val audioAttrs = AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MUSIC)
            .build()

        player = ExoPlayer.Builder(this)
            .setAudioAttributes(audioAttrs, true)
            .setHandleAudioBecomingNoisy(true)
            .build().apply {
                repeatMode = Player.REPEAT_MODE_ALL
                shuffleModeEnabled = false
                this.volume = perceptualGain(this@AetherPlaybackService.volume)
                addListener(object : Player.Listener {
                    override fun onIsPlayingChanged(isPlaying: Boolean) {
                        ensureTelemetryLoop(isPlaying)
                        telemetryListener?.invoke(getTelemetrySync())
                    }

                    override fun onPlaybackStateChanged(playbackState: Int) {
                        telemetryListener?.invoke(getTelemetrySync())
                    }

                    override fun onMediaItemTransition(mediaItem: MediaItem?, reason: Int) {
                        val transitioned: TrackData?
                        synchronized(queueLock) {
                            val idx = this@apply.currentMediaItemIndex
                            transitioned = if (idx in queueTracks.indices) {
                                currentIndex = idx
                                currentLyricsDoc = null
                                queueTracks[idx]
                            } else {
                                null
                            }
                        }
                        transitioned?.let { loadTrackMetaAsync(it) }
                        telemetryListener?.invoke(getTelemetrySync())
                    }

                    override fun onAudioSessionIdChanged(audioSessionId: Int) {
                        dspController.attachAudioSession(audioSessionId)
                    }
                })
            }

        dspController.attachAudioSession(player.audioSessionId)

        val launchIntent = Intent(this, MainActivity::class.java)
        val pendingActivity = PendingIntent.getActivity(
            this,
            1001,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        mediaSession = MediaSession.Builder(this, player)
            .setSessionActivity(pendingActivity)
            .build()

        mainHandler.post(telemetryRunnable)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onTaskRemoved(rootIntent: Intent?) {
        if (!player.playWhenReady || player.mediaItemCount == 0) {
            stopSelf()
        }
    }

    override fun onDestroy() {
        mainHandler.removeCallbacks(telemetryRunnable)
        ioExecutor.shutdownNow()
        dspController.releaseEffects()
        mediaSession?.run {
            player.release()
            release()
            mediaSession = null
        }
        instance = null
        super.onDestroy()
    }

    private fun perceptualGain(v: Double): Float {
        val c = v.coerceIn(0.0, 1.0)
        return if (c <= 0.001) 0f else c.pow(1.6).toFloat()
    }

    private fun toMediaItem(t: TrackData): MediaItem {
        val uri = if (t.filePath.startsWith("content://")) {
            Uri.parse(t.filePath)
        } else {
            Uri.fromFile(File(t.filePath))
        }
        val metaBuilder = MediaMetadata.Builder()
            .setTitle(t.title)
            .setArtist(t.artist)
            .setAlbumTitle(t.album)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)

        t.artworkHash?.let { hash ->
            extractor.getArtworkFile(hash)?.let { artFile ->
                metaBuilder.setArtworkUri(Uri.fromFile(artFile))
            }
        }

        return MediaItem.Builder()
            .setMediaId(t.id.toString())
            .setUri(uri)
            .setMediaMetadata(metaBuilder.build())
            .build()
    }

    private fun loadTrackMetaAsync(t: TrackData, countPlay: Boolean = true) {
        ioExecutor.execute {
            val doc = lyricsResolver.resolveOffline(t.id, t.filePath, t.artist, t.title, t.lyricsOffsetMs)
            if (countPlay) {
                try { db.incrementPlayCount(t.id) } catch (_: Exception) {}
            }
            synchronized(queueLock) {
                if (queueTracks.getOrNull(currentIndex)?.id == t.id) {
                    currentLyricsDoc = doc
                }
            }
        }
    }

    fun reloadCurrentLyrics() {
        val t = synchronized(queueLock) {
            queueTracks.getOrNull(currentIndex)?.let { cur ->
                val fresh = db.getTrack(cur.id) ?: cur
                queueTracks[currentIndex] = fresh
                fresh
            }
        }
        if (t != null) {
            loadTrackMetaAsync(t, countPlay = false)
        }
    }

    private fun runOnMainSync(block: () -> Unit) {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            block()
        } else {
            val done = java.util.concurrent.CountDownLatch(1)
            mainHandler.post {
                try { block() } finally { done.countDown() }
            }
            done.await()
        }
    }

    fun playQueue(trackIds: List<Long>, startIndex: Int): PlaybackTelemetryData {
        val tracks = db.getTracksByIds(trackIds)
        if (tracks.isEmpty()) return getTelemetry()
        val safeIdx = startIndex.coerceIn(0, tracks.lastIndex)

        val target = tracks[safeIdx]
        val items = tracks.map { toMediaItem(it) }
        runOnMainSync {
            synchronized(queueLock) {
                queueTracks.clear()
                queueTracks.addAll(tracks)
                currentIndex = safeIdx
                currentLyricsDoc = null
            }
            player.setMediaItems(items, safeIdx, 0L)
            player.prepare()
            player.play()
        }
        loadTrackMetaAsync(target, countPlay = true)
        return getTelemetry()
    }

    fun enqueueTrack(trackId: Long, playNext: Boolean): Boolean {
        val t = db.getTrack(trackId) ?: return false
        var addedPlayImmediately = false
        val item = toMediaItem(t)
        runOnMainSync {
            synchronized(queueLock) {
                if (queueTracks.isEmpty()) {
                    queueTracks.add(t)
                    currentIndex = 0
                    currentLyricsDoc = null
                    addedPlayImmediately = true
                } else if (playNext) {
                    val insertAt = (currentIndex + 1).coerceIn(0, queueTracks.size)
                    queueTracks.add(insertAt, t)
                    player.addMediaItem(insertAt, item)
                } else {
                    queueTracks.add(t)
                    player.addMediaItem(item)
                }
            }
            if (addedPlayImmediately) {
                player.setMediaItems(listOf(item), 0, 0L)
                player.prepare()
                player.play()
            }
        }
        if (addedPlayImmediately) loadTrackMetaAsync(t, countPlay = true)
        return true
    }

    fun reorderQueue(fromIdx: Int, toIdx: Int): Boolean {
        var ok = false
        runOnMainSync {
            synchronized(queueLock) {
                if (fromIdx !in queueTracks.indices || toIdx !in queueTracks.indices || fromIdx == toIdx) return@synchronized
                val moved = queueTracks.removeAt(fromIdx)
                queueTracks.add(toIdx, moved)
                currentIndex = when (currentIndex) {
                    fromIdx -> toIdx
                    in (min(fromIdx, toIdx))..(max(fromIdx, toIdx)) -> {
                        if (fromIdx < toIdx) currentIndex - 1 else currentIndex + 1
                    }
                    else -> currentIndex
                }
                player.moveMediaItem(fromIdx, toIdx)
                ok = true
            }
        }
        return ok
    }

    fun jumpQueueIndex(index: Int): Boolean {
        var picked: TrackData? = null
        runOnMainSync {
            synchronized(queueLock) {
                if (index !in queueTracks.indices) return@synchronized
                currentIndex = index
                currentLyricsDoc = null
                picked = queueTracks[index]
            }
            if (picked != null) {
                player.seekTo(index, 0L)
                player.play()
            }
        }
        picked?.let { loadTrackMetaAsync(it, countPlay = true) }
        return picked != null
    }

    fun removeQueueIndex(index: Int): Boolean {
        var ok = false
        var newCur: TrackData? = null
        runOnMainSync {
            synchronized(queueLock) {
                if (index !in queueTracks.indices) return@synchronized
                queueTracks.removeAt(index)
                player.removeMediaItem(index)
                when {
                    queueTracks.isEmpty() -> {
                        currentIndex = -1
                        currentLyricsDoc = null
                    }
                    index < currentIndex -> currentIndex--
                    index == currentIndex -> {
                        currentIndex = currentIndex.coerceIn(0, queueTracks.lastIndex)
                        currentLyricsDoc = null
                        newCur = queueTracks[currentIndex]
                    }
                }
                ok = true
            }
        }
        newCur?.let { loadTrackMetaAsync(it, countPlay = false) }
        return ok
    }

    fun clearUpcomingQueue() {
        runOnMainSync {
            synchronized(queueLock) {
                if (currentIndex in queueTracks.indices && queueTracks.size > currentIndex + 1) {
                    val removeStart = currentIndex + 1
                    val removeEnd = queueTracks.size
                    queueTracks.subList(removeStart, removeEnd).clear()
                    player.removeMediaItems(removeStart, removeEnd)
                }
            }
        }
    }

    fun getQueueSnapshot(): JSONObject {
        val arr = JSONArray()
        var idx = -1
        synchronized(queueLock) {
            idx = currentIndex
            queueTracks.forEachIndexed { i, t -> arr.put(t.toJson(queuePos = i)) }
        }
        return JSONObject()
            .put("current_index", idx)
            .put("tracks", arr)
            .put("telemetry", getTelemetry().toJson())
    }

    fun transport(action: String, force: Boolean = false): PlaybackTelemetryData {
        runOnMainSync {
            when (action) {
                "play" -> {
                    if (player.mediaItemCount == 0 && queueTracks.isNotEmpty()) {
                        player.setMediaItems(queueTracks.map { toMediaItem(it) }, max(0, currentIndex), 0L)
                        player.prepare()
                    }
                    player.play()
                }
                "pause" -> player.pause()
                "toggle" -> {
                    if (player.isPlaying) player.pause() else player.play()
                }
                "next", "next-category" -> {
                    if (player.hasNextMediaItem()) {
                        player.seekToNextMediaItem()
                        player.play()
                    } else if (queueTracks.isNotEmpty()) {
                        player.seekTo(0, 0L)
                        player.play()
                    }
                }
                "prev", "prev-category" -> {
                    if (!force && player.currentPosition > 3000L) {
                        player.seekTo(0L)
                    } else if (player.hasPreviousMediaItem()) {
                        player.seekToPreviousMediaItem()
                        player.play()
                    } else if (queueTracks.isNotEmpty()) {
                        player.seekTo(queueTracks.lastIndex, 0L)
                        player.play()
                    }
                }
            }
        }
        return getTelemetry()
    }

    fun seekMs(posMs: Long): PlaybackTelemetryData {
        runOnMainSync {
            player.seekTo(posMs.coerceAtLeast(0L))
        }
        return getTelemetry()
    }

    fun setVolume(vol: Double): PlaybackTelemetryData {
        val clamped = vol.coerceIn(0.0, 1.0)
        volume = clamped
        outputConfig = outputConfig.copy(volume = clamped)
        db.setState("output_config", outputConfig.toJson().toString())
        runOnMainSync {
            player.volume = perceptualGain(clamped)
        }
        return getTelemetry()
    }

    fun setModes(repeat: String?, shuffle: String?): PlaybackTelemetryData {
        runOnMainSync {
            repeat?.let { r ->
                repeatModeStr = r
                player.repeatMode = when (r) {
                    "repeat_song" -> Player.REPEAT_MODE_ONE
                    "repeat_list", "advance_list" -> Player.REPEAT_MODE_ALL
                    else -> Player.REPEAT_MODE_OFF
                }
            }
            shuffle?.let { s ->
                shuffleModeStr = s
                player.shuffleModeEnabled = s != "off"
            }
        }
        return getTelemetry()
    }

    fun updateDspConfig(cfg: DspConfigData): JSONObject {
        dspController.updateConfig(cfg)
        db.setState("dsp_config", cfg.toJson().toString())
        runOnMainSync {
            val spd = cfg.tempo.coerceIn(0.5, 2.0).toFloat()
            player.playbackParameters = PlaybackParameters(spd)
        }
        return JSONObject()
            .put("config", cfg.toJson())
            .put("response", dspController.computeFrequencyResponse(cfg, getActiveSampleRate()))
    }

    fun getOutputConfig(): OutputConfigData = outputConfig

    fun setOutputConfig(cfg: OutputConfigData): OutputConfigData {
        outputConfig = cfg
        volume = cfg.volume.coerceIn(0.0, 1.0)
        db.setState("output_config", cfg.toJson().toString())
        runOnMainSync {
            player.volume = perceptualGain(volume)
        }
        return outputConfig
    }

    fun listAudioDevicesJson(): JSONArray {
        val arr = JSONArray()
        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        outs.forEachIndexed { i, d ->
            val typeName = when (d.type) {
                AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "Phone Speaker"
                AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> "Wired Headphones / 3.5mm"
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP -> "Bluetooth A2DP"
                AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "USB DAC / Audio"
                AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> "Bluetooth LE Audio"
                else -> "Android Audio Output (${d.type})"
            }
            val label = d.productName?.toString()?.takeIf { it.isNotBlank() } ?: typeName
            val rates = d.sampleRates
            val maxRate = rates.maxOrNull()?.takeIf { it > 0 } ?: 48000
            arr.put(
                JSONObject()
                    .put("id", "android_${d.id}")
                    .put("index", i)
                    .put("name", "$label — $typeName")
                    .put("host_api", if (d.type == AudioDeviceInfo.TYPE_USB_DEVICE || d.type == AudioDeviceInfo.TYPE_USB_HEADSET) "Android USB Hi-Res" else "Android AudioTrack")
                    .put("max_output_channels", d.channelCounts.maxOrNull() ?: 2)
                    .put("default_samplerate", maxRate)
                    .put("supports_exclusive", d.type == AudioDeviceInfo.TYPE_USB_DEVICE || d.type == AudioDeviceInfo.TYPE_USB_HEADSET)
                    .put("is_default", i == 0),
            )
        }
        return arr
    }

    private fun getActiveSampleRate(): Int {
        val t = synchronized(queueLock) { queueTracks.getOrNull(currentIndex) }
        return t?.sampleRate ?: 48000
    }

    private fun computeActiveLyricIndex(posMs: Long): Int {
        val doc = currentLyricsDoc ?: return -1
        if (!doc.synced || doc.lines.isEmpty()) return -1
        val effectivePos = posMs + doc.offsetMs
        var active = -1
        for (i in doc.lines.indices) {
            val ts = doc.lines[i].timestampMs ?: continue
            if (ts <= effectivePos) active = i else break
        }
        return active
    }

    fun getTelemetry(): PlaybackTelemetryData {
        var result: PlaybackTelemetryData? = null
        runOnMainSync { result = getTelemetrySync() }
        return result ?: PlaybackTelemetryData()
    }

    private fun getTelemetrySync(): PlaybackTelemetryData {
        val curTrack = synchronized(queueLock) { queueTracks.getOrNull(currentIndex) }
        val qIdx = synchronized(queueLock) { currentIndex }
        val qLen = synchronized(queueLock) { queueTracks.size }

        val pos = max(0L, player.currentPosition)
        val dur = max(0L, if (player.duration > 0) player.duration else (curTrack?.durationMs ?: 0L))
        val isPlaying = player.isPlaying
        val state = when {
            curTrack == null && player.mediaItemCount == 0 -> "stopped"
            player.playbackState == Player.STATE_BUFFERING -> "loading"
            isPlaying -> "playing"
            else -> "paused"
        }

        val bands = if (isPlaying) {
            spectrumTick++
            List(24) { i ->
                val f = 0.25 + 0.55 * abs(sin(spectrumTick * 0.18 + i * 0.42))
                (f * volume.coerceAtLeast(0.15)).coerceIn(0.0, 1.0)
            }
        } else {
            List(24) { 0.0 }
        }

        val sr = curTrack?.sampleRate ?: 0
        val bits = curTrack?.bitDepth ?: 0
        val codec = curTrack?.codec ?: ""
        val activeIdx = computeActiveLyricIndex(pos)

        val am = getSystemService(Context.AUDIO_SERVICE) as AudioManager
        val outs = am.getDevices(AudioManager.GET_DEVICES_OUTPUTS)
        val preferred = outs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_USB_DEVICE || it.type == AudioDeviceInfo.TYPE_USB_HEADSET
        } ?: outs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES || it.type == AudioDeviceInfo.TYPE_WIRED_HEADSET
        } ?: outs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP || it.type == AudioDeviceInfo.TYPE_BLE_HEADSET
        } ?: outs.firstOrNull {
            it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER
        }
        val activeOutName = preferred?.let { d ->
            val pName = d.productName?.toString()?.takeIf { it.isNotBlank() }
            when (d.type) {
                AudioDeviceInfo.TYPE_USB_DEVICE, AudioDeviceInfo.TYPE_USB_HEADSET -> "${pName ?: "USB DAC"} (USB Audio)"
                AudioDeviceInfo.TYPE_WIRED_HEADPHONES, AudioDeviceInfo.TYPE_WIRED_HEADSET -> "${pName ?: "Wired"} (3.5mm)"
                AudioDeviceInfo.TYPE_BLUETOOTH_A2DP, AudioDeviceInfo.TYPE_BLE_HEADSET -> "${pName ?: "Bluetooth"} (BT Audio)"
                else -> "Phone Speaker (Media3)"
            }
        }
        val backendLabel = activeOutName ?: "Android Media3 AudioTrack"

        return PlaybackTelemetryData(
            trackId = curTrack?.id,
            state = state,
            positionMs = pos,
            durationMs = dur,
            peakLDb = if (isPlaying) -12.0 else -96.0,
            peakRDb = if (isPlaying) -12.0 else -96.0,
            limiterActive = dspController.getConfig().limiterEnabled && isPlaying,
            sourceSampleRate = sr,
            sourceBitDepth = bits,
            sourceCodec = codec,
            activeSampleRate = max(48000, sr),
            activeBitDepth = max(24, bits),
            resamplerActive = sr > 0 && sr != max(48000, sr),
            outputBackendLabel = backendLabel,
            repeatMode = repeatModeStr,
            shuffleMode = shuffleModeStr,
            volume = volume,
            queueIndex = qIdx,
            queueLength = qLen,
            activeLyricIndex = activeIdx,
            spectrumBands = bands,
        )
    }
}
