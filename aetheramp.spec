# -*- mode: python ; coding: utf-8 -*-

from PyInstaller.utils.hooks import collect_all

datas = [("frontend/dist", "frontend/dist"), ("assets/aetheramp.ico", "assets")]
binaries = []
hiddenimports = [
    "backend",
    "backend.audio_engine",
    "backend.database",
    "backend.decoders",
    "backend.dsp",
    "backend.library",
    "backend.lyrics",
    "backend.models",
    "backend.server",
    "backend.win_notify",
    "uvicorn.logging",
    "uvicorn.loops",
    "uvicorn.loops.auto",
    "uvicorn.loops.asyncio",
    "uvicorn.protocols",
    "uvicorn.protocols.http",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.http.h11_impl",
    "uvicorn.protocols.http.httptools_impl",
    "uvicorn.protocols.websockets",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.protocols.websockets.websockets_impl",
    "uvicorn.protocols.websockets.wsproto_impl",
    "uvicorn.lifespan",
    "uvicorn.lifespan.on",
    "uvicorn.lifespan.off",
    "websockets",
    "websockets.legacy",
    "websockets.legacy.server",
    "multipart",
    "python_multipart",
    "tkinter",
    "tkinter.filedialog",
    "mutagen",
    "mutagen.flac",
    "mutagen.id3",
    "mutagen.mp3",
    "mutagen.mp4",
    "mutagen.oggopus",
    "mutagen.oggvorbis",
    "mutagen.wave",
    "mutagen.aiff",
    "mutagen.wavpack",
    "sounddevice",
    "_sounddevice",
    "soundfile",
    "_soundfile",
    "scipy.signal",
    "scipy._lib.messagestream",
    "clr",
    "webview.platforms.edgechromium",
    "webview.platforms.winforms",
]

for pkg in ("webview", "pythonnet", "clr_loader", "_sounddevice_data", "_soundfile_data", "av"):
    d, b, h = collect_all(pkg)
    datas += d
    binaries += b
    hiddenimports += h

a = Analysis(
    ["launch_aetheramp.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[
        "pytest",
        "_pytest",
        "pip",
        "setuptools",
        "wheel",
        "watchfiles",
        "pygments",
        "Pygments",
        "matplotlib",
        "IPython",
        "tkinter.test",
        "scipy.datasets",
    ],
    noarchive=False,
    optimize=0,
)

# Trim test suites and unused heavy codecs/solvers to keep standalone .exe fast & under GitHub 100MB limit
a.datas = [
    entry
    for entry in a.datas
    if "/tests/" not in entry[0].replace("\\", "/")
    and not entry[0].replace("\\", "/").endswith(".pyi")
]

a.binaries = [
    entry
    for entry in a.binaries
    if not any(
        bad in entry[0].replace("\\", "/").lower()
        for bad in (
            "pil/_avif",
            "libportaudio32bit",
            "libportaudioarm64",
            "libportaudio.dylib",
        )
    )
]

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="PawarAmp",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=True,
    upx_exclude=[],
    runtime_tmpdir=None,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
    icon="assets/aetheramp.ico",
)
