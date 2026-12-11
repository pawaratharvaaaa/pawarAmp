package com.pawar.aetheramp.data

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.pawar.aetheramp.model.EqBandData
import com.pawar.aetheramp.model.EqPresetData
import com.pawar.aetheramp.model.IsoBands
import com.pawar.aetheramp.model.TrackData
import org.json.JSONArray
import org.json.JSONObject

class LibraryDatabase private constructor(context: Context) :
    SQLiteOpenHelper(context.applicationContext, "aetheramp.db", null, 1) {

    private val lock = Any()

    companion object {
        @Volatile
        private var instance: LibraryDatabase? = null

        fun getInstance(context: Context): LibraryDatabase =
            instance ?: synchronized(this) {
                instance ?: LibraryDatabase(context).also {
                    it.ensureExcludedTracksTable()
                    it.purgeDuplicateTracks()
                    instance = it
                }
            }
    }

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        db.enableWriteAheadLogging()
        db.setForeignKeyConstraintsEnabled(true)
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS folders (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                path TEXT NOT NULL UNIQUE,
                parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE,
                display_name TEXT NOT NULL,
                is_root INTEGER NOT NULL DEFAULT 0,
                last_scanned_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS tracks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                folder_id INTEGER NOT NULL REFERENCES folders(id) ON DELETE CASCADE,
                file_path TEXT NOT NULL UNIQUE,
                file_size INTEGER NOT NULL DEFAULT 0,
                mtime_ns INTEGER NOT NULL DEFAULT 0,
                title TEXT NOT NULL,
                artist TEXT NOT NULL DEFAULT 'Unknown Artist',
                album_artist TEXT,
                album TEXT NOT NULL DEFAULT 'Unknown Album',
                genre TEXT,
                track_number INTEGER,
                disc_number INTEGER,
                year INTEGER,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                codec TEXT NOT NULL DEFAULT 'AUDIO',
                sample_rate INTEGER NOT NULL DEFAULT 48000,
                bit_depth INTEGER NOT NULL DEFAULT 16,
                channels INTEGER NOT NULL DEFAULT 2,
                bitrate_kbps INTEGER NOT NULL DEFAULT 0,
                rg_track_gain_db REAL,
                rg_track_peak REAL,
                rg_album_gain_db REAL,
                rg_album_peak REAL,
                rating INTEGER NOT NULL DEFAULT 0,
                play_count INTEGER NOT NULL DEFAULT 0,
                last_played_at INTEGER,
                added_at INTEGER NOT NULL DEFAULT 0,
                artwork_hash TEXT,
                dominant_color TEXT NOT NULL DEFAULT '#ff9e2c',
                secondary_color TEXT NOT NULL DEFAULT '#38bdf8',
                has_embedded_lyrics INTEGER NOT NULL DEFAULT 0,
                lyrics_offset_ms INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS waveforms (
                track_id INTEGER PRIMARY KEY REFERENCES tracks(id) ON DELETE CASCADE,
                peaks_json TEXT NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS eq_presets (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                is_builtin INTEGER NOT NULL DEFAULT 0,
                mode TEXT NOT NULL,
                preamp_db REAL NOT NULL DEFAULT 0.0,
                bass_knob REAL NOT NULL DEFAULT 0.0,
                treble_knob REAL NOT NULL DEFAULT 0.0,
                stereo_expand REAL NOT NULL DEFAULT 0.0,
                limiter_enabled INTEGER NOT NULL DEFAULT 1,
                bands_json TEXT NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS playlists (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                created_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS playlist_tracks (
                playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
                position INTEGER NOT NULL,
                track_id INTEGER NOT NULL REFERENCES tracks(id) ON DELETE CASCADE,
                PRIMARY KEY (playlist_id, position)
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS app_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
            """.trimIndent(),
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS excluded_tracks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT NOT NULL UNIQUE,
                size_name_sig TEXT,
                meta_sig TEXT,
                created_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
        seedBuiltinPresets(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    private fun seedBuiltinPresets(db: SQLiteDatabase) {
        data class Seed(
            val name: String,
            val mode: String,
            val preamp: Double,
            val bass: Double,
            val treble: Double,
            val stereo: Double,
            val bands: List<EqBandData>,
        )

        val seeds = listOf(
            Seed("Flat", "graphic", 0.0, 0.0, 0.0, 0.0, IsoBands.makeGraphicBands(List(10) { 0.0 })),
            Seed("Bass & Treble", "graphic", -1.5, 28.0, 22.0, 8.0, IsoBands.makeGraphicBands(listOf(5.0, 4.0, 2.0, 0.0, -1.5, -1.0, 1.0, 3.0, 4.5, 5.0))),
            Seed("Audiophile Warm", "graphic", -1.0, 14.0, 8.0, 5.0, IsoBands.makeGraphicBands(listOf(2.0, 2.5, 1.5, 0.5, 0.0, 0.0, 0.8, 1.5, 2.0, 1.5))),
            Seed("Rock", "graphic", -2.0, 18.0, 16.0, 10.0, IsoBands.makeGraphicBands(listOf(4.5, 3.5, 1.5, -1.0, -2.0, -0.5, 2.0, 3.5, 4.5, 4.0))),
            Seed("Pop", "graphic", -1.0, 10.0, 12.0, 6.0, IsoBands.makeGraphicBands(listOf(-1.0, 1.5, 3.0, 3.5, 1.5, -0.5, -1.0, 1.5, 2.5, 3.0))),
            Seed("Jazz", "graphic", -1.0, 8.0, 10.0, 12.0, IsoBands.makeGraphicBands(listOf(2.5, 1.5, 0.5, 1.5, -1.5, -1.0, 0.5, 2.0, 3.0, 2.5))),
            Seed("Classical", "graphic", -0.5, 5.0, 12.0, 15.0, IsoBands.makeGraphicBands(listOf(2.0, 1.5, 0.0, 0.0, 0.0, 0.0, -1.0, 1.5, 2.5, 3.5))),
            Seed("Vocal Clarity", "graphic", -1.0, -10.0, 10.0, 0.0, IsoBands.makeGraphicBands(listOf(-3.5, -2.5, -1.0, 1.5, 3.5, 4.5, 3.5, 2.0, 0.5, -1.0))),
            Seed("Techno / EDM", "graphic", -2.5, 35.0, 20.0, 18.0, IsoBands.makeGraphicBands(listOf(6.0, 5.0, 2.5, 0.0, -2.0, 0.0, 1.5, 3.5, 4.5, 4.0))),
            Seed(
                "Harman IEM Target (Parametric)", "parametric", -3.0, 0.0, 0.0, 0.0,
                listOf(
                    EqBandData(105.0, 3.5, 0.71, "low_shelf", true),
                    EqBandData(220.0, -1.8, 1.2, "peaking", true),
                    EqBandData(1650.0, 1.5, 1.8, "peaking", true),
                    EqBandData(3200.0, 2.4, 2.2, "peaking", true),
                    EqBandData(7800.0, -2.2, 3.2, "peaking", true),
                    EqBandData(11500.0, 1.5, 0.71, "high_shelf", true),
                ),
            ),
        )

        for (s in seeds) {
            val bandsArr = JSONArray().apply { s.bands.forEach { put(it.toJson()) } }
            val cv = ContentValues().apply {
                put("name", s.name)
                put("is_builtin", 1)
                put("mode", s.mode)
                put("preamp_db", s.preamp)
                put("bass_knob", s.bass)
                put("treble_knob", s.treble)
                put("stereo_expand", s.stereo)
                put("limiter_enabled", 1)
                put("bands_json", bandsArr.toString())
            }
            db.insertWithOnConflict("eq_presets", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        }
    }

    fun getOrCreateFolder(path: String, displayName: String, isRoot: Boolean): Long = synchronized(lock) {
        val db = writableDatabase
        db.rawQuery("SELECT id, is_root FROM folders WHERE path = ?", arrayOf(path)).use { c ->
            if (c.moveToFirst()) {
                val id = c.getLong(0)
                if (isRoot && c.getInt(1) == 0) {
                    db.execSQL("UPDATE folders SET is_root = 1, last_scanned_at = ? WHERE id = ?", arrayOf(System.currentTimeMillis(), id))
                }
                return id
            }
        }
        val cv = ContentValues().apply {
            put("path", path)
            put("display_name", displayName.ifBlank { path })
            put("is_root", if (isRoot) 1 else 0)
            put("last_scanned_at", System.currentTimeMillis())
        }
        return db.insertOrThrow("folders", null, cv)
    }

    fun listRootFolders(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        readableDatabase.rawQuery("SELECT id, path, display_name FROM folders WHERE is_root = 1 ORDER BY id DESC", null).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("id", c.getLong(0))
                        .put("path", c.getString(1))
                        .put("display_name", c.getString(2)),
                )
            }
        }
        arr
    }

    fun removeRootFolder(folderId: Long) = synchronized(lock) {
        writableDatabase.delete("folders", "id = ?", arrayOf(folderId.toString()))
    }

    private fun extractBaseFileName(pathOrUri: String): String {
        val decoded = android.net.Uri.decode(pathOrUri)
        return decoded.substringAfterLast('/').substringAfterLast(':').trim().lowercase()
    }

    fun purgeDuplicateTracks() = synchronized(lock) {
        val db = writableDatabase
        val seenByFile = mutableMapOf<String, Long>()
        val seenByMeta = mutableMapOf<String, Long>()
        val toDelete = mutableListOf<Long>()
        val rows = mutableListOf<Triple<Long, String, Pair<Long, String>>>()

        db.rawQuery(
            "SELECT id, file_path, file_size, title, artist, duration_ms FROM tracks ORDER BY CASE WHEN file_path LIKE 'content://%' THEN 1 ELSE 0 END ASC, id ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                val id = c.getLong(0)
                val fp = c.getString(1)
                val sz = c.getLong(2)
                val title = (c.getString(3) ?: "").trim().lowercase()
                val artist = (c.getString(4) ?: "").trim().lowercase()
                val durBucket = c.getLong(5) / 2000L
                val metaKey = "$title|$artist|$durBucket"
                rows += Triple(id, fp, sz to metaKey)
            }
        }

        for ((id, fp, szAndMeta) in rows) {
            val (sz, metaKey) = szAndMeta
            val fname = extractBaseFileName(fp)
            val fileKey = if (sz > 0L && fname.isNotEmpty()) "$fname|$sz" else ""
            val dupByFile = fileKey.isNotEmpty() && seenByFile.containsKey(fileKey)
            val dupByMeta = seenByMeta.containsKey(metaKey)
            if (dupByFile || dupByMeta) {
                toDelete += id
            } else {
                if (fileKey.isNotEmpty()) seenByFile[fileKey] = id
                seenByMeta[metaKey] = id
            }
        }

        if (toDelete.isNotEmpty()) {
            val placeholders = toDelete.joinToString(",") { "?" }
            val args = toDelete.map { it.toString() }.toTypedArray()
            db.delete("tracks", "id IN ($placeholders)", args)
        }
    }

    fun upsertTrack(t: TrackData, fileSize: Long = 0, mtimeNs: Long = 0): Long = synchronized(lock) {
        val db = writableDatabase
        var existingId: Long? = null
        var existingPath: String? = null

        db.rawQuery("SELECT id, file_path FROM tracks WHERE file_path = ?", arrayOf(t.filePath)).use { c ->
            if (c.moveToFirst()) {
                existingId = c.getLong(0)
                existingPath = c.getString(1)
            }
        }

        val targetName = extractBaseFileName(t.filePath)
        if (existingId == null && fileSize > 0L && targetName.isNotEmpty()) {
            db.rawQuery(
                "SELECT id, file_path FROM tracks WHERE file_size = ? AND ABS(duration_ms - ?) <= 2500",
                arrayOf(fileSize.toString(), t.durationMs.toString()),
            ).use { c ->
                while (c.moveToNext()) {
                    val candPath = c.getString(1)
                    if (extractBaseFileName(candPath) == targetName) {
                        existingId = c.getLong(0)
                        existingPath = candPath
                        break
                    }
                }
            }
        }

        if (existingId == null) {
            db.rawQuery(
                "SELECT id, file_path FROM tracks WHERE LOWER(TRIM(title)) = ? AND LOWER(TRIM(artist)) = ? AND ABS(duration_ms - ?) <= 2000 LIMIT 1",
                arrayOf(t.title.trim().lowercase(), t.artist.trim().lowercase(), t.durationMs.toString()),
            ).use { c ->
                if (c.moveToFirst()) {
                    existingId = c.getLong(0)
                    existingPath = c.getString(1)
                }
            }
        }

        // Prefer real local filesystem path over SAF content:// URI when merging duplicates
        val keepExistingPath = existingPath != null &&
            !existingPath!!.startsWith("content://") &&
            t.filePath.startsWith("content://")

        val cv = ContentValues().apply {
            if (!keepExistingPath) {
                put("folder_id", t.folderId)
                put("file_path", t.filePath)
            }
            if (fileSize > 0L) put("file_size", fileSize)
            put("mtime_ns", mtimeNs)
            put("title", t.title)
            put("artist", t.artist)
            put("album_artist", t.albumArtist)
            put("album", t.album)
            put("genre", t.genre)
            put("track_number", t.trackNumber)
            put("disc_number", t.discNumber)
            put("year", t.year)
            put("duration_ms", t.durationMs)
            put("codec", t.codec)
            put("sample_rate", t.sampleRate)
            put("bit_depth", t.bitDepth)
            put("channels", t.channels)
            put("bitrate_kbps", t.bitrateKbps)
            put("rg_track_gain_db", t.rgTrackGainDb)
            put("rg_track_peak", t.rgTrackPeak)
            put("rg_album_gain_db", t.rgAlbumGainDb)
            put("rg_album_peak", t.rgAlbumPeak)
            put("artwork_hash", t.artworkHash)
            put("dominant_color", t.dominantColor)
            put("secondary_color", t.secondaryColor)
            put("has_embedded_lyrics", if (t.hasEmbeddedLyrics) 1 else 0)
            if (existingId == null) {
                put("added_at", System.currentTimeMillis())
            }
        }
        if (existingId != null) {
            db.update("tracks", cv, "id = ?", arrayOf(existingId.toString()))
            existingId!!
        } else {
            db.insertOrThrow("tracks", null, cv)
        }
    }

    private fun cursorToTrack(c: Cursor): TrackData = TrackData(
        id = c.getLong(c.getColumnIndexOrThrow("id")),
        folderId = c.getLong(c.getColumnIndexOrThrow("folder_id")),
        filePath = c.getString(c.getColumnIndexOrThrow("file_path")),
        title = c.getString(c.getColumnIndexOrThrow("title")),
        artist = c.getString(c.getColumnIndexOrThrow("artist")),
        albumArtist = c.getStringOrNull("album_artist"),
        album = c.getString(c.getColumnIndexOrThrow("album")),
        genre = c.getStringOrNull("genre"),
        trackNumber = c.getIntOrNull("track_number"),
        discNumber = c.getIntOrNull("disc_number"),
        year = c.getIntOrNull("year"),
        durationMs = c.getLong(c.getColumnIndexOrThrow("duration_ms")),
        codec = c.getString(c.getColumnIndexOrThrow("codec")),
        sampleRate = c.getInt(c.getColumnIndexOrThrow("sample_rate")),
        bitDepth = c.getInt(c.getColumnIndexOrThrow("bit_depth")),
        channels = c.getInt(c.getColumnIndexOrThrow("channels")),
        bitrateKbps = c.getInt(c.getColumnIndexOrThrow("bitrate_kbps")),
        rgTrackGainDb = c.getDoubleOrNull("rg_track_gain_db"),
        rgTrackPeak = c.getDoubleOrNull("rg_track_peak"),
        rgAlbumGainDb = c.getDoubleOrNull("rg_album_gain_db"),
        rgAlbumPeak = c.getDoubleOrNull("rg_album_peak"),
        rating = c.getInt(c.getColumnIndexOrThrow("rating")),
        playCount = c.getInt(c.getColumnIndexOrThrow("play_count")),
        artworkHash = c.getStringOrNull("artwork_hash"),
        dominantColor = c.getStringOrNull("dominant_color") ?: "#ff9e2c",
        secondaryColor = c.getStringOrNull("secondary_color") ?: "#38bdf8",
        hasEmbeddedLyrics = c.getInt(c.getColumnIndexOrThrow("has_embedded_lyrics")) == 1,
        lyricsOffsetMs = c.getInt(c.getColumnIndexOrThrow("lyrics_offset_ms")),
    )

    fun getTrack(id: Long): TrackData? = synchronized(lock) {
        readableDatabase.rawQuery("SELECT * FROM tracks WHERE id = ?", arrayOf(id.toString())).use { c ->
            if (c.moveToFirst()) cursorToTrack(c) else null
        }
    }

    fun getTracksByIds(ids: List<Long>): List<TrackData> = synchronized(lock) {
        if (ids.isEmpty()) return emptyList()
        val map = mutableMapOf<Long, TrackData>()
        val placeholders = ids.joinToString(",") { "?" }
        val args = ids.map { it.toString() }.toTypedArray()
        readableDatabase.rawQuery("SELECT * FROM tracks WHERE id IN ($placeholders)", args).use { c ->
            while (c.moveToNext()) {
                val t = cursorToTrack(c)
                map[t.id] = t
            }
        }
        ids.mapNotNull { map[it] }
    }

    private fun ensureExcludedTracksTable() = synchronized(lock) {
        writableDatabase.execSQL(
            """
            CREATE TABLE IF NOT EXISTS excluded_tracks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                file_path TEXT NOT NULL UNIQUE,
                size_name_sig TEXT,
                meta_sig TEXT,
                created_at INTEGER NOT NULL DEFAULT 0
            )
            """.trimIndent(),
        )
    }

    private fun buildSizeNameSig(filePathOrUri: String, fileSize: Long): String {
        val base = extractBaseFileName(filePathOrUri)
        return if (base.isNotEmpty() && fileSize > 0L) "$base|$fileSize" else ""
    }

    private fun buildMetaSig(title: String, artist: String, durationMs: Long): String {
        val t = title.trim().lowercase()
        val a = artist.trim().lowercase()
        val sec = (durationMs / 2000L)
        return if (t.isNotEmpty()) "$t|$a|$sec" else ""
    }

    fun isPathOrNameExcluded(filePath: String, fileSize: Long): Boolean = synchronized(lock) {
        val sn = buildSizeNameSig(filePath, fileSize)
        if (sn.isNotEmpty()) {
            readableDatabase.rawQuery(
                "SELECT 1 FROM excluded_tracks WHERE file_path = ? OR size_name_sig = ? LIMIT 1",
                arrayOf(filePath, sn),
            ).use { if (it.moveToFirst()) return@synchronized true }
        } else {
            readableDatabase.rawQuery(
                "SELECT 1 FROM excluded_tracks WHERE file_path = ? LIMIT 1",
                arrayOf(filePath),
            ).use { if (it.moveToFirst()) return@synchronized true }
        }
        false
    }

    fun isTrackExcluded(t: TrackData, fileSize: Long): Boolean = synchronized(lock) {
        val sn = buildSizeNameSig(t.filePath, fileSize)
        val ms = buildMetaSig(t.title, t.artist, t.durationMs)
        val conds = mutableListOf("file_path = ?")
        val args = mutableListOf(t.filePath)
        if (sn.isNotEmpty()) {
            conds += "size_name_sig = ?"
            args += sn
        }
        if (ms.isNotEmpty()) {
            conds += "meta_sig = ?"
            args += ms
        }
        readableDatabase.rawQuery(
            "SELECT 1 FROM excluded_tracks WHERE ${conds.joinToString(" OR ")} LIMIT 1",
            args.toTypedArray(),
        ).use { it.moveToFirst() }
    }

    fun unexcludePath(filePath: String, fileName: String? = null) = synchronized(lock) {
        val db = writableDatabase
        db.delete("excluded_tracks", "file_path = ?", arrayOf(filePath))
        val cleanName = (fileName ?: extractBaseFileName(filePath)).trim().lowercase()
        if (cleanName.isNotEmpty()) {
            db.delete("excluded_tracks", "size_name_sig LIKE ? OR file_path LIKE ?", arrayOf("$cleanName|%", "%/$cleanName"))
        }
    }

    fun clearExcludedTracks(): Int = synchronized(lock) {
        writableDatabase.delete("excluded_tracks", null, null)
    }

    /**
     * Removes a song ONLY from AetherAmp's SQLite library & excludes it from automatic rescans.
     * Never deletes or modifies the underlying audio file on device storage.
     */
    fun removeTrackFromLibrary(trackId: Long): TrackData? = synchronized(lock) {
        val db = writableDatabase
        var track: TrackData? = null
        var fileSize = 0L
        db.rawQuery("SELECT *, file_size FROM tracks WHERE id = ?", arrayOf(trackId.toString())).use { c ->
            if (c.moveToFirst()) {
                track = cursorToTrack(c)
                val fsIdx = c.getColumnIndex("file_size")
                if (fsIdx >= 0) fileSize = c.getLong(fsIdx)
            }
        }
        val t = track ?: return@synchronized null

        val sn = buildSizeNameSig(t.filePath, fileSize)
        val ms = buildMetaSig(t.title, t.artist, t.durationMs)
        val cv = ContentValues().apply {
            put("file_path", t.filePath)
            put("size_name_sig", sn)
            put("meta_sig", ms)
            put("created_at", System.currentTimeMillis())
        }
        db.insertWithOnConflict("excluded_tracks", null, cv, SQLiteDatabase.CONFLICT_REPLACE)

        db.delete("tracks", "id = ?", arrayOf(trackId.toString()))
        if (getState("last_track_id")?.toLongOrNull() == trackId) {
            db.delete("app_state", "key = ?", arrayOf("last_track_id"))
        }
        t
    }

    fun listTracks(
        folderId: Long? = null,
        album: String? = null,
        artist: String? = null,
        genre: String? = null,
        sortBy: String = "title",
        query: String? = null,
    ): List<TrackData> = synchronized(lock) {
        val where = mutableListOf<String>()
        val args = mutableListOf<String>()
        if (folderId != null) {
            where += "folder_id = ?"
            args += folderId.toString()
        }
        if (!album.isNullOrBlank()) {
            where += "album = ?"
            args += album
        }
        if (!artist.isNullOrBlank()) {
            where += "(artist = ? OR album_artist = ?)"
            args += artist
            args += artist
        }
        if (!genre.isNullOrBlank()) {
            where += "genre = ?"
            args += genre
        }
        if (!query.isNullOrBlank()) {
            val like = "%${query.trim()}%"
            where += "(title LIKE ? OR artist LIKE ? OR album LIKE ?)"
            args += like
            args += like
            args += like
        }
        val order = when (sortBy) {
            "recent" -> "added_at DESC, id DESC"
            "album" -> "album COLLATE NOCASE ASC, COALESCE(disc_number,1), COALESCE(track_number,0), title COLLATE NOCASE ASC"
            "artist" -> "artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, title COLLATE NOCASE ASC"
            else -> "title COLLATE NOCASE ASC, id ASC"
        }
        val sql = buildString {
            append("SELECT * FROM tracks")
            if (where.isNotEmpty()) append(" WHERE ").append(where.joinToString(" AND "))
            append(" ORDER BY ").append(order)
        }
        val out = mutableListOf<TrackData>()
        readableDatabase.rawQuery(sql, args.toTypedArray()).use { c ->
            while (c.moveToNext()) out += cursorToTrack(c)
        }
        out
    }

    fun listFoldersSummary(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        val sql = """
            SELECT f.id, f.path, f.parent_id, f.display_name, f.is_root,
                   COUNT(t.id) AS track_count,
                   MAX(t.artwork_hash) AS artwork_hash,
                   COALESCE(SUM(t.duration_ms), 0) AS total_duration_ms
            FROM folders f
            LEFT JOIN tracks t ON t.folder_id = f.id
            GROUP BY f.id
            ORDER BY f.display_name COLLATE NOCASE ASC
        """.trimIndent()
        readableDatabase.rawQuery(sql, null).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("id", c.getLong(0))
                        .put("path", c.getString(1))
                        .put("parent_id", c.getLongOrNull("parent_id") ?: JSONObject.NULL)
                        .put("display_name", c.getString(3))
                        .put("is_root", c.getInt(4))
                        .put("track_count", c.getInt(5))
                        .put("artwork_hash", c.getStringOrNull("artwork_hash") ?: JSONObject.NULL)
                        .put("total_duration_ms", c.getLong(7)),
                )
            }
        }
        arr
    }

    fun listAlbums(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        val sql = """
            SELECT album AS name,
                   MAX(COALESCE(album_artist, artist)) AS artist,
                   COUNT(*) AS track_count,
                   MAX(year) AS year,
                   MAX(codec) AS codec,
                   MAX(sample_rate) AS max_sample_rate,
                   MAX(bit_depth) AS max_bit_depth,
                   MAX(artwork_hash) AS artwork_hash,
                   MAX(dominant_color) AS dominant_color,
                   COALESCE(SUM(duration_ms), 0) AS total_duration_ms
            FROM tracks
            GROUP BY album
            ORDER BY album COLLATE NOCASE ASC
        """.trimIndent()
        readableDatabase.rawQuery(sql, null).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("name", c.getString(0))
                        .put("artist", c.getStringOrNull("artist") ?: "Unknown Artist")
                        .put("track_count", c.getInt(2))
                        .put("year", c.getIntOrNull("year") ?: JSONObject.NULL)
                        .put("codec", c.getStringOrNull("codec") ?: "AUDIO")
                        .put("max_sample_rate", c.getInt(5))
                        .put("max_bit_depth", c.getInt(6))
                        .put("artwork_hash", c.getStringOrNull("artwork_hash") ?: JSONObject.NULL)
                        .put("dominant_color", c.getStringOrNull("dominant_color") ?: "#ff9e2c")
                        .put("total_duration_ms", c.getLong(9)),
                )
            }
        }
        arr
    }

    fun listArtists(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        val sql = """
            SELECT artist AS name,
                   COUNT(*) AS track_count,
                   COUNT(DISTINCT album) AS album_count,
                   MAX(artwork_hash) AS artwork_hash
            FROM tracks
            GROUP BY artist
            ORDER BY artist COLLATE NOCASE ASC
        """.trimIndent()
        readableDatabase.rawQuery(sql, null).use { c ->
            while (c.moveToNext()) {
                arr.put(
                    JSONObject()
                        .put("name", c.getString(0))
                        .put("track_count", c.getInt(1))
                        .put("album_count", c.getInt(2))
                        .put("artwork_hash", c.getStringOrNull("artwork_hash") ?: JSONObject.NULL),
                )
            }
        }
        arr
    }

    fun listGenres(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        readableDatabase.rawQuery(
            "SELECT COALESCE(NULLIF(genre,''), 'Unknown') AS name, COUNT(*) AS track_count FROM tracks GROUP BY name ORDER BY name COLLATE NOCASE ASC",
            null,
        ).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().put("name", c.getString(0)).put("track_count", c.getInt(1)))
            }
        }
        arr
    }

    fun getWaveform(trackId: Long): List<Double>? = synchronized(lock) {
        readableDatabase.rawQuery("SELECT peaks_json FROM waveforms WHERE track_id = ?", arrayOf(trackId.toString())).use { c ->
            if (!c.moveToFirst()) return null
            val arr = JSONArray(c.getString(0))
            List(arr.length()) { arr.optDouble(it, 0.2) }
        }
    }

    fun saveWaveform(trackId: Long, peaks: List<Double>) = synchronized(lock) {
        val cv = ContentValues().apply {
            put("track_id", trackId)
            put("peaks_json", JSONArray(peaks).toString())
        }
        writableDatabase.insertWithOnConflict("waveforms", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    fun updateRating(trackId: Long, rating: Int) = synchronized(lock) {
        val clamped = rating.coerceIn(0, 5)
        writableDatabase.execSQL("UPDATE tracks SET rating = ? WHERE id = ?", arrayOf<Any>(clamped, trackId))
    }

    fun incrementPlayCount(trackId: Long) = synchronized(lock) {
        writableDatabase.execSQL(
            "UPDATE tracks SET play_count = play_count + 1, last_played_at = ? WHERE id = ?",
            arrayOf<Any>(System.currentTimeMillis(), trackId),
        )
    }

    fun setLyricsOffset(trackId: Long, offsetMs: Int) = synchronized(lock) {
        val clamped = offsetMs.coerceIn(-10000, 10000)
        writableDatabase.execSQL("UPDATE tracks SET lyrics_offset_ms = ? WHERE id = ?", arrayOf<Any>(clamped, trackId))
    }

    fun listEqPresets(): List<EqPresetData> = synchronized(lock) {
        val list = mutableListOf<EqPresetData>()
        readableDatabase.rawQuery("SELECT * FROM eq_presets ORDER BY is_builtin DESC, name COLLATE NOCASE ASC", null).use { c ->
            while (c.moveToNext()) {
                val arr = JSONArray(c.getString(c.getColumnIndexOrThrow("bands_json")))
                val bands = List(arr.length()) { EqBandData.fromJson(arr.getJSONObject(it)) }
                list += EqPresetData(
                    id = c.getLong(c.getColumnIndexOrThrow("id")),
                    name = c.getString(c.getColumnIndexOrThrow("name")),
                    isBuiltin = c.getInt(c.getColumnIndexOrThrow("is_builtin")) == 1,
                    mode = c.getString(c.getColumnIndexOrThrow("mode")),
                    preampDb = c.getDouble(c.getColumnIndexOrThrow("preamp_db")),
                    bassKnob = c.getDouble(c.getColumnIndexOrThrow("bass_knob")),
                    trebleKnob = c.getDouble(c.getColumnIndexOrThrow("treble_knob")),
                    stereoExpand = c.getDouble(c.getColumnIndexOrThrow("stereo_expand")),
                    limiterEnabled = c.getInt(c.getColumnIndexOrThrow("limiter_enabled")) == 1,
                    bands = bands,
                )
            }
        }
        list
    }

    fun saveEqPreset(preset: EqPresetData): EqPresetData = synchronized(lock) {
        val bandsArr = JSONArray().apply { preset.bands.forEach { put(it.toJson()) } }
        val cv = ContentValues().apply {
            put("name", preset.name)
            put("is_builtin", if (preset.isBuiltin) 1 else 0)
            put("mode", preset.mode)
            put("preamp_db", preset.preampDb)
            put("bass_knob", preset.bassKnob)
            put("treble_knob", preset.trebleKnob)
            put("stereo_expand", preset.stereoExpand)
            put("limiter_enabled", if (preset.limiterEnabled) 1 else 0)
            put("bands_json", bandsArr.toString())
        }
        writableDatabase.insertWithOnConflict("eq_presets", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        listEqPresets().firstOrNull { it.name == preset.name } ?: preset
    }

    fun deleteEqPreset(name: String) = synchronized(lock) {
        writableDatabase.delete("eq_presets", "name = ? AND is_builtin = 0", arrayOf(name))
    }

    fun listPlaylists(): JSONArray = synchronized(lock) {
        val arr = JSONArray()
        val sql = """
            SELECT p.id, p.name, COUNT(pt.track_id) AS track_count
            FROM playlists p
            LEFT JOIN playlist_tracks pt ON pt.playlist_id = p.id
            GROUP BY p.id
            ORDER BY p.name COLLATE NOCASE ASC
        """.trimIndent()
        readableDatabase.rawQuery(sql, null).use { c ->
            while (c.moveToNext()) {
                arr.put(JSONObject().put("id", c.getLong(0)).put("name", c.getString(1)).put("track_count", c.getInt(2)))
            }
        }
        arr
    }

    fun createPlaylist(name: String): JSONObject = synchronized(lock) {
        val cv = ContentValues().apply {
            put("name", name.trim())
            put("created_at", System.currentTimeMillis())
        }
        val id = writableDatabase.insertWithOnConflict("playlists", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
        readableDatabase.rawQuery("SELECT id, name FROM playlists WHERE name = ?", arrayOf(name.trim())).use { c ->
            if (c.moveToFirst()) {
                return JSONObject().put("id", c.getLong(0)).put("name", c.getString(1)).put("track_count", 0)
            }
        }
        JSONObject().put("id", id).put("name", name.trim()).put("track_count", 0)
    }

    fun getPlaylistTracks(playlistId: Long): List<TrackData> = synchronized(lock) {
        val out = mutableListOf<TrackData>()
        readableDatabase.rawQuery(
            """
            SELECT t.* FROM playlist_tracks pt
            JOIN tracks t ON t.id = pt.track_id
            WHERE pt.playlist_id = ?
            ORDER BY pt.position ASC
            """.trimIndent(),
            arrayOf(playlistId.toString()),
        ).use { c ->
            while (c.moveToNext()) out += cursorToTrack(c)
        }
        out
    }

    fun addToPlaylist(playlistId: Long, trackId: Long) = synchronized(lock) {
        val nextPos = readableDatabase.rawQuery(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_tracks WHERE playlist_id = ?",
            arrayOf(playlistId.toString()),
        ).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
        val cv = ContentValues().apply {
            put("playlist_id", playlistId)
            put("position", nextPos)
            put("track_id", trackId)
        }
        writableDatabase.insertWithOnConflict("playlist_tracks", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
    }

    fun getState(key: String): String? = synchronized(lock) {
        readableDatabase.rawQuery("SELECT value FROM app_state WHERE key = ?", arrayOf(key)).use { c ->
            if (c.moveToFirst()) c.getString(0) else null
        }
    }

    fun setState(key: String, value: String) = synchronized(lock) {
        val cv = ContentValues().apply {
            put("key", key)
            put("value", value)
        }
        writableDatabase.insertWithOnConflict("app_state", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun Cursor.getStringOrNull(col: String): String? {
        val i = getColumnIndex(col)
        return if (i < 0 || isNull(i)) null else getString(i)
    }

    private fun Cursor.getIntOrNull(col: String): Int? {
        val i = getColumnIndex(col)
        return if (i < 0 || isNull(i)) null else getInt(i)
    }

    private fun Cursor.getLongOrNull(col: String): Long? {
        val i = getColumnIndex(col)
        return if (i < 0 || isNull(i)) null else getLong(i)
    }

    private fun Cursor.getDoubleOrNull(col: String): Double? {
        val i = getColumnIndex(col)
        return if (i < 0 || isNull(i)) null else getDouble(i)
    }
}
