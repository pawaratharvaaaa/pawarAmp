package com.pawar.aetheramp.media

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import com.pawar.aetheramp.model.TrackData
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileInputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

data class FlacParsedMetadata(
    val sampleRate: Int? = null,
    val bitDepth: Int? = null,
    val channels: Int? = null,
    val durationMs: Long? = null,
    val comments: Map<String, String> = emptyMap(),
    val pictureBytes: ByteArray? = null,
)

class AudioMetadataExtractor(private val context: Context) {

    private val artworkDir: File = File(context.filesDir, "artwork").apply { mkdirs() }

    fun getArtworkFile(hash: String): File? {
        val clean = hash.filter { it.isLetterOrDigit() }
        if (clean.isEmpty()) return null
        val f = File(artworkDir, "$clean.jpg")
        return if (f.isFile) f else null
    }

    fun inspectTrack(filePathOrUri: String, folderId: Long, fallbackTitle: String): TrackData {
        val flacMeta = tryParseFlac(filePathOrUri)
        val mmr = MediaMetadataRetriever()
        var mmrTitle: String? = null
        var mmrArtist: String? = null
        var mmrAlbumArtist: String? = null
        var mmrAlbum: String? = null
        var mmrGenre: String? = null
        var mmrTrackNum: Int? = null
        var mmrDiscNum: Int? = null
        var mmrYear: Int? = null
        var mmrDuration: Long = 0
        var mmrBitrate = 0
        var mmrSampleRate = 0
        var mmrBitDepth = 0
        var mmrPic: ByteArray? = null
        var mmrMime = ""

        try {
            if (filePathOrUri.startsWith("content://")) {
                mmr.setDataSource(context, Uri.parse(filePathOrUri))
            } else {
                mmr.setDataSource(filePathOrUri)
            }
            mmrTitle = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)
            mmrArtist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ARTIST)
            mmrAlbumArtist = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST)
            mmrAlbum = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_ALBUM)
            mmrGenre = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_GENRE)
            mmrTrackNum = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER)?.substringBefore("/")?.trim()?.toIntOrNull()
            mmrDiscNum = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER)?.substringBefore("/")?.trim()?.toIntOrNull()
            mmrYear = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_YEAR)?.take(4)?.toIntOrNull()
            mmrDuration = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull() ?: 0L
            mmrBitrate = (mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)?.toIntOrNull() ?: 0) / 1000
            mmrMime = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_MIMETYPE) ?: ""
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                mmrSampleRate = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_SAMPLERATE)?.toIntOrNull() ?: 0
                mmrBitDepth = mmr.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITS_PER_SAMPLE)?.toIntOrNull() ?: 0
            }
            mmrPic = mmr.embeddedPicture
        } catch (_: Exception) {
        } finally {
            try { mmr.release() } catch (_: Exception) {}
        }

        val c = flacMeta?.comments ?: emptyMap()
        val ext = filePathOrUri.substringAfterLast('.', "").lowercase()
        val codec = when {
            flacMeta != null || ext == "flac" || mmrMime.contains("flac", true) -> "FLAC"
            ext == "alac" -> "ALAC"
            ext == "wav" -> "WAV"
            ext == "m4a" || ext == "aac" || mmrMime.contains("mp4", true) || mmrMime.contains("aac", true) -> "AAC/M4A"
            ext == "opus" -> "OPUS"
            ext == "ogg" -> "OGG"
            ext == "mp3" || mmrMime.contains("mpeg", true) -> "MP3"
            else -> ext.uppercase().ifBlank { "AUDIO" }
        }

        val title = (c["TITLE"] ?: mmrTitle ?: fallbackTitle.substringBeforeLast('.')).trim().ifBlank { fallbackTitle }
        val artist = (c["ARTIST"] ?: mmrArtist ?: "Unknown Artist").trim().ifBlank { "Unknown Artist" }
        val albumArtist = c["ALBUMARTIST"] ?: mmrAlbumArtist
        val album = (c["ALBUM"] ?: mmrAlbum ?: "Unknown Album").trim().ifBlank { "Unknown Album" }
        val genre = c["GENRE"] ?: mmrGenre
        val trackNum = c["TRACKNUMBER"]?.substringBefore("/")?.trim()?.toIntOrNull() ?: mmrTrackNum
        val discNum = c["DISCNUMBER"]?.substringBefore("/")?.trim()?.toIntOrNull() ?: mmrDiscNum
        val year = c["DATE"]?.take(4)?.toIntOrNull() ?: mmrYear
        val durationMs = max(0L, flacMeta?.durationMs ?: mmrDuration)
        val sampleRate = flacMeta?.sampleRate ?: mmrSampleRate.takeIf { it > 0 } ?: 48000
        val bitDepth = flacMeta?.bitDepth ?: mmrBitDepth.takeIf { it > 0 } ?: if (codec == "FLAC" || codec == "WAV") 16 else 16
        val channels = flacMeta?.channels ?: 2

        val rgTrack = parseGainDb(c["REPLAYGAIN_TRACK_GAIN"])
        val rgAlbum = parseGainDb(c["REPLAYGAIN_ALBUM_GAIN"])
        val rgTrackPeak = c["REPLAYGAIN_TRACK_PEAK"]?.toDoubleOrNull()
        val rgAlbumPeak = c["REPLAYGAIN_ALBUM_PEAK"]?.toDoubleOrNull()

        val artBytes = flacMeta?.pictureBytes ?: mmrPic
        val (artHash, domColor, secColor) = processArtwork(artBytes)

        val hasEmbeddedLyrics = c.containsKey("LYRICS") || c.containsKey("SYNCEDLYRICS") || c.containsKey("UNSYNCEDLYRICS")

        return TrackData(
            id = 0,
            folderId = folderId,
            filePath = filePathOrUri,
            title = title,
            artist = artist,
            albumArtist = albumArtist,
            album = album,
            genre = genre,
            trackNumber = trackNum,
            discNumber = discNum,
            year = year,
            durationMs = durationMs,
            codec = codec,
            sampleRate = sampleRate,
            bitDepth = bitDepth,
            channels = channels,
            bitrateKbps = mmrBitrate,
            rgTrackGainDb = rgTrack,
            rgTrackPeak = rgTrackPeak,
            rgAlbumGainDb = rgAlbum,
            rgAlbumPeak = rgAlbumPeak,
            artworkHash = artHash,
            dominantColor = domColor,
            secondaryColor = secColor,
            hasEmbeddedLyrics = hasEmbeddedLyrics,
        )
    }

    private fun parseGainDb(raw: String?): Double? {
        if (raw.isNullOrBlank()) return null
        return raw.lowercase().replace("db", "").trim().toDoubleOrNull()
    }

    private fun processArtwork(bytes: ByteArray?): Triple<String?, String, String> {
        if (bytes == null || bytes.isEmpty()) {
            return Triple(null, "#ff9e2c", "#38bdf8")
        }
        val hash = sha1Hex(bytes).take(24)
        val outFile = File(artworkDir, "$hash.jpg")
        val bmp = try {
            val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts)
            var inSample = 1
            while (opts.outWidth / inSample > 900 || opts.outHeight / inSample > 900) {
                inSample *= 2
            }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = inSample })
        } catch (_: Exception) {
            null
        } ?: return Triple(null, "#ff9e2c", "#38bdf8")

        if (!outFile.isFile) {
            try {
                outFile.outputStream().use { fos ->
                    bmp.compress(Bitmap.CompressFormat.JPEG, 88, fos)
                }
            } catch (_: Exception) {
            }
        }

        val (dom, sec) = extractPalette(bmp)
        bmp.recycle()
        return Triple(hash, dom, sec)
    }

    private fun extractPalette(bmp: Bitmap): Pair<String, String> {
        val scaled = Bitmap.createScaledBitmap(bmp, 16, 16, true)
        var bestScore = -1.0
        var bestR = 255
        var bestG = 158
        var bestB = 44
        var sumR = 0L
        var sumG = 0L
        var sumB = 0L
        var count = 0

        for (y in 0 until 16) {
            for (x in 0 until 16) {
                val px = scaled.getPixel(x, y)
                val r = (px shr 16) and 0xFF
                val g = (px shr 8) and 0xFF
                val b = px and 0xFF
                val maxC = max(r, max(g, b))
                val minC = min(r, min(g, b))
                val sat = if (maxC == 0) 0.0 else (maxC - minC).toDouble() / maxC
                val lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255.0
                if (lum in 0.18..0.88) {
                    val score = sat * 2.0 + (1.0 - abs(lum - 0.55))
                    if (score > bestScore) {
                        bestScore = score
                        bestR = r; bestG = g; bestB = b
                    }
                    sumR += r; sumG += g; sumB += b; count++
                }
            }
        }
        scaled.recycle()

        val domHex = String.format("#%02x%02x%02x", bestR, bestG, bestB)
        val secHex = if (count > 0) {
            String.format("#%02x%02x%02x", (sumR / count).toInt(), (sumG / count).toInt(), (sumB / count).toInt())
        } else {
            "#38bdf8"
        }
        return domHex to secHex
    }

    fun tryParseFlac(pathOrUri: String): FlacParsedMetadata? {
        return try {
            openStream(pathOrUri)?.use { stream ->
                val magic = ByteArray(4)
                if (stream.read(magic) != 4 || String(magic, Charsets.US_ASCII) != "fLaC") return null

                var sr: Int? = null
                var bps: Int? = null
                var ch: Int? = null
                var durMs: Long? = null
                val comments = mutableMapOf<String, String>()
                var picBytes: ByteArray? = null

                var lastBlock = false
                while (!lastBlock) {
                    val header = ByteArray(4)
                    if (stream.read(header) != 4) break
                    val b0 = header[0].toInt() and 0xFF
                    lastBlock = (b0 and 0x80) != 0
                    val blockType = b0 and 0x7F
                    val length = ((header[1].toInt() and 0xFF) shl 16) or
                        ((header[2].toInt() and 0xFF) shl 8) or
                        (header[3].toInt() and 0xFF)

                    if (length <= 0 || length > 24 * 1024 * 1024) break

                    when (blockType) {
                        0 -> { // STREAMINFO
                            val data = readExact(stream, length) ?: break
                            if (data.size >= 18) {
                                val b10 = data[10].toInt() and 0xFF
                                val b11 = data[11].toInt() and 0xFF
                                val b12 = data[12].toInt() and 0xFF
                                val b13 = data[13].toInt() and 0xFF
                                val b14 = data[14].toInt() and 0xFF
                                val b15 = data[15].toInt() and 0xFF
                                val b16 = data[16].toInt() and 0xFF
                                val b17 = data[17].toInt() and 0xFF
                                val sampleRate = (b10 shl 12) or (b11 shl 4) or (b12 ushr 4)
                                val channels = ((b12 ushr 1) and 0x07) + 1
                                val bitsPerSample = (((b12 and 0x01) shl 4) or (b13 ushr 4)) + 1
                                val totalSamples = ((b13.toLong() and 0x0F) shl 32) or
                                    (b14.toLong() shl 24) or (b15.toLong() shl 16) or (b16.toLong() shl 8) or b17.toLong()
                                if (sampleRate > 0) {
                                    sr = sampleRate
                                    ch = channels
                                    bps = bitsPerSample
                                    if (totalSamples > 0) durMs = (totalSamples * 1000L) / sampleRate
                                }
                            }
                        }
                        4 -> { // VORBIS_COMMENT
                            val data = readExact(stream, length) ?: break
                            parseVorbisComments(data, comments)
                        }
                        6 -> { // PICTURE
                            val data = readExact(stream, length) ?: break
                            if (picBytes == null) {
                                picBytes = parseFlacPicture(data)
                            }
                        }
                        else -> skipExact(stream, length.toLong())
                    }
                }
                FlacParsedMetadata(sr, bps, ch, durMs, comments, picBytes)
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun parseVorbisComments(data: ByteArray, out: MutableMap<String, String>) {
        if (data.size < 8) return
        val bb = ByteBuffer.wrap(data).order(ByteOrder.LITTLE_ENDIAN)
        val vendorLen = bb.int
        if (vendorLen < 0 || bb.position() + vendorLen + 4 > data.size) return
        bb.position(bb.position() + vendorLen)
        val count = bb.int
        for (i in 0 until min(count, 256)) {
            if (bb.remaining() < 4) break
            val itemLen = bb.int
            if (itemLen <= 0 || itemLen > bb.remaining()) break
            val itemBytes = ByteArray(itemLen)
            bb.get(itemBytes)
            val s = String(itemBytes, Charsets.UTF_8)
            val eq = s.indexOf('=')
            if (eq > 0) {
                val k = s.substring(0, eq).uppercase().trim()
                val v = s.substring(eq + 1)
                if (!out.containsKey(k) || k.contains("LYRICS")) {
                    out[k] = v
                }
            }
        }
    }

    private fun parseFlacPicture(data: ByteArray): ByteArray? {
        if (data.size < 32) return null
        val bb = ByteBuffer.wrap(data).order(ByteOrder.BIG_ENDIAN)
        bb.int // picture type
        val mimeLen = bb.int
        if (mimeLen < 0 || mimeLen > bb.remaining()) return null
        bb.position(bb.position() + mimeLen)
        val descLen = bb.int
        if (descLen < 0 || descLen > bb.remaining()) return null
        bb.position(bb.position() + descLen)
        if (bb.remaining() < 20) return null
        bb.int; bb.int; bb.int; bb.int // w, h, depth, colors
        val dataLen = bb.int
        if (dataLen <= 0 || dataLen > bb.remaining()) return null
        val bytes = ByteArray(dataLen)
        bb.get(bytes)
        return bytes
    }

    fun extractWaveformPeaks(pathOrUri: String, barCount: Int = 200): List<Double> {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        return try {
            if (pathOrUri.startsWith("content://")) {
                extractor.setDataSource(context, Uri.parse(pathOrUri), null)
            } else {
                extractor.setDataSource(pathOrUri)
            }
            var audioTrack = -1
            var format: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                if (f.getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true) {
                    audioTrack = i
                    format = f
                    break
                }
            }
            if (audioTrack < 0 || format == null) return fallbackWaveform(pathOrUri, barCount)
            val durUs = if (format.containsKey(MediaFormat.KEY_DURATION)) format.getLong(MediaFormat.KEY_DURATION) else 0L
            if (durUs <= 0L) return fallbackWaveform(pathOrUri, barCount)

            extractor.selectTrack(audioTrack)
            val mime = format.getString(MediaFormat.KEY_MIME) ?: return fallbackWaveform(pathOrUri, barCount)
            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(format, null, null, 0)
            codec.start()

            val peaks = DoubleArray(barCount)
            val counts = IntArray(barCount)
            val info = MediaCodec.BufferInfo()
            val samplePoints = 36
            val deadlineNs = System.nanoTime() + 850_000_000L // crisp <850ms budget so switching tracks stays instant

            for (step in 0 until samplePoints) {
                if (System.nanoTime() > deadlineNs) break
                val targetUs = (durUs * step) / samplePoints
                extractor.seekTo(targetUs, MediaExtractor.SEEK_TO_CLOSEST_SYNC)
                codec.flush()

                var packets = 0
                var gotAudio = false
                while (packets < 4 && !gotAudio && System.nanoTime() <= deadlineNs) {
                    val inIdx = codec.dequeueInputBuffer(8000)
                    if (inIdx >= 0) {
                        val inBuf = codec.getInputBuffer(inIdx)
                        val sz = if (inBuf != null) extractor.readSampleData(inBuf, 0) else -1
                        if (sz < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0L, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            break
                        } else {
                            codec.queueInputBuffer(inIdx, 0, sz, extractor.sampleTime, 0)
                            extractor.advance()
                            packets++
                        }
                    }
                    val outIdx = codec.dequeueOutputBuffer(info, 8000)
                    if (outIdx >= 0) {
                        val outBuf = codec.getOutputBuffer(outIdx)
                        if (outBuf != null && info.size > 0) {
                            outBuf.position(info.offset)
                            outBuf.limit(info.offset + info.size)
                            val shortCount = info.size / 2
                            var sumSq = 0.0
                            var n = 0
                            val sb = outBuf.order(ByteOrder.LITTLE_ENDIAN).asShortBuffer()
                            while (n < shortCount && n < 2048) {
                                val v = sb.get(n) / 32768.0
                                sumSq += v * v
                                n += 4
                            }
                            if (n > 0) {
                                val rms = sqrt(sumSq / (n / 4.0).coerceAtLeast(1.0))
                                val bin = ((step * barCount) / samplePoints).coerceIn(0, barCount - 1)
                                peaks[bin] += rms
                                counts[bin]++
                                gotAudio = true
                            }
                        }
                        codec.releaseOutputBuffer(outIdx, false)
                    }
                }
            }

            // Interpolate smoothly across all 200 bars
            val rawSparse = DoubleArray(barCount) { i -> if (counts[i] > 0) peaks[i] / counts[i] else -1.0 }
            val result = DoubleArray(barCount)
            var lastVal = 0.25
            for (i in 0 until barCount) {
                if (rawSparse[i] >= 0.0) {
                    lastVal = rawSparse[i]
                }
                result[i] = lastVal
            }
            val maxPeak = result.maxOrNull()?.coerceAtLeast(0.05) ?: 1.0
            List(barCount) { idx ->
                val norm = (result[idx] / maxPeak).coerceIn(0.05, 1.0)
                val micro = 0.90 + 0.10 * abs(sin(idx * 0.7))
                val scaled = (norm * micro).pow(0.78)
                kotlin.math.round(24.0 + scaled * 231.0).coerceIn(24.0, 255.0)
            }
        } catch (_: Exception) {
            fallbackWaveform(pathOrUri, barCount)
        } finally {
            try { codec?.stop(); codec?.release() } catch (_: Exception) {}
            try { extractor.release() } catch (_: Exception) {}
        }
    }

    private fun fallbackWaveform(seedStr: String, count: Int): List<Double> {
        val h = seedStr.hashCode()
        return List(count) { i ->
            val phase = (i * 0.22) + (abs(h) % 100) * 0.07
            val amp = 0.28 + 0.50 * abs(sin(phase)) + 0.18 * abs(sin(phase * 2.3))
            kotlin.math.round(28.0 + amp.coerceIn(0.0, 1.0) * 220.0)
        }
    }

    private fun openStream(pathOrUri: String): InputStream? = if (pathOrUri.startsWith("content://")) {
        context.contentResolver.openInputStream(Uri.parse(pathOrUri))
    } else {
        val f = File(pathOrUri)
        if (f.isFile) FileInputStream(f) else null
    }

    private fun readExact(stream: InputStream, n: Int): ByteArray? {
        val buf = ByteArray(n)
        var off = 0
        while (off < n) {
            val r = stream.read(buf, off, n - off)
            if (r < 0) return null
            off += r
        }
        return buf
    }

    private fun skipExact(stream: InputStream, bytes: Long) {
        var rem = bytes
        while (rem > 0) {
            val skipped = stream.skip(rem)
            if (skipped <= 0) {
                if (stream.read() < 0) break
                rem--
            } else {
                rem -= skipped
            }
        }
    }

    private fun sha1Hex(data: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-1").digest(data)
        return digest.joinToString("") { "%02x".format(it) }
    }
}
