from __future__ import annotations

import argparse
import socket
import sys
import threading
import time
import webbrowser
from pathlib import Path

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
    parser = argparse.ArgumentParser(description="AetherAmp — Local Poweramp-Grade Audiophile Music Player")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (e.g., 127.0.0.1 local or 0.0.0.0 LAN for phone access)")
    parser.add_argument("--port", type=int, default=8765, help="Local port for audio engine & UI")
    parser.add_argument("--browser", action="store_true", help="Open in default web browser instead of native WebView2 window")
    parser.add_argument("--headless", action="store_true", help="Run audio server without opening a window")
    args = parser.parse_args()

    port = _find_free_port(args.port)
    url = f"http://{'127.0.0.1' if args.host == '0.0.0.0' else args.host}:{port}"

    config = uvicorn.Config(app, host=args.host, port=port, log_level="warning")
    server = uvicorn.Server(config)
    srv_thread = threading.Thread(target=server.run, daemon=True)
    srv_thread.start()

    if not _wait_ready(port):
        print("Failed to start AetherAmp audio engine.", file=sys.stderr)
        sys.exit(1)

    print(f"AetherAmp running locally at {url}")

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
                "AetherAmp",
                url,
                width=1140,
                height=780,
                min_size=(400, 660),
                background_color="#0C0D11",
            )
            webview.start()
            server.should_exit = True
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
