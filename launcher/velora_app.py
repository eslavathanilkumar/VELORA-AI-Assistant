from __future__ import annotations

import asyncio
import os
import shutil
import socket
import subprocess
import sys
import threading
import time
import traceback
import webbrowser
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = BASE_DIR / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
LOG_FILE = DATA_DIR / "velora_launcher.log"

# Under pythonw.exe (windowless Windows launch), sys.stdout and sys.stderr are None.
# Redirect them to a log file so uvicorn and libraries never crash on .isatty() or .write().
if sys.stdout is None or sys.stderr is None:
    _log_stream = open(LOG_FILE, "a", encoding="utf-8", buffering=1)
    if sys.stdout is None:
        sys.stdout = _log_stream
    if sys.stderr is None:
        sys.stderr = _log_stream

if str(BASE_DIR) not in sys.path:
    sys.path.insert(0, str(BASE_DIR))

import uvicorn

from backend.config import HTTP_PORT, HTTPS_PORT, ensure_tls_certs, get_lan_ip
from backend.main import app


def _is_port_open(host: str, port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.6)
        return s.connect_ex((host, port)) == 0


def ensure_ollama_running() -> None:
    if _is_port_open("127.0.0.1", 11434):
        return
    ollama_exe = shutil.which("ollama") or str(
        Path.home() / "AppData" / "Local" / "Programs" / "Ollama" / "ollama.exe"
    )
    if ollama_exe and Path(ollama_exe).exists():
        try:
            subprocess.Popen(
                [ollama_exe, "serve"],
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "DETACHED_PROCESS", 0),
            )
        except Exception:
            pass


def launch_desktop_window(url: str) -> None:
    app_profile = BASE_DIR / "data" / "app_profile"
    app_profile.mkdir(parents=True, exist_ok=True)

    candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    ]
    browser = next((p for p in candidates if Path(p).exists()), None)
    if browser:
        subprocess.Popen(
            [
                browser,
                f"--app={url}",
                f"--user-data-dir={app_profile}",
                "--new-window",
                "--window-size=1320,860",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    else:
        webbrowser.open(url)


class QuietUvicornServer(uvicorn.Server):
    def install_signal_handlers(self) -> None:
        # Running dual servers cleanly without main-thread signal conflicts
        return


async def _serve_dual(certs: tuple[Path, Path] | None) -> None:
    servers: list[QuietUvicornServer] = []

    http_config = uvicorn.Config(
        app,
        host="0.0.0.0",
        port=HTTP_PORT,
        log_level="warning",
        log_config=None,
        use_colors=False,
    )
    http_server = QuietUvicornServer(http_config)
    servers.append(http_server)

    if certs:
        cert_path, key_path = certs
        https_config = uvicorn.Config(
            app,
            host="0.0.0.0",
            port=HTTPS_PORT,
            ssl_certfile=str(cert_path),
            ssl_keyfile=str(key_path),
            log_level="warning",
            log_config=None,
            use_colors=False,
        )
        https_server = QuietUvicornServer(https_config)
        servers.append(https_server)

    await asyncio.gather(*(srv.serve() for srv in servers))


def run_server() -> None:
    ensure_ollama_running()
    lan_ip = get_lan_ip()
    certs = ensure_tls_certs(lan_ip)

    if _is_port_open("127.0.0.1", HTTP_PORT):
        # Backend already running — just open a fresh desktop app window
        launch_desktop_window(f"http://127.0.0.1:{HTTP_PORT}")
        return

    def _runner() -> None:
        try:
            asyncio.run(_serve_dual(certs))
        except Exception:
            traceback.print_exc()

    server_thread = threading.Thread(target=_runner, daemon=False)
    server_thread.start()

    ready = False
    for _ in range(40):
        if _is_port_open("127.0.0.1", HTTP_PORT):
            ready = True
            break
        time.sleep(0.25)

    if ready:
        launch_desktop_window(f"http://127.0.0.1:{HTTP_PORT}")
    else:
        print("VELORA backend failed to bind port", HTTP_PORT, file=sys.stderr)

    server_thread.join()


if __name__ == "__main__":
    try:
        run_server()
    except Exception:
        traceback.print_exc()
