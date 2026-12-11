package com.pawar.aetheramp.media

import android.content.Context
import com.pawar.aetheramp.model.LyricLineData
import com.pawar.aetheramp.model.LyricWordData
import com.pawar.aetheramp.model.LyricsDocData
import java.io.File
import java.nio.charset.Charset
import java.util.Locale

class LyricsResolver(
    private val context: Context,
    private val extractor: AudioMetadataExtractor,
) {
    private val lineTsRe = Regex("""\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?]""")
    private val wordTsRe = Regex("""<(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?>""")
    private val offsetRe = Regex("""^\[offset:\s*([+-]?\d+)\s*]$""", RegexOption.IGNORE_CASE)
    private val metaTagRe = Regex("""^\[(?:ar|ti|al|au|by|length|re|ve|id):.*]$""", RegexOption.IGNORE_CASE)

    private val localLyricsDir = File(context.filesDir, "lyrics").apply { mkdirs() }
    private val importedDir = File(context.filesDir, "imported_tracks").apply { mkdirs() }

    private fun tsToMs(minStr: String, secStr: String, fracStr: String?): Int {
        val m = minStr.toIntOrNull() ?: 0
        val s = secStr.toIntOrNull() ?: 0
        val ms = when {
            fracStr.isNullOrEmpty() -> 0
            fracStr.length == 1 -> (fracStr.toIntOrNull() ?: 0) * 100
            fracStr.length == 2 -> (fracStr.toIntOrNull() ?: 0) * 10
            else -> fracStr.take(3).toIntOrNull() ?: 0
        }
        return (m * 60 + s) * 1000 + ms
    }

    private fun decodeBytesOffline(raw: ByteArray): Pair<String, String> {
        if (raw.isEmpty()) return "" to "utf-8"
        if (raw.size >= 3 && raw[0] == 0xEF.toByte() && raw[1] == 0xBB.toByte() && raw[2] == 0xBF.toByte()) {
            return String(raw, 3, raw.size - 3, Charsets.UTF_8) to "utf-8-sig"
        }
        if (raw.size >= 2 && ((raw[0] == 0xFF.toByte() && raw[1] == 0xFE.toByte()) || (raw[0] == 0xFE.toByte() && raw[1] == 0xFF.toByte()))) {
            return String(raw, Charsets.UTF_16) to "utf-16"
        }
        return try {
            val s = String(raw, Charsets.UTF_8)
            if (s.contains('\uFFFD')) {
                String(raw, Charset.forName("windows-1252")) to "cp1252"
            } else {
                s to "utf-8"
            }
        } catch (_: Exception) {
            String(raw, Charsets.ISO_8859_1) to "latin-1"
        }
    }

    fun parseLrcText(
        rawText: String,
        trackId: Long,
        sourceType: String,
        sourcePath: String?,
        encoding: String,
        dbOffsetMs: Int,
    ): LyricsDocData {
        val linesOut = mutableListOf<LyricLineData>()
        var fileOffsetMs = 0
        var hasTimestamps = false
        var hasWordTimestamps = false

        val normalized = rawText.replace("\r\n", "\n").replace("\r", "\n")
        for (rawLine in normalized.split('\n')) {
            val stripped = rawLine.trim()
            if (stripped.isEmpty()) continue

            val offMatch = offsetRe.matchEntire(stripped)
            if (offMatch != null) {
                fileOffsetMs = offMatch.groupValues[1].toIntOrNull() ?: 0
                continue
            }
            if (metaTagRe.matches(stripped)) continue

            val tsMatches = lineTsRe.findAll(stripped).toList()
            if (tsMatches.isNotEmpty()) {
                hasTimestamps = true
                val body = lineTsRe.replace(stripped, "").trim()
                val wordMatches = wordTsRe.findAll(body).toList()
                val words = mutableListOf<LyricWordData>()
                val cleanBody = if (wordMatches.isNotEmpty()) {
                    hasWordTimestamps = true
                    for (i in wordMatches.indices) {
                        val wm = wordMatches[i]
                        val wStart = tsToMs(wm.groupValues[1], wm.groupValues[2], wm.groupValues[3].ifEmpty { null })
                        val textStart = wm.range.last + 1
                        val textEnd = if (i + 1 < wordMatches.size) wordMatches[i + 1].range.first else body.length
                        if (textStart <= textEnd) {
                            words += LyricWordData(wStart, body.substring(textStart, textEnd))
                        }
                    }
                    wordTsRe.replace(body, "").trim()
                } else {
                    body
                }
                for (tm in tsMatches) {
                    val tsMs = tsToMs(tm.groupValues[1], tm.groupValues[2], tm.groupValues[3].ifEmpty { null })
                    linesOut += LyricLineData(tsMs, cleanBody, words)
                }
            }
        }

        if (hasTimestamps) {
            linesOut.sortBy { it.timestampMs ?: 0 }
            return LyricsDocData(
                trackId = trackId,
                synced = true,
                enhanced = hasWordTimestamps,
                sourceType = sourceType,
                sourcePath = sourcePath,
                encoding = encoding,
                offsetMs = if (dbOffsetMs != 0) dbOffsetMs else fileOffsetMs,
                rawText = rawText,
                lines = linesOut,
            )
        }

        val plainLines = normalized.split('\n')
            .map { LyricLineData(null, it.trimEnd()) }
            .dropWhile { it.text.isBlank() }
            .dropLastWhile { it.text.isBlank() }

        return LyricsDocData(
            trackId = trackId,
            synced = false,
            enhanced = false,
            sourceType = sourceType,
            sourcePath = sourcePath,
            encoding = encoding,
            offsetMs = dbOffsetMs,
            rawText = rawText,
            lines = plainLines,
        )
    }

    fun resolveOffline(trackId: Long, filePath: String, artist: String, title: String, dbOffsetMs: Int): LyricsDocData {
        // 1. User-saved sidecar in app local lyrics folder (always writable even on scoped storage Android 11+)
        val appSidecarCandidates = listOf(
            File(localLyricsDir, "track_${trackId}.elrc") to "sidecar_elrc",
            File(localLyricsDir, "track_${trackId}.lrc") to "sidecar_lrc",
            File(localLyricsDir, "track_${trackId}.txt") to "sidecar_txt",
        )
        for ((f, kind) in appSidecarCandidates) {
            if (f.isFile) {
                val (txt, enc) = decodeBytesOffline(f.readBytes())
                if (txt.isNotBlank()) return parseLrcText(txt, trackId, kind, f.absolutePath, enc, dbOffsetMs)
            }
        }

        // 2. Sidecar files next to local file (or inside sibling Lyrics/ directory or imported_tracks)
        val candidates = mutableListOf<Pair<File, String>>()
        if (!filePath.startsWith("content://")) {
            val audioFile = File(filePath)
            val baseName = audioFile.nameWithoutExtension
            val parent = audioFile.parentFile
            if (parent != null) {
                candidates += File(parent, "$baseName.elrc") to "sidecar_elrc"
                candidates += File(parent, "$baseName.lrc") to "sidecar_lrc"
                candidates += File(parent, "$baseName.txt") to "sidecar_txt"
                candidates += File(File(parent, "Lyrics"), "$baseName.lrc") to "sidecar_lrc"
                candidates += File(File(parent, "Lyrics"), "$artist - $title.lrc") to "sidecar_lrc"
            }
        }
        val cleanKey = "${artist.trim()} - ${title.trim()}".replace(Regex("""[/\\:*?"<>|]"""), "_")
        val uriStem = android.net.Uri.decode(filePath)
            .substringAfterLast('/')
            .substringAfterLast(':')
            .substringBeforeLast('.')
            .replace(Regex("""[/\\:*?"<>|]"""), "_")
        if (uriStem.isNotBlank()) {
            candidates += File(importedDir, "$uriStem.elrc") to "sidecar_elrc"
            candidates += File(importedDir, "$uriStem.lrc") to "sidecar_lrc"
            candidates += File(importedDir, "$uriStem.txt") to "sidecar_txt"
        }
        candidates += File(importedDir, "$cleanKey.elrc") to "sidecar_elrc"
        candidates += File(importedDir, "$cleanKey.lrc") to "sidecar_lrc"
        candidates += File(importedDir, "${title.trim().replace(Regex("""[/\\:*?"<>|]"""), "_")}.lrc") to "sidecar_lrc"

        for ((f, kind) in candidates) {
            try {
                if (f.isFile && f.canRead()) {
                    val (txt, enc) = decodeBytesOffline(f.readBytes())
                    if (txt.isNotBlank()) {
                        return parseLrcText(txt, trackId, kind, f.absolutePath, enc, dbOffsetMs)
                    }
                }
            } catch (_: Exception) {
            }
        }

        // 3. Embedded FLAC Vorbis Comments (SYNCEDLYRICS / LYRICS / UNSYNCEDLYRICS)
        val flac = extractor.tryParseFlac(filePath)
        if (flac != null) {
            val rawEmbedded = flac.comments["SYNCEDLYRICS"]
                ?: flac.comments["LYRICS"]
                ?: flac.comments["UNSYNCEDLYRICS"]
            if (!rawEmbedded.isNullOrBlank()) {
                return parseLrcText(rawEmbedded, trackId, "embedded", filePath, "utf-8", dbOffsetMs)
            }
        }

        // 4. ID3v2 USLT scan for MP3s stored as File
        if (!filePath.startsWith("content://") && filePath.lowercase(Locale.ROOT).endsWith(".mp3")) {
            extractId3Uslt(File(filePath))?.let { uslt ->
                return parseLrcText(uslt, trackId, "embedded", filePath, "utf-8", dbOffsetMs)
            }
        }

        return LyricsDocData(
            trackId = trackId,
            synced = false,
            enhanced = false,
            sourceType = "none",
            sourcePath = null,
            encoding = "utf-8",
            offsetMs = dbOffsetMs,
            rawText = "",
            lines = emptyList(),
        )
    }

    fun saveSidecar(trackId: Long, filePath: String, content: String, asLrc: Boolean): File {
        val ext = if (asLrc) "lrc" else "txt"
        // Try writing alongside the audio file if directly writable; otherwise save reliably in app storage
        if (!filePath.startsWith("content://")) {
            val audioFile = File(filePath)
            val parent = audioFile.parentFile
            if (parent != null && parent.canWrite()) {
                return try {
                    val target = File(parent, "${audioFile.nameWithoutExtension}.$ext")
                    target.writeText(content, Charsets.UTF_8)
                    target
                } catch (_: Exception) {
                    File(localLyricsDir, "track_${trackId}.$ext").apply { writeText(content, Charsets.UTF_8) }
                }
            }
        }
        return File(localLyricsDir, "track_${trackId}.$ext").apply { writeText(content, Charsets.UTF_8) }
    }

    fun saveOffsetToFile(sourcePath: String, offsetMs: Int): Boolean {
        val f = File(sourcePath)
        if (!f.isFile || !f.canWrite()) return false
        return try {
            val (txt, _) = decodeBytesOffline(f.readBytes())
            val cleaned = txt.split('\n').filterNot { offsetRe.matches(it.trim()) }
            val updated = listOf("[offset:$offsetMs]") + cleaned
            f.writeText(updated.joinToString("\n"), Charsets.UTF_8)
            true
        } catch (_: Exception) {
            false
        }
    }

    private fun extractId3Uslt(file: File): String? {
        return try {
            file.inputStream().use { s ->
                val hdr = ByteArray(10)
                if (s.read(hdr) != 10 || String(hdr, 0, 3, Charsets.US_ASCII) != "ID3") return null
                val major = hdr[3].toInt() and 0xFF
                if (major < 3) return null
                val tagSize = ((hdr[6].toInt() and 0x7F) shl 21) or
                    ((hdr[7].toInt() and 0x7F) shl 14) or
                    ((hdr[8].toInt() and 0x7F) shl 7) or
                    (hdr[9].toInt() and 0x7F)
                val limit = tagSize.coerceAtMost(512 * 1024)
                val body = ByteArray(limit)
                val read = s.read(body)
                if (read <= 10) return null
                var pos = 0
                while (pos + 10 <= read) {
                    val id = String(body, pos, 4, Charsets.US_ASCII)
                    if (id[0] == '\u0000') break
                    val frameSize = if (major == 4) {
                        ((body[pos + 4].toInt() and 0x7F) shl 21) or
                            ((body[pos + 5].toInt() and 0x7F) shl 14) or
                            ((body[pos + 6].toInt() and 0x7F) shl 7) or
                            (body[pos + 7].toInt() and 0x7F)
                    } else {
                        ((body[pos + 4].toInt() and 0xFF) shl 24) or
                            ((body[pos + 5].toInt() and 0xFF) shl 16) or
                            ((body[pos + 6].toInt() and 0xFF) shl 8) or
                            (body[pos + 7].toInt() and 0xFF)
                    }
                    pos += 10
                    if (frameSize <= 0 || pos + frameSize > read) break
                    if (id == "USLT" && frameSize > 5) {
                        val encByte = body[pos].toInt() and 0xFF
                        val cs = when (encByte) {
                            1, 2 -> Charsets.UTF_16
                            3 -> Charsets.UTF_8
                            else -> Charsets.ISO_8859_1
                        }
                        var textStart = pos + 4 // encoding + 3-byte lang
                        // skip content descriptor null terminator
                        if (encByte == 1 || encByte == 2) {
                            while (textStart + 1 < pos + frameSize) {
                                if (body[textStart] == 0.toByte() && body[textStart + 1] == 0.toByte()) {
                                    textStart += 2
                                    break
                                }
                                textStart += 2
                            }
                        } else {
                            while (textStart < pos + frameSize) {
                                if (body[textStart] == 0.toByte()) {
                                    textStart += 1
                                    break
                                }
                                textStart += 1
                            }
                        }
                        if (textStart < pos + frameSize) {
                            return String(body, textStart, pos + frameSize - textStart, cs).trim('\u0000').trim()
                        }
                    }
                    pos += frameSize
                }
                null
            }
        } catch (_: Exception) {
            null
        }
    }
}
