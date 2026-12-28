from __future__ import annotations

import ctypes
import os
import platform
import re
import shutil
import subprocess
import time
import webbrowser
from datetime import datetime
from pathlib import Path
from typing import Any

import psutil
from PIL import ImageGrab

from .config import BASE_DIR, SCREENSHOT_DIR, get_lan_ip
from .database import db_session, utc_now_iso
from .file_intelligence import extract_document_text, search_local_files
from .security import log_audit

BOOT_TIME = psutil.boot_time()

APP_ALLOWLIST: dict[str, tuple[str, list[str]]] = {
    "notepad": ("Notepad", ["notepad.exe"]),
    "calc": ("Calculator", ["calc.exe"]),
    "calculator": ("Calculator", ["calc.exe"]),
    "paint": ("Paint", ["mspaint.exe"]),
    "mspaint": ("Paint", ["mspaint.exe"]),
    "explorer": ("File Explorer", ["explorer.exe"]),
    "files": ("File Explorer", ["explorer.exe"]),
    "file explorer": ("File Explorer", ["explorer.exe"]),
    "cmd": ("Command Prompt", ["cmd.exe"]),
    "command prompt": ("Command Prompt", ["cmd.exe"]),
    "powershell": ("PowerShell", ["powershell.exe"]),
    "terminal": ("Windows Terminal", ["wt.exe"]),
    "taskmgr": ("Task Manager", ["taskmgr.exe"]),
    "task manager": ("Task Manager", ["taskmgr.exe"]),
    "settings": ("Windows Settings", ["cmd.exe", "/c", "start", "ms-settings:"]),
    "camera": ("Camera", ["cmd.exe", "/c", "start", "microsoft.windows.camera:"]),
    "snipping tool": ("Snipping Tool", ["snippingtool.exe"]),
    "edge": ("Microsoft Edge", [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"]),
    "microsoft edge": ("Microsoft Edge", [r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"]),
    "chrome": ("Google Chrome", [r"C:\Program Files\Google\Chrome\Application\chrome.exe"]),
    "google chrome": ("Google Chrome", [r"C:\Program Files\Google\Chrome\Application\chrome.exe"]),
    "vscode": ("Visual Studio Code", ["cmd.exe", "/c", "code"]),
    "vs code": ("Visual Studio Code", ["cmd.exe", "/c", "code"]),
    "code": ("Visual Studio Code", ["cmd.exe", "/c", "code"]),
    "spotify": ("Spotify", ["cmd.exe", "/c", "start", "spotify:"]),
    "whatsapp": ("WhatsApp", ["cmd.exe", "/c", "start", "whatsapp:"]),
    "word": ("Microsoft Word", ["cmd.exe", "/c", "start", "winword"]),
    "excel": ("Microsoft Excel", ["cmd.exe", "/c", "start", "excel"]),
}

SITE_SHORTCUTS: dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "google": "https://www.google.com",
    "gmail": "https://mail.google.com",
    "github": "https://github.com",
    "chatgpt": "https://chatgpt.com",
    "maps": "https://maps.google.com",
    "google maps": "https://maps.google.com",
    "whatsapp web": "https://web.whatsapp.com",
    "spotify web": "https://open.spotify.com",
    "calendar": "https://calendar.google.com",
    "drive": "https://drive.google.com",
}

FOLDER_SHORTCUTS: dict[str, Path] = {
    "desktop": Path.home() / "OneDrive" / "Desktop" if (Path.home() / "OneDrive" / "Desktop").exists() else Path.home() / "Desktop",
    "documents": Path.home() / "OneDrive" / "Documents" if (Path.home() / "OneDrive" / "Documents").exists() else Path.home() / "Documents",
    "downloads": Path.home() / "Downloads",
    "velora": BASE_DIR,
}


def get_system_telemetry() -> dict[str, Any]:
    cpu = psutil.cpu_percent(interval=0.15)
    mem = psutil.virtual_memory()
    disk = psutil.disk_usage(str(Path.home().anchor or "C:\\"))
    battery = psutil.sensors_battery()
    uptime_seconds = max(0, int(time.time() - BOOT_TIME))
    hours, rem = divmod(uptime_seconds, 3600)
    mins, _ = divmod(rem, 60)

    return {
        "hostname": platform.node(),
        "os": f"{platform.system()} {platform.release()}",
        "lan_ip": get_lan_ip(),
        "cpu_percent": round(cpu, 1),
        "cpu_cores": psutil.cpu_count(logical=True) or 1,
        "memory_percent": round(mem.percent, 1),
        "memory_used_gb": round(mem.used / (1024**3), 1),
        "memory_total_gb": round(mem.total / (1024**3), 1),
        "disk_percent": round(disk.percent, 1),
        "disk_free_gb": round(disk.free / (1024**3), 1),
        "battery_percent": round(battery.percent) if battery else None,
        "battery_plugged": bool(battery.power_plugged) if battery else None,
        "uptime_label": f"{hours}h {mins}m",
    }


def list_top_processes(limit: int = 10) -> list[dict[str, Any]]:
    procs = []
    for proc in psutil.process_iter(["pid", "name", "memory_percent", "cpu_percent"]):
        try:
            info = proc.info
            procs.append({
                "pid": info["pid"],
                "name": info["name"] or "unknown",
                "memory_percent": round(info.get("memory_percent") or 0.0, 1),
            })
        except (psutil.NoSuchProcess, psutil.AccessDenied):
            continue
    procs.sort(key=lambda p: p["memory_percent"], reverse=True)
    return procs[:limit]


def _press_vk(vk_code: int, repeat: int = 1) -> None:
    if os.name != "nt":
        raise RuntimeError("Windows media key simulation is only available on Windows.")
    user32 = ctypes.windll.user32
    KEYEVENTF_EXTENDEDKEY = 0x0001
    KEYEVENTF_KEYUP = 0x0002
    for _ in range(repeat):
        user32.keybd_event(vk_code, 0, KEYEVENTF_EXTENDEDKEY, 0)
        user32.keybd_event(vk_code, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, 0)
        time.sleep(0.03)


def media_control(action: str) -> str:
    actions = {
        "mute": (0xAD, 1, "Toggled system audio mute."),
        "unmute": (0xAD, 1, "Toggled system audio mute."),
        "volume_up": (0xAF, 4, "Increased system volume."),
        "volume_down": (0xAE, 4, "Decreased system volume."),
        "play_pause": (0xB3, 1, "Toggled media play/pause."),
        "next_track": (0xB0, 1, "Skipped to next media track."),
        "prev_track": (0xB1, 1, "Returned to previous media track."),
    }
    if action not in actions:
        raise ValueError(f"Unknown media action: {action}")
    vk, count, msg = actions[action]
    _press_vk(vk, count)
    return msg


def take_screenshot() -> dict[str, str]:
    SCREENSHOT_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"velora-shot-{datetime.now().strftime('%Y%m%d-%H%M%S')}.png"
    target = SCREENSHOT_DIR / filename
    image = ImageGrab.grab()
    image.save(target, format="PNG")
    return {
        "filename": filename,
        "url": f"/api/screenshots/{filename}",
        "path": str(target),
    }


def launch_app(app_key: str) -> str:
    key = app_key.strip().lower()
    if key not in APP_ALLOWLIST:
        raise ValueError(f"Application '{app_key}' is not in the safe launch allowlist.")
    label, cmd = APP_ALLOWLIST[key]
    if cmd[0].endswith(".exe") and os.path.isabs(cmd[0]) and not Path(cmd[0]).exists():
        # Fall back to shell lookup if full path not found
        exe_name = Path(cmd[0]).name
        resolved = shutil.which(exe_name)
        if resolved:
            cmd = [resolved]
        else:
            cmd = ["cmd.exe", "/c", "start", "", exe_name]
    subprocess.Popen(
        cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NO_WINDOW", 0),
    )
    return f"Launched {label}."


def open_website(target: str) -> str:
    cleaned = target.strip().lower()
    url = SITE_SHORTCUTS.get(cleaned)
    if not url:
        raw = target.strip()
        if not raw.startswith(("http://", "https://")):
            if "." in raw and " " not in raw:
                raw = f"https://{raw}"
            else:
                raise ValueError("Provide a valid website URL or known shortcut.")
        url = raw
    webbrowser.open(url)
    return f"Opened {url} on PC."


def open_folder(folder_key: str) -> str:
    key = folder_key.strip().lower()
    path = FOLDER_SHORTCUTS.get(key)
    if not path or not path.exists():
        raise FileNotFoundError(f"Folder '{folder_key}' not found.")
    os.startfile(str(path))  # type: ignore[attr-defined]
    return f"Opened {key.title()} folder."


def lock_workstation() -> str:
    if os.name != "nt":
        raise RuntimeError("Lock workstation is only supported on Windows.")
    ctypes.windll.user32.LockWorkStation()
    return "PC workstation locked."


def minimize_all_windows() -> str:
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", "(New-Object -ComObject Shell.Application).MinimizeAll()"],
        capture_output=True,
        timeout=5,
        check=False,
    )
    return "Minimized all open windows."


def get_clipboard_text() -> str:
    res = subprocess.run(
        ["powershell", "-NoProfile", "-Command", "Get-Clipboard"],
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    return (res.stdout or "").strip()


def set_clipboard_text(text: str) -> str:
    escaped = text.replace("'", "''")
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", f"Set-Clipboard -Value '{escaped}'"],
        capture_output=True,
        text=True,
        timeout=5,
        check=False,
    )
    return "Copied text to PC clipboard."


def create_desktop_note(content: str) -> dict[str, str]:
    desktop = FOLDER_SHORTCUTS["desktop"]
    notes_dir = desktop / "VELORA-Notes"
    notes_dir.mkdir(parents=True, exist_ok=True)
    filename = f"note-{datetime.now().strftime('%Y%m%d-%H%M%S')}.txt"
    path = notes_dir / filename
    path.write_text(content.strip() + "\n", encoding="utf-8")
    return {"filename": filename, "path": str(path)}


def add_reminder(user_id: int, title: str, due_at: str = "") -> dict[str, Any]:
    now = utc_now_iso()
    with db_session() as conn:
        cur = conn.execute(
            "INSERT INTO reminders (user_id, title, due_at, completed, created_at) VALUES (?, ?, ?, 0, ?)",
            (user_id, title.strip()[:300], due_at.strip()[:80], now),
        )
        row = conn.execute("SELECT * FROM reminders WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


def list_reminders(user_id: int) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            "SELECT * FROM reminders WHERE user_id = ? ORDER BY completed ASC, id DESC LIMIT 30",
            (user_id,),
        ).fetchall()
        return [dict(r) for r in rows]


def toggle_reminder(user_id: int, reminder_id: int) -> dict[str, Any] | None:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM reminders WHERE id = ? AND user_id = ?", (reminder_id, user_id)).fetchone()
        if not row:
            return None
        new_val = 0 if row["completed"] else 1
        conn.execute("UPDATE reminders SET completed = ? WHERE id = ?", (new_val, reminder_id))
        updated = conn.execute("SELECT * FROM reminders WHERE id = ?", (reminder_id,)).fetchone()
        return dict(updated)


def delete_reminder(user_id: int, reminder_id: int) -> bool:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM reminders WHERE id = ? AND user_id = ?", (reminder_id, user_id))
        return cur.rowcount > 0


async def execute_pc_action(action: str, params: dict[str, Any], user: dict[str, Any], confirm: bool = False) -> dict[str, Any]:
    """Execute a structured desktop automation task with security checks."""
    actor = user.get("actor_device", "Local")
    safe_mode = bool(user.get("preferences", {}).get("safe_mode", True))
    sensitive_actions = {"lock_pc"}

    if action in sensitive_actions and safe_mode and not confirm:
        log_audit(user["id"], actor, f"automation:{action}", action, "confirmation_required", "Safe mode active")
        return {
            "status": "confirmation_required",
            "action": action,
            "reply": f"Security confirmation required before executing '{action.replace('_', ' ')}'. Confirm on screen to proceed.",
        }

    try:
        if action == "launch_app":
            msg = launch_app(str(params.get("target", "")))
            log_audit(user["id"], actor, "launch_app", str(params.get("target", "")), "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action == "open_url":
            msg = open_website(str(params.get("target", "")))
            log_audit(user["id"], actor, "open_url", str(params.get("target", "")), "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action == "open_folder":
            msg = open_folder(str(params.get("target", "")))
            log_audit(user["id"], actor, "open_folder", str(params.get("target", "")), "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action in {"mute", "unmute", "volume_up", "volume_down", "play_pause", "next_track", "prev_track"}:
            msg = media_control(action)
            log_audit(user["id"], actor, "media_control", action, "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action == "screenshot":
            shot = take_screenshot()
            log_audit(user["id"], actor, "screenshot", shot["filename"], "success", shot["path"])
            return {
                "status": "executed",
                "action": action,
                "reply": f"Captured PC screenshot ({shot['filename']}).",
                "artifact": {"type": "image", "url": shot["url"], "filename": shot["filename"]},
            }

        if action == "lock_pc":
            msg = lock_workstation()
            log_audit(user["id"], actor, "lock_pc", "workstation", "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action == "minimize_all":
            msg = minimize_all_windows()
            log_audit(user["id"], actor, "minimize_all", "desktop", "success", msg)
            return {"status": "executed", "action": action, "reply": msg}

        if action == "telemetry":
            stats = get_system_telemetry()
            bat = f" Battery: {stats['battery_percent']}%." if stats["battery_percent"] is not None else ""
            msg = (
                f"PC Telemetry ({stats['hostname']}, LAN {stats['lan_ip']}): "
                f"CPU {stats['cpu_percent']}%, RAM {stats['memory_percent']}% "
                f"({stats['memory_used_gb']}/{stats['memory_total_gb']} GB), "
                f"Disk {stats['disk_percent']}% used ({stats['disk_free_gb']} GB free).{bat}"
            )
            return {"status": "executed", "action": action, "reply": msg, "telemetry": stats}

        if action == "clipboard_get":
            clip = get_clipboard_text()
            return {
                "status": "executed",
                "action": action,
                "reply": f"PC Clipboard contents:\n{clip}" if clip else "PC Clipboard is currently empty.",
            }

        if action == "clipboard_set":
            msg = set_clipboard_text(str(params.get("text", "")))
            return {"status": "executed", "action": action, "reply": msg}

        if action == "create_note":
            note = create_desktop_note(str(params.get("text", "")))
            log_audit(user["id"], actor, "create_note", note["filename"], "success", note["path"])
            return {
                "status": "executed",
                "action": action,
                "reply": f"Saved note to Desktop/VELORA-Notes/{note['filename']}.",
            }

        raise ValueError(f"Unsupported automation action: {action}")

    except Exception as exc:
        log_audit(user["id"], actor, f"automation:{action}", str(params), "failed", str(exc))
        return {"status": "error", "action": action, "reply": f"Could not execute task: {exc}"}


def detect_command_intent(message: str) -> dict[str, Any] | None:
    """Detect voice/text PC & Android automation commands before LLM fallback."""
    cleaned = message.strip()
    lower = re.sub(r"^(?:hey\s+velora[,:\s]*|velora[,:\s]*)", "", cleaned, flags=re.IGNORECASE).strip().lower()
    original_trimmed = re.sub(r"^(?:hey\s+velora[,:\s]*|velora[,:\s]*)", "", cleaned, flags=re.IGNORECASE).strip()

    if not lower:
        return None

    # Android-specific intent commands (to execute on Android phone or relay to linked phone)
    call_match = re.match(r"^(?:call|dial|phone)\s+([+0-9\s-]{3,20})$", lower)
    if call_match:
        return {"scope": "android", "action": "call", "target": call_match.group(1).strip()}

    sms_match = re.match(r"^(?:send\s+)?(?:sms|text|message)\s+([+0-9\s-]{3,20})\s+(?:saying\s+)?(.+)$", original_trimmed, re.IGNORECASE)
    if sms_match:
        return {"scope": "android", "action": "sms", "target": sms_match.group(1).strip(), "text": sms_match.group(2).strip()}

    wa_match = re.match(r"^(?:send\s+)?whatsapp\s+(?:to\s+)?([+0-9\s-]{5,20})\s+(?:saying\s+)?(.+)$", original_trimmed, re.IGNORECASE)
    if wa_match:
        return {"scope": "android", "action": "whatsapp", "target": re.sub(r"\D", "", wa_match.group(1)), "text": wa_match.group(2).strip()}

    nav_match = re.match(r"^(?:navigate|directions|route)\s+to\s+(.+)$", original_trimmed, re.IGNORECASE)
    if nav_match:
        return {"scope": "android", "action": "maps", "target": nav_match.group(1).strip()}

    if any(p in lower for p in ("ring my phone", "find my phone", "ping my phone", "vibrate my phone", "alert my phone")):
        return {"scope": "android_relay", "action": "ping_phone", "text": "VELORA locating your Android device!"}

    send_phone_match = re.match(r"^send\s+(?:this\s+)?(?:to|on)\s+(?:my\s+)?(?:phone|mobile|android)\s*[:\-]?\s*(.+)$", original_trimmed, re.IGNORECASE)
    if send_phone_match:
        return {"scope": "android_relay", "action": "send_to_phone", "text": send_phone_match.group(1).strip()}

    # PC Screenshot
    if any(p in lower for p in ("take a screenshot", "take screenshot", "capture screen", "capture screenshot", "screenshot pc")):
        return {"scope": "pc", "action": "screenshot", "params": {}}

    # PC Lock
    if lower in {"lock pc", "lock my pc", "lock computer", "lock screen", "lock workstation"}:
        return {"scope": "pc", "action": "lock_pc", "params": {}}

    # Minimize all
    if lower in {"minimize all", "minimize all windows", "show desktop", "hide all windows"}:
        return {"scope": "pc", "action": "minimize_all", "params": {}}

    # Media / Volume
    if lower in {"mute", "mute volume", "mute audio", "unmute", "unmute volume"}:
        return {"scope": "pc", "action": "mute", "params": {}}
    if any(p in lower for p in ("volume up", "increase volume", "turn up volume", "louder")):
        return {"scope": "pc", "action": "volume_up", "params": {}}
    if any(p in lower for p in ("volume down", "decrease volume", "turn down volume", "quieter")):
        return {"scope": "pc", "action": "volume_down", "params": {}}
    if lower in {"play pause", "pause music", "play music", "resume music", "pause media", "play media"}:
        return {"scope": "pc", "action": "play_pause", "params": {}}
    if lower in {"next song", "next track", "skip track", "skip song"}:
        return {"scope": "pc", "action": "next_track", "params": {}}
    if lower in {"previous song", "previous track", "prev track"}:
        return {"scope": "pc", "action": "prev_track", "params": {}}

    # Telemetry
    if any(p in lower for p in ("system status", "pc status", "cpu usage", "ram usage", "memory usage", "battery level", "system telemetry")):
        return {"scope": "pc", "action": "telemetry", "params": {}}

    # Clipboard
    if lower in {"read clipboard", "what is on my clipboard", "show clipboard", "get clipboard"}:
        return {"scope": "pc", "action": "clipboard_get", "params": {}}
    clip_set = re.match(r"^copy\s+(.+?)\s+to\s+clipboard$", original_trimmed, re.IGNORECASE)
    if clip_set:
        return {"scope": "pc", "action": "clipboard_set", "params": {"text": clip_set.group(1)}}

    # Create note
    note_match = re.match(r"^(?:create|save|write)\s+(?:a\s+)?(?:desktop\s+)?note\s*[:\-]?\s*(.+)$", original_trimmed, re.IGNORECASE)
    if note_match:
        return {"scope": "pc", "action": "create_note", "params": {"text": note_match.group(1)}}

    # Reminder
    rem_match = re.match(r"^(?:remind\s+me\s+(?:to\s+)?|add\s+reminder\s*[:\-]?\s*)(.+)$", original_trimmed, re.IGNORECASE)
    if rem_match:
        return {"scope": "reminder", "title": rem_match.group(1).strip()}

    # Daily Briefing
    if lower in {"daily briefing", "brief me", "morning briefing", "evening briefing", "give me my briefing", "today's briefing"}:
        return {"scope": "briefing"}

    # Local File Search
    file_match = re.match(r"^(?:find|search|locate)\s+(?:local\s+)?file(?:s)?\s+(?:named\s+|called\s+)?(.+)$", original_trimmed, re.IGNORECASE)
    if file_match:
        return {"scope": "file_search", "query": file_match.group(1).strip()}

    # Open App / Folder / Website
    open_match = re.match(r"^(?:open|launch|start)\s+(.+?)(?:\s+on\s+(?:my\s+)?pc)?$", lower)
    if open_match:
        target = open_match.group(1).strip().rstrip(".")
        if target in FOLDER_SHORTCUTS:
            return {"scope": "pc", "action": "open_folder", "params": {"target": target}}
        if target in APP_ALLOWLIST:
            return {"scope": "pc", "action": "launch_app", "params": {"target": target}}
        if target in SITE_SHORTCUTS or ("." in target and " " not in target):
            return {"scope": "pc", "action": "open_url", "params": {"target": target}}

    return None


def summarize_local_file_match(query: str) -> str:
    matches = search_local_files(query, limit=8)
    if not matches:
        return f"No files matching '{query}' were found in Desktop, Documents, or Downloads."
    lines = [f"Found {len(matches)} matching file(s) across your local folders:"]
    for idx, item in enumerate(matches, start=1):
        size_kb = max(1, round(item["size_bytes"] / 1024))
        lines.append(f"{idx}. {item['name']} ({size_kb} KB) — {item['path']}")
    first = matches[0]
    if first["supported"] and first["size_bytes"] < 2 * 1024 * 1024:
        try:
            raw = Path(first["path"]).read_bytes()
            preview = extract_document_text(first["name"], raw)[:500].strip()
            if preview:
                lines.append(f"\nPreview of {first['name']}:\n{preview}")
        except Exception:
            pass
    return "\n".join(lines)
