package com.pawar.aetheramp

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.pawar.aetheramp.bridge.AetherWebBridge
import com.pawar.aetheramp.data.LibraryDatabase
import com.pawar.aetheramp.media.AndroidLibraryScanner
import com.pawar.aetheramp.media.AudioMetadataExtractor
import com.pawar.aetheramp.service.AetherPlaybackService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import java.io.FileInputStream
import java.net.URLConnection

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var bridge: AetherWebBridge
    private lateinit var extractor: AudioMetadataExtractor

    private var pendingFolderCallback: ((Uri?) -> Unit)? = null
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var initialMediaScanned = false

    private val folderPickerLauncher =
        registerForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri: Uri? ->
            uri?.let {
                try {
                    contentResolver.takePersistableUriPermission(
                        it,
                        Intent.FLAG_GRANT_READ_URI_PERMISSION,
                    )
                } catch (_: Exception) {
                }
            }
            pendingFolderCallback?.invoke(uri)
            pendingFolderCallback = null
        }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = fileChooserCallback
            fileChooserCallback = null
            if (cb == null) return@registerForActivityResult
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            cb.onReceiveValue(uris)
        }

    private val permissionsLauncher =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { results ->
            val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                Manifest.permission.READ_MEDIA_AUDIO
            } else {
                Manifest.permission.READ_EXTERNAL_STORAGE
            }
            if (results[audioPerm] == true || hasAudioPermission()) {
                scanDeviceAudioInBackground()
            }
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
                results[Manifest.permission.POST_NOTIFICATIONS] == true
            ) {
                AetherPlaybackService.instance?.setAppInUse(true)
                AetherPlaybackService.instance?.triggerNotificationRefresh()
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        WindowCompat.setDecorFitsSystemWindows(window, false)
        window.statusBarColor = Color.parseColor("#0C0D11")
        window.navigationBarColor = Color.parseColor("#0C0D11")

        extractor = AudioMetadataExtractor(this)
        AetherPlaybackService.ensureStarted(this, appInUse = true)

        val rootContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.parseColor("#0C0D11"))
        }

        val insetsController = WindowInsetsControllerCompat(window, rootContainer)
        insetsController.isAppearanceLightStatusBars = false
        insetsController.isAppearanceLightNavigationBars = false

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0C0D11"))
            overScrollMode = WebView.OVER_SCROLL_NEVER
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                allowFileAccess = false
                allowContentAccess = true
                mediaPlaybackRequiresUserGesture = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            }
        }

        rootContainer.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT,
            ),
        )

        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        bridge = AetherWebBridge(
            context = this,
            webView = webView,
            onPickFolderRequested = { cb ->
                pendingFolderCallback = cb
                folderPickerLauncher.launch(null)
            },
            onRequestPermissionsRequested = {
                requestNeededPermissions(force = true)
            },
        )

        webView.addJavascriptInterface(bridge, "AetherAndroid")

        AetherPlaybackService.telemetryListener = { tel ->
            bridge.pushTelemetry(tel.toJson().toString())
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?,
            ): WebResourceResponse? {
                val url = request?.url ?: return null
                if (url.host != "appassets.androidplatform.net") return null
                val rawPath = url.path ?: "/"

                // Serve cached album artwork directly from Android internal filesDir
                if (rawPath.startsWith("/api/artwork/")) {
                    val hash = rawPath.removePrefix("/api/artwork/").substringBefore("?")
                    val artFile = extractor.getArtworkFile(hash)
                    if (artFile != null && artFile.isFile) {
                        return WebResourceResponse(
                            "image/jpeg",
                            null,
                            200,
                            "OK",
                            mapOf("Access-Control-Allow-Origin" to "*"),
                            FileInputStream(artFile),
                        )
                    }
                    return WebResourceResponse("text/plain", "utf-8", 404, "Not Found", emptyMap(), "".byteInputStream())
                }

                val assetRel = rawPath.trimStart('/').ifEmpty { "index.html" }
                return tryOpenAsset("www/$assetRel")
                    ?: if (!assetRel.contains('.')) tryOpenAsset("www/index.html") else null
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                if (hasAudioPermission() && !initialMediaScanned) {
                    scanDeviceAudioInBackground()
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>?,
                fileChooserParams: FileChooserParams?,
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback
                val intent = fileChooserParams?.createIntent() ?: Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                return try {
                    fileChooserLauncher.launch(intent)
                    true
                } catch (_: Exception) {
                    fileChooserCallback = null
                    false
                }
            }
        }

        setContentView(rootContainer)
        webView.loadUrl("https://appassets.androidplatform.net/index.html")

        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    webView.evaluateJavascript("window.__aetherHandleBack ? window.__aetherHandleBack() : false;") { res ->
                        if (res != "true") {
                            moveTaskToBack(true)
                        }
                    }
                }
            },
        )

        requestNeededPermissions(force = false)
    }

    private fun tryOpenAsset(assetPath: String): WebResourceResponse? {
        return try {
            val stream = assets.open(assetPath)
            val mime = when {
                assetPath.endsWith(".html") -> "text/html"
                assetPath.endsWith(".js") || assetPath.endsWith(".mjs") -> "application/javascript"
                assetPath.endsWith(".css") -> "text/css"
                assetPath.endsWith(".woff2") -> "font/woff2"
                assetPath.endsWith(".svg") -> "image/svg+xml"
                assetPath.endsWith(".png") -> "image/png"
                assetPath.endsWith(".jpg") || assetPath.endsWith(".jpeg") -> "image/jpeg"
                assetPath.endsWith(".json") -> "application/json"
                else -> URLConnection.guessContentTypeFromName(assetPath) ?: "application/octet-stream"
            }
            WebResourceResponse(
                mime,
                if (mime.startsWith("text/") || mime == "application/javascript") "utf-8" else null,
                200,
                "OK",
                mapOf("Access-Control-Allow-Origin" to "*", "Cache-Control" to "no-cache"),
                stream,
            )
        } catch (_: Exception) {
            null
        }
    }

    private fun hasAudioPermission(): Boolean {
        val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_AUDIO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
        return ContextCompat.checkSelfPermission(this, audioPerm) == PackageManager.PERMISSION_GRANTED
    }

    private fun requestNeededPermissions(force: Boolean) {
        val prefs = getPreferences(MODE_PRIVATE)
        val needed = mutableListOf<String>()
        val audioPerm = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            Manifest.permission.READ_MEDIA_AUDIO
        } else {
            Manifest.permission.READ_EXTERNAL_STORAGE
        }
        val audioMissing = ContextCompat.checkSelfPermission(this, audioPerm) != PackageManager.PERMISSION_GRANTED
        if (audioMissing && (force || !prefs.getBoolean("asked_perms", false))) {
            needed += audioPerm
            prefs.edit().putBoolean("asked_perms", true).apply()
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val notifMissing = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            if (notifMissing && (force || !prefs.getBoolean("asked_notif_v3", false))) {
                needed += Manifest.permission.POST_NOTIFICATIONS
                prefs.edit().putBoolean("asked_notif_v3", true).apply()
            }
        }
        if (needed.isNotEmpty()) {
            permissionsLauncher.launch(needed.toTypedArray())
        }
        if (hasAudioPermission() && !initialMediaScanned) {
            scanDeviceAudioInBackground()
        }
    }

    override fun onStart() {
        super.onStart()
        AetherPlaybackService.ensureStarted(this, appInUse = true)
        AetherPlaybackService.instance?.setAppInUse(true)
    }

    private fun scanDeviceAudioInBackground() {
        initialMediaScanned = true
        lifecycleScope.launch(Dispatchers.IO) {
            val db = LibraryDatabase.getInstance(applicationContext)
            val scanner = AndroidLibraryScanner(applicationContext, db, extractor)
            scanner.scanMediaStore()
            AetherPlaybackService.instance?.syncLibraryReady()
            bridge.notifyLibraryChanged()
        }
    }

    override fun onDestroy() {
        if (isFinishing) {
            AetherPlaybackService.telemetryListener = null
            AetherPlaybackService.instance?.setAppInUse(false)
        }
        super.onDestroy()
    }
}
