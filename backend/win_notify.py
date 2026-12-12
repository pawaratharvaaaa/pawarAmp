from __future__ import annotations

import base64
import html
import json
import os
import subprocess
import sys
import threading
from pathlib import Path
from typing import Any, Optional

AUMID = "PawarAmp.Desktop"
CREATE_NO_WINDOW = 0x08000000


def _format_ms(ms: int) -> str:
    sec = max(0, int(ms // 1000))
    m, s = divmod(sec, 60)
    h, m = divmod(m, 60)
    if h > 0:
        return f"{h}:{m:02d}:{s:02d}"
    return f"{m:02d}:{s:02d}"


def _build_ps_worker_script(icon_path: str) -> str:
    safe_ico = icon_path.replace('"', '""')
    return f"""
[Console]::InputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = "SilentlyContinue"
$regPath = "HKCU:\\Software\\Classes\\AppUserModelId\\{AUMID}"
New-Item -Path $regPath -Force | Out-Null
New-ItemProperty -Path $regPath -Name "DisplayName" -Value "PawarAmp" -PropertyType String -Force | Out-Null
if (Test-Path "{safe_ico}") {{
    New-ItemProperty -Path $regPath -Name "IconUri" -Value "{safe_ico}" -PropertyType String -Force | Out-Null
}}
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] | Out-Null
$notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier("{AUMID}")
while ($true) {{
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) {{ break }}
    if ([string]::IsNullOrWhiteSpace($line)) {{ continue }}
    try {{
        $msg = $line | ConvertFrom-Json
        if ($msg.cmd -eq "clear") {{
            [Windows.UI.Notifications.ToastNotificationManager]::History.Remove("nowplaying", "pawaramp", "{AUMID}")
            continue
        }}
        $xml = New-Object Windows.Data.Xml.Dom.XmlDocument
        $xml.LoadXml($msg.xml)
        $toast = [Windows.UI.Notifications.ToastNotification]::new($xml)
        $toast.Tag = "nowplaying"
        $toast.Group = "pawaramp"
        $notifier.Show($toast)
    }} catch {{}}
}}
"""


class WindowsToastNotifier:
    """Non-blocking Windows 10/11 WinRT Toast notifier with artwork and song progress bar."""

    def __init__(self, icon_path: Path, artwork_dir: Path) -> None:
        self.icon_path = icon_path
        self.artwork_dir = artwork_dir
        self.available = sys.platform == "win32"
        self.enabled = True
        self._lock = threading.Lock()
        self._cond = threading.Condition(self._lock)
        self._pending: Optional[dict[str, Any]] = None
        self._stop = False
        self._last_sig: Optional[tuple[Optional[int], str]] = None
        self._proc: Optional[subprocess.Popen[bytes]] = None
        self._thread: Optional[threading.Thread] = None

    def start(self) -> None:
        if not self.available or os.environ.get("PAWARAMP_ENABLE_WIN_NOTIFY") != "1":
            return
        with self._lock:
            if self._thread is not None and self._thread.is_alive():
                return
            self._stop = False
            self._thread = threading.Thread(target=self._worker_loop, name="PawarAmp-WinNotify", daemon=True)
            self._thread.start()

    def set_enabled(self, enabled: bool) -> None:
        with self._lock:
            self.enabled = bool(enabled)
            if not self.enabled:
                self._pending = {"cmd": "clear"}
                self._cond.notify_all()

    def notify_from_telemetry(
        self,
        track_id: Optional[int],
        state: str,
        position_ms: int,
        duration_ms: int,
        track_info: Optional[dict[str, Any]],
        force: bool = False,
    ) -> None:
        if not self.available:
            return
        if not force and os.environ.get("PAWARAMP_ENABLE_WIN_NOTIFY") != "1":
            return
        if not self.enabled and not force:
            return

        if track_info is None or track_id is None or state == "stopped":
            if force:
                self._enqueue_toast(
                    title="PawarAmp",
                    subtitle="Notifications active — pick a track to play",
                    album="Offline Audiophile Player",
                    artwork_file=None,
                    pos_ms=0,
                    dur_ms=0,
                    status_label="Ready",
                )
            return

        sig = (track_id, state)
        with self._lock:
            if not force and sig == self._last_sig:
                return
            self._last_sig = sig

        art_hash = str(track_info.get("artwork_hash") or "").strip()
        art_file = self.artwork_dir / f"{art_hash}.jpg" if art_hash else None
        art_str = str(art_file.resolve()) if (art_file and art_file.is_file()) else None
        status_label = "Now Playing" if state == "playing" else "Paused"

        self._enqueue_toast(
            title=str(track_info.get("title") or "PawarAmp"),
            subtitle=str(track_info.get("artist") or "Unknown Artist"),
            album=str(track_info.get("album") or ""),
            artwork_file=art_str,
            pos_ms=max(0, int(position_ms or 0)),
            dur_ms=max(0, int(duration_ms or track_info.get("duration_ms") or 0)),
            status_label=status_label,
        )

    def _enqueue_toast(
        self,
        title: str,
        subtitle: str,
        album: str,
        artwork_file: Optional[str],
        pos_ms: int,
        dur_ms: int,
        status_label: str,
    ) -> None:
        self.start()
        img_path = artwork_file or (str(self.icon_path.resolve()) if self.icon_path.is_file() else "")
        ratio = max(0.0, min(1.0, pos_ms / dur_ms)) if dur_ms > 0 else 0.0
        time_text = f"{_format_ms(pos_ms)} / {_format_ms(dur_ms)}" if dur_ms > 0 else status_label

        img_node = (
            f'<image placement="appLogoOverride" hint-crop="none" src="{html.escape(img_path, quote=True)}"/>'
            if img_path
            else ""
        )
        progress_node = (
            f'<progress title="{html.escape(album or "PawarAmp", quote=True)}" '
            f'value="{ratio:.2f}" '
            f'valueStringOverride="{html.escape(time_text, quote=True)}" '
            f'status="{html.escape(status_label, quote=True)}"/>'
        )
        xml = (
            "<toast>"
            "<visual><binding template=\"ToastGeneric\">"
            f"{img_node}"
            f"<text>{html.escape(title)}</text>"
            f"<text>{html.escape(subtitle)}</text>"
            f"{progress_node}"
            "</binding></visual>"
            "<audio silent=\"true\"/>"
            "</toast>"
        )

        with self._lock:
            self._pending = {"cmd": "show", "xml": xml}
            if self._thread is None or not self._thread.is_alive():
                self._stop = False
                self._thread = threading.Thread(target=self._worker_loop, name="PawarAmp-WinNotify", daemon=True)
                self._thread.start()
            self._cond.notify_all()

    def _ensure_worker_proc(self) -> Optional[subprocess.Popen[bytes]]:
        if self._proc is not None and self._proc.poll() is None:
            return self._proc
        ico = str(self.icon_path.resolve()) if self.icon_path.is_file() else ""
        script = _build_ps_worker_script(ico)
        enc = base64.b64encode(script.encode("utf-16le")).decode("ascii")
        try:
            self._proc = subprocess.Popen(
                [
                    "powershell",
                    "-NoProfile",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-EncodedCommand",
                    enc,
                ],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=CREATE_NO_WINDOW,
            )
            return self._proc
        except Exception:
            self._proc = None
            return None

    def _worker_loop(self) -> None:
        while True:
            with self._lock:
                while not self._stop and self._pending is None:
                    self._cond.wait(timeout=5.0)
                if self._stop:
                    break
                item = self._pending
                self._pending = None
            if item is None:
                continue

            proc = self._ensure_worker_proc()
            if proc is None or proc.stdin is None:
                continue
            try:
                line = (json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8")
                proc.stdin.write(line)
                proc.stdin.flush()
            except Exception:
                self._close_proc()
                proc = self._ensure_worker_proc()
                if proc is not None and proc.stdin is not None:
                    try:
                        proc.stdin.write((json.dumps(item, ensure_ascii=False) + "\n").encode("utf-8"))
                        proc.stdin.flush()
                    except Exception:
                        pass
        self._close_proc()

    def _close_proc(self) -> None:
        proc = self._proc
        self._proc = None
        if proc is None:
            return
        try:
            if proc.stdin:
                proc.stdin.close()
        except Exception:
            pass
        try:
            proc.terminate()
        except Exception:
            pass

    def shutdown(self) -> None:
        with self._lock:
            self._stop = True
            self._cond.notify_all()
        self._close_proc()
