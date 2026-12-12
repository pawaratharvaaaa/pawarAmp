package com.pawar.aetheramp.bridge

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.pawar.aetheramp.data.LibraryDatabase
import com.pawar.aetheramp.media.AndroidLibraryScanner
import com.pawar.aetheramp.media.AudioMetadataExtractor
import com.pawar.aetheramp.media.LyricsResolver
import com.pawar.aetheramp.model.DspConfigData
import com.pawar.aetheramp.model.EqBandData
import com.pawar.aetheramp.model.EqPresetData
import com.pawar.aetheramp.model.IsoBands
import com.pawar.aetheramp.model.OutputConfigData
import com.pawar.aetheramp.service.AetherPlaybackService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap

class AetherWebBridge(
    private val context: Context,
    private val webView: WebView,
    private val onPickFolderRequested: ((Uri?) -> Unit) -> Unit,
    private val onRequestPermissionsRequested: () -> Unit,
) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val mainHandler = Handler(Looper.getMainLooper())

    private val db = LibraryDatabase.getInstance(context)
    private val extractor = AudioMetadataExtractor(context)
    private val scanner = AndroidLibraryScanner(context, db, extractor)
    private val lyricsResolver = LyricsResolver(context, extractor)
    private val importedDir = File(context.filesDir, "imported_tracks").apply { mkdirs() }
    private val importStreams = ConcurrentHashMap<String, FileOutputStream>()

    private fun waitForService(): AetherPlaybackService {
        AetherPlaybackService.ensureStarted(context)
        var tries = 0
        while (AetherPlaybackService.instance == null && tries < 60) {
            Thread.sleep(25)
            tries++
        }
        return AetherPlaybackService.instance ?: throw IllegalStateException("Audio service unavailable")
    }

    @JavascriptInterface
    fun callAsync(requestId: String, method: String, fullUrl: String, bodyJson: String) {
        scope.launch {
            try {
                val res = dispatch(method.uppercase(), fullUrl, bodyJson)
                resolveJs(requestId, true, res)
            } catch (e: Exception) {
                resolveJs(requestId, false, e.message ?: "Android bridge failure")
            }
        }
    }

    private fun resolveJs(requestId: String, ok: Boolean, payload: String) {
        val quotedId = JSONObject.quote(requestId)
        val quotedPayload = JSONObject.quote(payload)
        mainHandler.post {
            webView.evaluateJavascript("window.__aetherResolve && window.__aetherResolve($quotedId, $ok, $quotedPayload);", null)
        }
    }

    fun pushTelemetry(jsonStr: String) {
        mainHandler.post {
            webView.evaluateJavascript("window.__aetherOnTelemetry && window.__aetherOnTelemetry($jsonStr);", null)
        }
    }

    fun notifyLibraryChanged() {
        mainHandler.post {
            webView.evaluateJavascript("window.__aetherOnLibraryChanged && window.__aetherOnLibraryChanged();", null)
        }
    }

    private fun dispatch(method: String, fullUrl: String, bodyJson: String): String {
        val qIdx = fullUrl.indexOf('?')
        val path = if (qIdx >= 0) fullUrl.substring(0, qIdx) else fullUrl
        val query = if (qIdx >= 0) parseQuery(fullUrl.substring(qIdx + 1)) else emptyMap()
        val body = if (bodyJson.isNotBlank()) try { JSONObject(bodyJson) } catch (_: Exception) { JSONObject() } else JSONObject()

        return when {
            path == "/api/health" -> JSONObject().put("status", "ok").put("offline", true).put("platform", "android").toString()

            path == "/api/android/request-permissions" && method == "POST" -> {
                mainHandler.post { onRequestPermissionsRequested() }
                JSONObject().put("status", "requested").toString()
            }

            path == "/api/notifications/config" && method == "GET" -> {
                val svc = waitForService()
                JSONObject()
                    .put("enabled", svc.isOsNotificationsEnabled())
                    .put("native_toast", false)
                    .toString()
            }

            path == "/api/notifications/config" && method == "POST" -> {
                val enabled = body.optBoolean("enabled", true)
                val svc = waitForService()
                svc.setOsNotificationsEnabled(enabled)
                JSONObject()
                    .put("enabled", svc.isOsNotificationsEnabled())
                    .put("native_toast", false)
                    .toString()
            }

            path == "/api/notifications/test" && method == "POST" -> {
                mainHandler.post { onRequestPermissionsRequested() }
                val svc = waitForService()
                svc.setOsNotificationsEnabled(true)
                svc.triggerNotificationRefresh()
                JSONObject().put("status", "shown").toString()
            }

            path == "/api/library/pick-folder" && method == "POST" -> {
                val latch = java.util.concurrent.CountDownLatch(1)
                var picked: Uri? = null
                mainHandler.post {
                    onPickFolderRequested { uri ->
                        picked = uri
                        latch.countDown()
                    }
                }
                latch.await()
                val treeUri = picked
                if (treeUri == null) {
                    JSONObject().put("cancelled", true).put("folder_path", JSONObject.NULL).toString()
                } else {
                    val scanRes = scanner.scanDocumentTree(treeUri)
                    notifyLibraryChanged()
                    JSONObject()
                        .put("cancelled", false)
                        .put("folder_path", treeUri.toString())
                        .put("scan_result", scanRes)
                        .toString()
                }
            }

            path == "/api/library/scan" && method == "POST" -> {
                val fp = body.optString("folder_path")
                val res = if (fp.startsWith("content://")) {
                    scanner.scanDocumentTree(Uri.parse(fp))
                } else {
                    scanner.scanLocalDirectory(File(fp), isRoot = true)
                }
                notifyLibraryChanged()
                res.toString()
            }

            path == "/api/library/rescan-all" && method == "POST" -> {
                val res = scanner.rescanAllRoots()
                notifyLibraryChanged()
                res.toString()
            }

            path == "/api/library/restore-removed" && method == "POST" -> {
                val cleared = db.clearExcludedTracks()
                val res = scanner.rescanAllRoots()
                notifyLibraryChanged()
                JSONObject().put("restored", cleared).put("scan_result", res).toString()
            }

            path == "/api/library/roots" && method == "GET" -> db.listRootFolders().toString()

            path.startsWith("/api/library/roots/") && method == "DELETE" -> {
                val id = path.removePrefix("/api/library/roots/").toLongOrNull() ?: 0L
                db.removeRootFolder(id)
                JSONObject().put("status", "removed").toString()
            }

            path == "/api/library/import-begin" && method == "POST" -> {
                val safeName = File(body.optString("filename", "track.bin")).name
                val dest = File(importedDir, safeName)
                db.unexcludePath(dest.absolutePath, safeName)
                importStreams.remove(safeName)?.close()
                importStreams[safeName] = FileOutputStream(dest, false)
                JSONObject().put("status", "ready").toString()
            }

            path == "/api/library/import-chunk" && method == "POST" -> {
                val safeName = File(body.optString("filename", "track.bin")).name
                val bytes = Base64.decode(body.optString("base64", ""), Base64.DEFAULT)
                importStreams[safeName]?.write(bytes)
                JSONObject().put("bytes", bytes.size).toString()
            }

            path == "/api/library/import-commit" && method == "POST" -> {
                importStreams.values.forEach { try { it.flush(); it.close() } catch (_: Exception) {} }
                importStreams.clear()
                val res = scanner.scanLocalDirectory(importedDir, isRoot = false)
                notifyLibraryChanged()
                JSONObject().put("scan_result", res).toString()
            }

            path == "/api/library/folders" -> db.listFoldersSummary().toString()
            path == "/api/library/albums" -> db.listAlbums().toString()
            path == "/api/library/artists" -> db.listArtists().toString()
            path == "/api/library/genres" -> db.listGenres().toString()

            path == "/api/library/tracks" -> {
                val tracks = db.listTracks(
                    folderId = query["folder_id"]?.toLongOrNull(),
                    album = query["album"],
                    artist = query["artist"],
                    genre = query["genre"],
                    sortBy = query["sort_by"] ?: "title",
                    query = query["q"],
                )
                JSONArray().apply { tracks.forEach { put(it.toJson()) } }.toString()
            }

            path.startsWith("/api/tracks/") && path.endsWith("/waveform") -> {
                val tid = path.removePrefix("/api/tracks/").removeSuffix("/waveform").toLongOrNull()
                    ?: throw IllegalArgumentException("Invalid track id")
                var peaks = db.getWaveform(tid)
                if (peaks == null) {
                    val t = db.getTrack(tid) ?: throw IllegalArgumentException("Track not found")
                    peaks = extractor.extractWaveformPeaks(t.filePath)
                    db.saveWaveform(tid, peaks)
                }
                JSONObject().put("track_id", tid).put("peaks", JSONArray(peaks)).toString()
            }

            path.startsWith("/api/tracks/") && path.endsWith("/rating") && method == "POST" -> {
                val tid = path.removePrefix("/api/tracks/").removeSuffix("/rating").toLongOrNull() ?: 0L
                val rating = body.optInt("rating", 0)
                db.updateRating(tid, rating)
                JSONObject().put("track_id", tid).put("rating", rating).toString()
            }

            path.startsWith("/api/tracks/") && method == "DELETE" -> {
                val tid = path.removePrefix("/api/tracks/").toLongOrNull() ?: 0L
                val removed = db.removeTrackFromLibrary(tid)
                if (removed != null) {
                    AetherPlaybackService.instance?.removeTrackById(tid)
                    notifyLibraryChanged()
                }
                JSONObject()
                    .put("status", if (removed != null) "removed" else "not_found")
                    .put("track_id", tid)
                    .toString()
            }

            path.startsWith("/api/tracks/") -> {
                val tid = path.removePrefix("/api/tracks/").toLongOrNull() ?: 0L
                val t = db.getTrack(tid) ?: throw IllegalArgumentException("Track not found")
                t.toJson().toString()
            }

            path == "/api/playlists" && method == "GET" -> db.listPlaylists().toString()
            path == "/api/playlists" && method == "POST" -> db.createPlaylist(body.optString("name")).toString()
            path.startsWith("/api/playlists/") && path.endsWith("/tracks") && method == "GET" -> {
                val pid = path.removePrefix("/api/playlists/").removeSuffix("/tracks").toLongOrNull() ?: 0L
                JSONArray().apply { db.getPlaylistTracks(pid).forEach { put(it.toJson()) } }.toString()
            }
            path.startsWith("/api/playlists/") && path.endsWith("/tracks") && method == "POST" -> {
                val pid = path.removePrefix("/api/playlists/").removeSuffix("/tracks").toLongOrNull() ?: 0L
                db.addToPlaylist(pid, body.optLong("track_id"))
                JSONObject().put("status", "added").toString()
            }

            path == "/api/player/telemetry" -> waitForService().getTelemetry().toJson().toString()

            path == "/api/player/play-queue" && method == "POST" -> {
                val arr = body.optJSONArray("track_ids") ?: JSONArray()
                val ids = List(arr.length()) { arr.getLong(it) }
                val startIdx = body.optInt("start_index", 0)
                waitForService().playQueue(ids, startIdx).toJson().toString()
            }

            path == "/api/player/queue" && method == "GET" -> waitForService().getQueueSnapshot().toString()

            path == "/api/player/queue/play-next" && method == "POST" -> {
                val svc = waitForService()
                svc.enqueueTrack(body.optLong("track_id"), playNext = true)
                svc.getQueueSnapshot().toString()
            }

            path == "/api/player/queue/add" && method == "POST" -> {
                val svc = waitForService()
                svc.enqueueTrack(body.optLong("track_id"), playNext = false)
                svc.getQueueSnapshot().toString()
            }

            path == "/api/player/queue/reorder" && method == "POST" -> {
                val svc = waitForService()
                svc.reorderQueue(body.optInt("from_index"), body.optInt("to_index"))
                svc.getQueueSnapshot().toString()
            }

            path == "/api/player/queue/jump" && method == "POST" -> {
                val svc = waitForService()
                svc.jumpQueueIndex(body.optInt("index"))
                svc.getQueueSnapshot().toString()
            }

            path == "/api/player/queue/clear" && method == "POST" -> {
                val svc = waitForService()
                svc.clearUpcomingQueue()
                svc.getQueueSnapshot().toString()
            }

            path.startsWith("/api/player/queue/") && method == "DELETE" -> {
                val idx = path.removePrefix("/api/player/queue/").toIntOrNull() ?: -1
                val svc = waitForService()
                svc.removeQueueIndex(idx)
                svc.getQueueSnapshot().toString()
            }

            path == "/api/player/seek" && method == "POST" -> {
                waitForService().seekMs(body.optLong("position_ms", 0L)).toJson().toString()
            }

            path == "/api/player/volume" && method == "POST" -> {
                waitForService().setVolume(body.optDouble("volume", 0.85)).toJson().toString()
            }

            path == "/api/player/modes" && method == "POST" -> {
                val rep = if (body.isNull("repeat_mode")) null else body.optString("repeat_mode").ifBlank { null }
                val shuf = if (body.isNull("shuffle_mode")) null else body.optString("shuffle_mode").ifBlank { null }
                waitForService().setModes(rep, shuf).toJson().toString()
            }

            path.startsWith("/api/player/") && method == "POST" -> {
                val action = path.removePrefix("/api/player/")
                val force = query["force"] == "true"
                waitForService().transport(action, force).toJson().toString()
            }

            path == "/api/dsp/config" && method == "GET" -> {
                val svc = waitForService()
                val cfg = svc.dspController.getConfig()
                JSONObject()
                    .put("config", cfg.toJson())
                    .put("response", svc.dspController.computeFrequencyResponse(cfg))
                    .toString()
            }

            path == "/api/dsp/config" && method == "PUT" -> {
                waitForService().updateDspConfig(DspConfigData.fromJson(body)).toString()
            }

            path.startsWith("/api/dsp/band-count/") && method == "POST" -> {
                val count = path.removePrefix("/api/dsp/band-count/").toIntOrNull() ?: 10
                val svc = waitForService()
                val freqs = when {
                    count <= 10 -> IsoBands.ISO_10
                    count <= 15 -> IsoBands.ISO_15
                    else -> IsoBands.ISO_32
                }
                val cfg = svc.dspController.getConfig().copy(
                    mode = "graphic",
                    graphicBandCount = freqs.size,
                    bands = IsoBands.makeGraphicBands(List(freqs.size) { 0.0 }, freqs),
                )
                svc.updateDspConfig(cfg).toString()
            }

            path == "/api/dsp/presets" && method == "GET" -> {
                JSONArray().apply { db.listEqPresets().forEach { put(it.toJson()) } }.toString()
            }

            path == "/api/dsp/presets" && method == "POST" -> {
                val arr = body.optJSONArray("bands") ?: JSONArray()
                val bands = List(arr.length()) { EqBandData.fromJson(arr.getJSONObject(it)) }
                val saved = db.saveEqPreset(
                    EqPresetData(
                        name = body.optString("name", "Custom"),
                        isBuiltin = body.optBoolean("is_builtin", false),
                        mode = body.optString("mode", "graphic"),
                        preampDb = body.optDouble("preamp_db", 0.0),
                        bassKnob = body.optDouble("bass_knob", 0.0),
                        trebleKnob = body.optDouble("treble_knob", 0.0),
                        stereoExpand = body.optDouble("stereo_expand", 0.0),
                        limiterEnabled = body.optBoolean("limiter_enabled", true),
                        bands = bands,
                    ),
                )
                saved.toJson().toString()
            }

            path.startsWith("/api/dsp/presets/") && method == "DELETE" -> {
                val name = URLDecoder.decode(path.removePrefix("/api/dsp/presets/"), "UTF-8")
                db.deleteEqPreset(name)
                JSONObject().put("status", "deleted").toString()
            }

            path == "/api/dsp/bind-device" && method == "POST" -> JSONObject().put("status", "bound").toString()

            path == "/api/audio/devices" -> {
                val svc = waitForService()
                JSONObject()
                    .put("devices", svc.listAudioDevicesJson())
                    .put("output_config", svc.getOutputConfig().toJson())
                    .toString()
            }

            path == "/api/audio/output" && method == "PUT" -> {
                waitForService().setOutputConfig(OutputConfigData.fromJson(body)).toJson().toString()
            }

            path.startsWith("/api/lyrics/") && path.endsWith("/offset") && method == "POST" -> {
                val tid = path.removePrefix("/api/lyrics/").removeSuffix("/offset").toLongOrNull() ?: 0L
                val t = db.getTrack(tid) ?: throw IllegalArgumentException("Track not found")
                val off = body.optInt("offset_ms", 0).coerceIn(-10000, 10000)
                db.setLyricsOffset(tid, off)
                var wrote = false
                if (body.optBoolean("write_to_file", false)) {
                    val doc = lyricsResolver.resolveOffline(tid, t.filePath, t.artist, t.title, off)
                    if (doc.sourcePath != null && (doc.sourceType == "sidecar_lrc" || doc.sourceType == "sidecar_elrc")) {
                        wrote = lyricsResolver.saveOffsetToFile(doc.sourcePath, off)
                    }
                }
                AetherPlaybackService.instance?.reloadCurrentLyrics()
                JSONObject().put("track_id", tid).put("offset_ms", off).put("wrote_to_file", wrote).toString()
            }

            path.startsWith("/api/lyrics/") && path.endsWith("/save-local") && method == "POST" -> {
                val tid = path.removePrefix("/api/lyrics/").removeSuffix("/save-local").toLongOrNull() ?: 0L
                val t = db.getTrack(tid) ?: throw IllegalArgumentException("Track not found")
                val content = body.optString("content", "")
                val asLrc = body.optBoolean("as_lrc", true)
                val saved = lyricsResolver.saveSidecar(tid, t.filePath, content, asLrc)
                val doc = lyricsResolver.resolveOffline(tid, t.filePath, t.artist, t.title, t.lyricsOffsetMs)
                AetherPlaybackService.instance?.reloadCurrentLyrics()
                JSONObject().put("saved_path", saved.absolutePath).put("lyrics", doc.toJson()).toString()
            }

            path.startsWith("/api/lyrics/") -> {
                val tid = path.removePrefix("/api/lyrics/").toLongOrNull() ?: 0L
                val t = db.getTrack(tid) ?: throw IllegalArgumentException("Track not found")
                lyricsResolver.resolveOffline(tid, t.filePath, t.artist, t.title, t.lyricsOffsetMs).toJson().toString()
            }

            else -> JSONObject().toString()
        }
    }

    private fun parseQuery(q: String): Map<String, String> {
        val map = mutableMapOf<String, String>()
        for (pair in q.split('&')) {
            if (pair.isBlank()) continue
            val idx = pair.indexOf('=')
            val k = URLDecoder.decode(if (idx >= 0) pair.substring(0, idx) else pair, "UTF-8")
            val v = if (idx >= 0) URLDecoder.decode(pair.substring(idx + 1), "UTF-8") else ""
            map[k] = v
        }
        return map
    }
}
