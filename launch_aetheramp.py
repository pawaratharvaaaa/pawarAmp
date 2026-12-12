from __future__ import annotations

import argparse
import multiprocessing
import os
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path


def _ensure_stdio() -> None:
    """In windowed PyInstaller EXEs, sys.stdout/stderr are None; bind safely before third-party imports."""
    if sys.stdout is None or sys.stderr is None:
        try:
            exe_data = Path(sys.executable).resolve().parent / "data"
            if exe_data.is_dir():
                base = exe_data
            else:
                local_base = Path(os.environ.get("LOCALAPPDATA", str(Path.home())))
                pawar_dir = local_base / "PawarAmp" / "data"
                legacy_dir = local_base / "AetherAmp" / "data"
                base = legacy_dir if (legacy_dir.is_dir() and not pawar_dir.is_dir()) else pawar_dir
            base.mkdir(parents=True, exist_ok=True)
            fh = open(base / "pawaramp.log", "a", encoding="utf-8", buffering=1)
        except Exception:
            fh = open(os.devnull, "w", encoding="utf-8")
        if sys.stdout is None:
            sys.stdout = fh
        if sys.stderr is None:
            sys.stderr = fh


multiprocessing.freeze_support()
_ensure_stdio()
os.environ.setdefault("PAWARAMP_ENABLE_WIN_NOTIFY", "1")

import uvicorn

from backend.server import app


def _find_free_port(preferred: int = 8765) -> int:
    for port in range(preferred, preferred + 40):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_ready(port: int, timeout: float = 12.0) -> bool:
    deadline = time.time() + timeout
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                return True
        time.sleep(0.1)
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="PawarAmp — Local Poweramp-Grade Audiophile Music Player")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (e.g., 127.0.0.1 local or 0.0.0.0 LAN for phone access)")
    parser.add_argument("--port", type=int, default=8765, help="Local port for audio engine & UI")
    parser.add_argument("--browser", action="store_true", help="Open in default web browser instead of native WebView2 window")
    parser.add_argument("--headless", action="store_true", help="Run audio server without opening a window")
    args = parser.parse_args()

    port = _find_free_port(args.port)
    url = f"http://{'127.0.0.1' if args.host == '0.0.0.0' else args.host}:{port}"

    config = uvicorn.Config(app, host=args.host, port=port, log_level="warning", log_config=None)
    server = uvicorn.Server(config)
    srv_thread = threading.Thread(target=server.run, daemon=True)
    srv_thread.start()

    if not _wait_ready(port):
        print("Failed to start PawarAmp audio engine.", file=sys.stderr)
        sys.exit(1)

    print(f"PawarAmp running locally at {url}")

    if args.headless:
        try:
            while srv_thread.is_alive():
                time.sleep(0.5)
        except KeyboardInterrupt:
            server.should_exit = True
        return

    if not args.browser:
        try:
            import webview

            window = webview.create_window(
                "PawarAmp",
                url,
                width=1140,
                height=780,
                min_size=(400, 660),
                background_color="#0C0D11",
            )
            webview.start()
            server.should_exit = True
            srv_thread.join(timeout=2.0)
            return
        except Exception as exc:
            print(f"WebView2 window unavailable ({exc}); opening default browser at {url}...")

    webbrowser.open(url)
    try:
        while srv_thread.is_alive():
            time.sleep(0.5)
    except KeyboardInterrupt:
        server.should_exit = True


if __name__ == "__main__":
    main()
