package com.pawar.aetheramp.media

import android.content.ContentUris
import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import androidx.documentfile.provider.DocumentFile
import com.pawar.aetheramp.data.LibraryDatabase
import org.json.JSONObject
import java.io.File
import java.util.Locale

class AndroidLibraryScanner(
    private val context: Context,
    private val db: LibraryDatabase,
    private val extractor: AudioMetadataExtractor,
) {
    companion object {
        private val scanLock = Any()
    }

    private val supportedExt = setOf("flac", "mp3", "m4a", "aac", "wav", "ogg", "opus", "alac", "aiff", "wv", "dsf")

    fun scanMediaStore(): JSONObject = synchronized(scanLock) {
        var added = 0
        var scanned = 0
        val cols = mutableListOf(
            MediaStore.Audio.Media._ID,
            MediaStore.Audio.Media.DISPLAY_NAME,
            MediaStore.Audio.Media.TITLE,
            MediaStore.Audio.Media.DURATION,
            MediaStore.Audio.Media.DATA,
            MediaStore.Audio.Media.SIZE,
            MediaStore.Audio.Media.DATE_MODIFIED,
            MediaStore.Audio.Media.IS_MUSIC,
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            cols += MediaStore.Audio.Media.IS_PENDING
        }

        try {
            val selection = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                "${MediaStore.Audio.Media.IS_PENDING} = 0"
            } else {
                null
            }
            context.contentResolver.query(
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
                cols.toTypedArray(),
                selection,
                null,
                "${MediaStore.Audio.Media.TITLE} COLLATE NOCASE ASC",
            )?.use { cursor ->
                val idCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media._ID)
                val nameCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DISPLAY_NAME)
                val titleCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.TITLE)
                val durCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DURATION)
                val dataCol = cursor.getColumnIndex(MediaStore.Audio.Media.DATA)
                val sizeCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.SIZE)
                val modCol = cursor.getColumnIndexOrThrow(MediaStore.Audio.Media.DATE_MODIFIED)
                val isMusicCol = cursor.getColumnIndex(MediaStore.Audio.Media.IS_MUSIC)

                while (cursor.moveToNext()) {
                    val dur = cursor.getLong(durCol)
                    val isMusic = if (isMusicCol >= 0) cursor.getInt(isMusicCol) == 1 else true
                    if (!isMusic && dur < 15_000L) continue
                    if (dur in 1..2999L) continue

                    val dispName = cursor.getString(nameCol) ?: cursor.getString(titleCol) ?: "Unknown Track"
                    val ext = dispName.substringAfterLast('.', "").lowercase(Locale.ROOT)
                    if (ext.isNotEmpty() && ext !in supportedExt && dur < 5_000L) continue

                    val rawDataPath = if (dataCol >= 0) cursor.getString(dataCol) else null
                    val contentUri = ContentUris.withAppendedId(MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, cursor.getLong(idCol)).toString()
                    val usableFile = rawDataPath?.takeIf { File(it).let { f -> f.isFile && f.canRead() } }
                    val filePathOrUri = usableFile ?: contentUri
                    val fileSize = cursor.getLong(sizeCol)

                    if (db.isPathOrNameExcluded(filePathOrUri, fileSize)) continue

                    val parentFile = usableFile?.let { File(it).parentFile }
                    val folderPath = parentFile?.absolutePath ?: "device://media-store"
                    val folderName = parentFile?.name ?: "Phone Music"
                    val folderId = db.getOrCreateFolder(folderPath, folderName, isRoot = false)

                    val track = extractor.inspectTrack(filePathOrUri, folderId, dispName)
                    val fixedTrack = if (track.durationMs <= 0L && dur > 0L) track.copy(durationMs = dur) else track
                    if (db.isTrackExcluded(fixedTrack, fileSize)) continue
                    db.upsertTrack(
                        fixedTrack,
                        fileSize = fileSize,
                        mtimeNs = cursor.getLong(modCol) * 1_000_000_000L,
                    )
                    scanned++
                    added++
                }
            }
        } catch (_: Exception) {
        }

        // Also ensure any imported files inside app filesDir are scanned
        val impDir = File(context.filesDir, "imported_tracks")
        if (impDir.isDirectory) {
            val res = scanLocalDirectory(impDir, isRoot = false)
            added += res.optInt("scanned_tracks", 0)
        }

        db.purgeDuplicateTracks()
        JSONObject().put("scanned_tracks", scanned).put("imported_or_found", added)
    }

    fun scanLocalDirectory(dir: File, isRoot: Boolean = true): JSONObject = synchronized(scanLock) {
        if (!dir.isDirectory) return JSONObject().put("scanned_tracks", 0)
        val rootFolderId = db.getOrCreateFolder(dir.absolutePath, dir.name.ifBlank { "Music" }, isRoot = isRoot)
        var scanned = 0
        dir.walkTopDown().forEach { file ->
            if (file.isFile) {
                val ext = file.extension.lowercase(Locale.ROOT)
                if (ext in supportedExt) {
                    val fileSize = file.length()
                    if (!db.isPathOrNameExcluded(file.absolutePath, fileSize)) {
                        val parent = file.parentFile ?: dir
                        val fId = if (parent.absolutePath == dir.absolutePath) {
                            rootFolderId
                        } else {
                            db.getOrCreateFolder(parent.absolutePath, parent.name, isRoot = false)
                        }
                        val track = extractor.inspectTrack(file.absolutePath, fId, file.name)
                        if (!db.isTrackExcluded(track, fileSize)) {
                            db.upsertTrack(track, fileSize, file.lastModified() * 1_000_000L)
                            scanned++
                        }
                    }
                }
            }
        }
        return JSONObject().put("scanned_tracks", scanned).put("folder_id", rootFolderId)
    }

    fun scanDocumentTree(treeUri: Uri): JSONObject = synchronized(scanLock) {
        val docRoot = DocumentFile.fromTreeUri(context, treeUri)
            ?: return JSONObject().put("scanned_tracks", 0)
        val rootName = docRoot.name ?: "Selected Folder"
        val rootFolderId = db.getOrCreateFolder(treeUri.toString(), rootName, isRoot = true)
        var count = 0
        val lyricsCacheDir = File(context.filesDir, "imported_tracks").apply { mkdirs() }

        fun walk(dir: DocumentFile) {
            for (child in dir.listFiles()) {
                if (child.isDirectory) {
                    walk(child)
                } else if (child.isFile) {
                    val name = child.name ?: continue
                    val ext = name.substringAfterLast('.', "").lowercase(Locale.ROOT)
                    if (ext in supportedExt) {
                        val childLen = child.length()
                        if (!db.isPathOrNameExcluded(child.uri.toString(), childLen)) {
                            val track = extractor.inspectTrack(child.uri.toString(), rootFolderId, name)
                            if (!db.isTrackExcluded(track, childLen)) {
                                db.upsertTrack(track, childLen, child.lastModified() * 1_000_000L)
                                count++
                            }
                        }
                    } else if (ext == "lrc" || ext == "elrc" || ext == "txt") {
                        // Cache sidecar lyric file locally so offline lyrics lookup matches SAF folders cleanly
                        try {
                            context.contentResolver.openInputStream(child.uri)?.use { inp ->
                                File(lyricsCacheDir, name).outputStream().use { out -> inp.copyTo(out) }
                            }
                        } catch (_: Exception) {
                        }
                    }
                }
            }
        }

        walk(docRoot)
        return JSONObject().put("scanned_tracks", count).put("folder_id", rootFolderId).put("display_name", rootName)
    }

    fun rescanAllRoots(): JSONObject {
        val roots = db.listRootFolders()
        var total = 0
        for (i in 0 until roots.length()) {
            val obj = roots.getJSONObject(i)
            val p = obj.getString("path")
            total += if (p.startsWith("content://")) {
                scanDocumentTree(Uri.parse(p)).optInt("scanned_tracks", 0)
            } else {
                scanLocalDirectory(File(p), isRoot = true).optInt("scanned_tracks", 0)
            }
        }
        total += scanMediaStore().optInt("scanned_tracks", 0)
        return JSONObject().put("roots", roots.length() + 1).put("scanned_tracks", total)
    }
}
