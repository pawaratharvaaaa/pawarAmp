package com.pawar.aetheramp.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Log
import android.util.LruCache
import androidx.annotation.OptIn
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.media3.common.AudioAttributes
import androidx.media3.common.C
import androidx.media3.common.MediaItem
import androidx.media3.common.MediaMetadata
import androidx.media3.common.PlaybackParameters
import androidx.media3.common.Player
import androidx.media3.common.util.BitmapLoader
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.session.MediaSession
import androidx.media3.session.MediaSessionService
import androidx.media3.session.MediaStyleNotificationHelper
import com.google.common.util.concurrent.ListenableFuture
import com.pawar.aetheramp.MainActivity
import com.pawar.aetheramp.R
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
import java.util.concurrent.Callable
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

@OptIn(UnstableApi::class)
class AetherPlaybackService : MediaSessionService() {

    companion object {
        private const val TAG = "PawarAmpService"
        const val NOTIF_CHANNEL_ID = "pawaramp_playback_v2"
        const val NOTIF_ID = 1042
        const val ACTION_APP_IN_USE = "com.pawar.aetheramp.action.APP_IN_USE"
        const val ACTION_APP_STOPPED = "com.pawar.aetheramp.action.APP_STOPPED"
        const val ACTION_NOTIF_PREV = "com.pawar.aetheramp.action.NOTIF_PREV"
        const val ACTION_NOTIF_TOGGLE = "com.pawar.aetheramp.action.NOTIF_TOGGLE"
        const val ACTION_NOTIF_NEXT = "com.pawar.aetheramp.action.NOTIF_NEXT"

        @Volatile
        var instance: AetherPlaybackService? = null
            private set

        @Volatile
        var telemetryListener: ((PlaybackTelemetryData) -> Unit)? = null

        fun ensureStarted(context: Context, appInUse: Boolean = true) {
            val intent = Intent(context.applicationContext, AetherPlaybackService::class.java).apply {
                action = if (appInUse) ACTION_APP_IN_USE else null
            }
            if (instance == null || appInUse) {
                try {
                    context.applicationContext.startService(intent)
                } catch (_: Exception) {
                }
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
    private lateinit var pendingActivity: PendingIntent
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

    @Volatile
    private var appInUse: Boolean = true

    @Volatile
    private var osNotificationsEnabled: Boolean = true

    private val bitmapCache = LruCache<String, Bitmap>(12)
    private val themeColorCache = LruCache<String, Int>(24)
    private val loadingArtworkKeys = mutableSetOf<String>()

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
        osNotificationsEnabled = db.getState("os_notifications") != "off"
        createNotificationChannel()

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
                        triggerNotificationRefresh()
                    }

                    override fun onPlaybackStateChanged(playbackState: Int) {
                        telemetryListener?.invoke(getTelemetrySync())
                        if (playbackState == Player.STATE_READY) {
                            triggerNotificationRefresh()
                        }
                    }

                    override fun onPositionDiscontinuity(
                        oldPosition: Player.PositionInfo,
                        newPosition: Player.PositionInfo,
                        reason: Int,
                    ) {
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
                        transitioned?.let {
                            loadTrackMetaAsync(it, countPlay = this@apply.isPlaying)
                        }
                        telemetryListener?.invoke(getTelemetrySync())
                        triggerNotificationRefresh()
                    }

                    override fun onAudioSessionIdChanged(audioSessionId: Int) {
                        dspController.attachAudioSession(audioSessionId)
                    }
                })
            }

        dspController.attachAudioSession(player.audioSessionId)

        val launchIntent = Intent(this, MainActivity::class.java)
        pendingActivity = PendingIntent.getActivity(
            this,
            1001,
            launchIntent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )

        mediaSession = MediaSession.Builder(this, player)
            .setSessionActivity(pendingActivity)
            .setBitmapLoader(AetherBitmapLoader())
            .setPeriodicPositionUpdateEnabled(true)
            .setShowPlayButtonIfPlaybackIsSuppressed(true)
            .build()

        restoreLastQueueIfIdle()
        mainHandler.post(telemetryRunnable)
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_APP_IN_USE -> setAppInUse(true)
            ACTION_APP_STOPPED -> setAppInUse(false)
            ACTION_NOTIF_PREV -> mainHandler.post { transport("prev", force = true) }
            ACTION_NOTIF_TOGGLE -> mainHandler.post { transport("toggle") }
            ACTION_NOTIF_NEXT -> mainHandler.post { transport("next") }
        }
        return super.onStartCommand(intent, flags, startId)
    }

    override fun onGetSession(controllerInfo: MediaSession.ControllerInfo): MediaSession? = mediaSession

    override fun onUpdateNotification(session: MediaSession, startInForegroundRequired: Boolean) {
        postOrUpdateNotification(startInForegroundRequired)
    }

    fun isOsNotificationsEnabled(): Boolean = osNotificationsEnabled

    fun setOsNotificationsEnabled(enabled: Boolean) {
        osNotificationsEnabled = enabled
        db.setState("os_notifications", if (enabled) "on" else "off")
        mainHandler.post { triggerNotificationRefresh() }
    }

    private fun postOrUpdateNotification(forceForeground: Boolean) {
        val sess = mediaSession ?: return
        val hasTracks = synchronized(queueLock) { queueTracks.isNotEmpty() }
        val isPlaying = player.isPlaying
        val shouldShow = osNotificationsEnabled && (isPlaying || (appInUse && hasTracks))
        if (!shouldShow) {
            try {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
            } catch (_: Exception) {}
            try {
                NotificationManagerCompat.from(this).cancel(NOTIF_ID)
            } catch (_: Exception) {}
            return
        }

        val curTrack = synchronized(queueLock) { queueTracks.getOrNull(currentIndex) ?: queueTracks.firstOrNull() }
        val artKey = buildArtworkKey(curTrack)
        val cachedBmp = synchronized(bitmapCache) { bitmapCache.get(artKey) }?.takeIf { !it.isRecycled }
        val bmp = cachedBmp ?: buildThemeGradientBitmap(curTrack?.dominantColor, curTrack?.secondaryColor)

        if (cachedBmp == null && curTrack?.artworkHash != null) {
            val shouldFetch = synchronized(loadingArtworkKeys) { loadingArtworkKeys.add(artKey) }
            if (shouldFetch) {
                ioExecutor.execute {
                    try {
                        val loaded = loadOrSynthesizeBitmap(
                            curTrack.artworkHash,
                            curTrack.dominantColor,
                            curTrack.secondaryColor,
                        )
                        val col = computeSongNotificationColor(loaded, curTrack)
                        synchronized(themeColorCache) { themeColorCache.put(artKey, col) }
                        mainHandler.post {
                            val stillSame = synchronized(queueLock) {
                                buildArtworkKey(queueTracks.getOrNull(currentIndex) ?: queueTracks.firstOrNull()) == artKey
                            }
                            if (stillSame) {
                                postOrUpdateNotification(player.isPlaying)
                            }
                        }
                    } finally {
                        synchronized(loadingArtworkKeys) { loadingArtworkKeys.remove(artKey) }
                    }
                }
            }
        }

        val themeColor = synchronized(themeColorCache) { themeColorCache.get(artKey) }
            ?: computeSongNotificationColor(bmp, curTrack).also { col ->
                if (cachedBmp != null) {
                    synchronized(themeColorCache) { themeColorCache.put(artKey, col) }
                }
            }

        val notif = buildDirectNotification(sess, curTrack, bmp, themeColor)
        if (isPlaying || forceForeground) {
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ServiceCompat.startForeground(
                        this,
                        NOTIF_ID,
                        notif,
                        ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK,
                    )
                } else {
                    startForeground(NOTIF_ID, notif)
                }
            } catch (e: Exception) {
                Log.w(TAG, "startForeground fallback to notify: ${e.message}")
            }
        } else {
            try {
                ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_DETACH)
            } catch (_: Exception) {}
        }

        if (canPostNotifications()) {
            try {
                NotificationManagerCompat.from(this).notify(NOTIF_ID, notif)
            } catch (e: SecurityException) {
                Log.w(TAG, "notify permission missing: ${e.message}")
            } catch (e: Exception) {
                Log.w(TAG, "notify failed: ${e.message}")
            }
        }
    }

    private fun buildServicePendingIntent(action: String, reqCode: Int): PendingIntent {
        val intent = Intent(this, AetherPlaybackService::class.java).setAction(action)
        return PendingIntent.getService(
            this,
            reqCode,
            intent,
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
        )
    }

    private fun buildDirectNotification(
        session: MediaSession,
        curTrack: TrackData?,
        artworkBmp: Bitmap,
        themeColor: Int,
    ): Notification {
        val meta = session.player.mediaMetadata
        val isPlaying = session.player.isPlaying
        val title = curTrack?.title ?: meta.title ?: "PawarAmp"
        val artist = curTrack?.artist ?: meta.artist ?: "Local Music Player"
        val subText = if (curTrack != null) {
            val khz = if (curTrack.sampleRate > 0) String.format("%.1f kHz", curTrack.sampleRate / 1000.0) else ""
            listOfNotNull(curTrack.codec.ifBlank { null }, khz.ifBlank { null }, curTrack.album.ifBlank { null })
                .take(2)
                .joinToString(" • ")
        } else {
            meta.albumTitle?.toString()
        }

        val prevAction = NotificationCompat.Action.Builder(
            IconCompat.createWithResource(this, R.drawable.ic_notif_prev),
            "Previous",
            buildServicePendingIntent(ACTION_NOTIF_PREV, 2001),
        ).build()
        val playPauseAction = NotificationCompat.Action.Builder(
            IconCompat.createWithResource(
                this,
                if (isPlaying) R.drawable.ic_notif_pause else R.drawable.ic_notif_play,
            ),
            if (isPlaying) "Pause" else "Play",
            buildServicePendingIntent(ACTION_NOTIF_TOGGLE, 2002),
        ).build()
        val nextAction = NotificationCompat.Action.Builder(
            IconCompat.createWithResource(this, R.drawable.ic_notif_next),
            "Next",
            buildServicePendingIntent(ACTION_NOTIF_NEXT, 2003),
        ).build()

        return NotificationCompat.Builder(this, NOTIF_CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_aetheramp)
            .setContentTitle(title)
            .setContentText(artist)
            .setSubText(subText)
            .setLargeIcon(artworkBmp)
            .setColor(themeColor)
            .setColorized(true)
            .setOnlyAlertOnce(true)
            .setShowWhen(false)
            .setSilent(true)
            .setOngoing(isPlaying)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setCategory(NotificationCompat.CATEGORY_TRANSPORT)
            .setContentIntent(pendingActivity)
            .addAction(prevAction)
            .addAction(playPauseAction)
            .addAction(nextAction)
            .setStyle(
                MediaStyleNotificationHelper.MediaStyle(session)
                    .setShowActionsInCompactView(0, 1, 2),
            )
            .build()
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        appInUse = false
        if (!player.playWhenReady || player.mediaItemCount == 0) {
            try {
                stopForeground(STOP_FOREGROUND_REMOVE)
                NotificationManagerCompat.from(this).cancel(NOTIF_ID)
            } catch (_: Exception) {}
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

    fun setAppInUse(inUse: Boolean) {
        appInUse = inUse
        if (inUse) {
            restoreLastQueueIfIdle()
        }
        mainHandler.post { triggerNotificationRefresh() }
    }

    fun syncLibraryReady() {
        restoreLastQueueIfIdle()
    }

    fun triggerNotificationRefresh() {
        val sess = mediaSession ?: return
        if (Looper.myLooper() == Looper.getMainLooper()) {
            onUpdateNotification(sess, player.isPlaying)
        } else {
            mainHandler.post {
                mediaSession?.let { s -> onUpdateNotification(s, player.isPlaying) }
            }
        }
    }

    private fun canPostNotifications(): Boolean {
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
        } else {
            true
        }
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
            try {
                nm.deleteNotificationChannel("aetheramp_playback_channel")
            } catch (_: Exception) {}
            val ch = NotificationChannel(
                NOTIF_CHANNEL_ID,
                "PawarAmp Now Playing",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply {
                description = "Interactive song controls, timeline scrubber, and dynamic song theme"
                setShowBadge(false)
                lockscreenVisibility = Notification.VISIBILITY_PUBLIC
                setSound(null, null)
                enableVibration(false)
            }
            nm.createNotificationChannel(ch)
        }
    }

    private fun parseHexColor(hex: String?, fallback: Int): Int {
        if (hex.isNullOrBlank()) return fallback
        return try {
            Color.parseColor(hex)
        } catch (_: Exception) {
            fallback
        }
    }

    private fun buildArtworkKey(t: TrackData?): String {
        if (t == null) return "default_theme"
        return t.artworkHash?.takeIf { it.isNotBlank() }
            ?: "synth_${t.dominantColor}_${t.secondaryColor}"
    }

    private fun computeSongNotificationColor(bmp: Bitmap?, t: TrackData?): Int {
        val baseColor = run {
            var chosen = parseHexColor(t?.dominantColor, Color.rgb(36, 44, 62))
            if (bmp != null && !bmp.isRecycled) {
                var rSum = 0L
                var gSum = 0L
                var bSum = 0L
                var count = 0
                val stepX = max(1, bmp.width / 8)
                val stepY = max(1, bmp.height / 8)
                var y = stepY / 2
                while (y < bmp.height) {
                    var x = stepX / 2
                    while (x < bmp.width) {
                        val px = bmp.getPixel(x, y)
                        val r = Color.red(px)
                        val g = Color.green(px)
                        val b = Color.blue(px)
                        if (r + g + b in 45..700) {
                            rSum += r
                            gSum += g
                            bSum += b
                            count++
                        }
                        x += stepX
                    }
                    y += stepY
                }
                if (count > 0) {
                    chosen = Color.rgb((rSum / count).toInt(), (gSum / count).toInt(), (bSum / count).toInt())
                }
            }
            chosen
        }
        val hsv = FloatArray(3)
        Color.colorToHSV(baseColor, hsv)
        if (hsv[1] > 0.08f) {
            hsv[1] = max(0.32f, min(0.72f, hsv[1] * 0.95f))
        }
        hsv[2] = max(0.22f, min(0.36f, hsv[2].coerceIn(0.18f, 0.40f)))
        return Color.HSVToColor(hsv)
    }

    private fun buildThemeGradientBitmap(domHex: String?, secHex: String?): Bitmap {
        val size = 256
        val bmp = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bmp)
        val c1 = parseHexColor(domHex, 0xFFFF9E2C.toInt())
        val c2 = parseHexColor(secHex, 0xFF38BDF8.toInt())
        val dark1 = Color.rgb(
            (Color.red(c1) * 0.42f + 12).toInt().coerceIn(0, 255),
            (Color.green(c1) * 0.42f + 14).toInt().coerceIn(0, 255),
            (Color.blue(c1) * 0.42f + 20).toInt().coerceIn(0, 255),
        )
        val dark2 = Color.rgb(
            (Color.red(c2) * 0.35f + 10).toInt().coerceIn(0, 255),
            (Color.green(c2) * 0.35f + 12).toInt().coerceIn(0, 255),
            (Color.blue(c2) * 0.35f + 18).toInt().coerceIn(0, 255),
        )
        val gradPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            shader = LinearGradient(0f, 0f, size.toFloat(), size.toFloat(), dark1, dark2, Shader.TileMode.CLAMP)
        }
        canvas.drawRect(0f, 0f, size.toFloat(), size.toFloat(), gradPaint)

        val ringPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = 6f
            color = Color.argb(145, Color.red(c1), Color.green(c1), Color.blue(c1))
        }
        canvas.drawCircle(size / 2f, size / 2f, size * 0.28f, ringPaint)
        val corePaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.FILL
            color = Color.argb(200, Color.red(c1), Color.green(c1), Color.blue(c1))
        }
        canvas.drawCircle(size / 2f, size / 2f, size * 0.08f, corePaint)
        return bmp
    }

    private fun decodeArtworkFileScaled(file: File): Bitmap? {
        return try {
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.absolutePath, opts)
            var sample = 1
            while (opts.outWidth / sample > 384 || opts.outHeight / sample > 384) {
                sample *= 2
            }
            BitmapFactory.decodeFile(
                file.absolutePath,
                BitmapFactory.Options().apply { inSampleSize = sample },
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun loadOrSynthesizeBitmap(hash: String?, domHex: String?, secHex: String?): Bitmap {
        val key = hash?.takeIf { it.isNotBlank() } ?: "synth_${domHex ?: ""}_${secHex ?: ""}"
        synchronized(bitmapCache) {
            bitmapCache.get(key)?.let { if (!it.isRecycled) return it }
        }
        val decoded = hash?.let { extractor.getArtworkFile(it) }?.let { decodeArtworkFileScaled(it) }
        val bmp = decoded ?: buildThemeGradientBitmap(domHex, secHex)
        synchronized(bitmapCache) {
            bitmapCache.put(key, bmp)
        }
        return bmp
    }

    private inner class AsyncBitmapFuture(
        executor: Executor,
        loader: () -> Bitmap,
    ) : FutureTask<Bitmap>(Callable { loader() }), ListenableFuture<Bitmap> {
        private val listeners = mutableListOf<Pair<Runnable, Executor>>()
        @Volatile
        private var finished = false

        init {
            executor.execute { run() }
        }

        override fun done() {
            val pending: List<Pair<Runnable, Executor>>
            synchronized(listeners) {
                finished = true
                pending = listeners.toList()
                listeners.clear()
            }
            pending.forEach { (r, ex) ->
                try { ex.execute(r) } catch (_: Exception) {}
            }
        }

        override fun addListener(listener: Runnable, executor: Executor) {
            var runNow = false
            synchronized(listeners) {
                if (finished) runNow = true else listeners += (listener to executor)
            }
            if (runNow) {
                try { executor.execute(listener) } catch (_: Exception) {}
            }
        }
    }

    private inner class AetherBitmapLoader : BitmapLoader {
        override fun supportsMimeType(mimeType: String): Boolean = mimeType.startsWith("image/")

        override fun decodeBitmap(data: ByteArray): ListenableFuture<Bitmap> {
            return AsyncBitmapFuture(ioExecutor) {
                BitmapFactory.decodeByteArray(data, 0, data.size)
                    ?: buildThemeGradientBitmap(null, null)
            }
        }

        override fun loadBitmap(uri: Uri): ListenableFuture<Bitmap> {
            return AsyncBitmapFuture(ioExecutor) {
                when (uri.scheme) {
                    "aether" -> loadOrSynthesizeBitmap(
                        null,
                        uri.getQueryParameter("dom"),
                        uri.getQueryParameter("sec"),
                    )
                    "file" -> {
                        val f = uri.path?.let { File(it) }
                        val bmp = if (f != null && f.isFile) decodeArtworkFileScaled(f) else null
                        bmp ?: buildThemeGradientBitmap(null, null)
                    }
                    else -> buildThemeGradientBitmap(null, null)
                }
            }
        }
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
        val artUri = t.artworkHash?.let { extractor.getArtworkFile(it) }?.let { Uri.fromFile(it) }
            ?: Uri.Builder()
                .scheme("aether")
                .authority("theme")
                .appendQueryParameter("dom", t.dominantColor)
                .appendQueryParameter("sec", t.secondaryColor)
                .build()

        val metaBuilder = MediaMetadata.Builder()
            .setTitle(t.title)
            .setArtist(t.artist)
            .setAlbumTitle(t.album)
            .setIsPlayable(true)
            .setMediaType(MediaMetadata.MEDIA_TYPE_MUSIC)
            .setArtworkUri(artUri)
        if (t.durationMs > 0L) {
            metaBuilder.setDurationMs(t.durationMs)
        }

        return MediaItem.Builder()
            .setMediaId(t.id.toString())
            .setUri(uri)
            .setMediaMetadata(metaBuilder.build())
            .build()
    }

    private fun restoreLastQueueIfIdle() {
        val alreadyLoaded = synchronized(queueLock) { queueTracks.isNotEmpty() }
        if (alreadyLoaded) return
        ioExecutor.execute {
            val tracks = db.listTracks(sortBy = "title")
            if (tracks.isEmpty()) return@execute
            val lastId = db.getState("last_track_id")?.toLongOrNull()
            val idx = if (lastId != null) {
                tracks.indexOfFirst { it.id == lastId }.takeIf { it >= 0 } ?: 0
            } else {
                0
            }
            val items = tracks.map { toMediaItem(it) }
            mainHandler.post {
                val canSet = synchronized(queueLock) {
                    if (queueTracks.isNotEmpty()) {
                        false
                    } else {
                        queueTracks.clear()
                        queueTracks.addAll(tracks)
                        currentIndex = idx
                        currentLyricsDoc = null
                        true
                    }
                }
                if (canSet) {
                    player.playWhenReady = false
                    player.setMediaItems(items, idx, 0L)
                    player.prepare()
                    loadTrackMetaAsync(tracks[idx], countPlay = false)
                    telemetryListener?.invoke(getTelemetrySync())
                    triggerNotificationRefresh()
                }
            }
        }
    }

    fun removeTrackById(trackId: Long) {
        var newCur: TrackData? = null
        runOnMainSync {
            val removedIndices = mutableListOf<Int>()
            var hitCurrent = false
            val wasPlaying = player.isPlaying
            synchronized(queueLock) {
                for (i in queueTracks.indices.reversed()) {
                    if (queueTracks[i].id == trackId) {
                        removedIndices += i
                    }
                }
                if (removedIndices.isEmpty()) return@synchronized
                for (idx in removedIndices) {
                    queueTracks.removeAt(idx)
                    if (idx < player.mediaItemCount) {
                        player.removeMediaItem(idx)
                    }
                    when {
                        queueTracks.isEmpty() -> {
                            currentIndex = -1
                            currentLyricsDoc = null
                        }
                        idx < currentIndex -> currentIndex--
                        idx == currentIndex -> {
                            hitCurrent = true
                            currentIndex = currentIndex.coerceIn(0, queueTracks.lastIndex)
                            currentLyricsDoc = null
                        }
                    }
                }
                newCur = queueTracks.getOrNull(currentIndex)
            }
            if (removedIndices.isNotEmpty()) {
                if (queueTracks.isEmpty()) {
                    player.stop()
                    player.clearMediaItems()
                } else if (hitCurrent) {
                    player.seekTo(currentIndex, 0L)
                    if (wasPlaying) player.play()
                }
                telemetryListener?.invoke(getTelemetrySync())
                triggerNotificationRefresh()
            }
        }
        newCur?.let { loadTrackMetaAsync(it, countPlay = false) }
    }

    private fun loadTrackMetaAsync(t: TrackData, countPlay: Boolean = true) {
        ioExecutor.execute {
            try { db.setState("last_track_id", t.id.toString()) } catch (_: Exception) {}
            val bmp = loadOrSynthesizeBitmap(t.artworkHash, t.dominantColor, t.secondaryColor)
            val col = computeSongNotificationColor(bmp, t)
            synchronized(themeColorCache) { themeColorCache.put(buildArtworkKey(t), col) }

            val doc = lyricsResolver.resolveOffline(t.id, t.filePath, t.artist, t.title, t.lyricsOffsetMs)
            if (countPlay) {
                try { db.incrementPlayCount(t.id) } catch (_: Exception) {}
            }
            synchronized(queueLock) {
                if (queueTracks.getOrNull(currentIndex)?.id == t.id) {
                    currentLyricsDoc = doc
                }
            }
            mainHandler.post { triggerNotificationRefresh() }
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
            triggerNotificationRefresh()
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
