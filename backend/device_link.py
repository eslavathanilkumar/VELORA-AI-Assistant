from __future__ import annotations

import io
import json
import os
import secrets
import socket
import subprocess
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

import qrcode
from fastapi import WebSocket

from .config import HTTP_PORT, HTTPS_PORT, get_lan_ip
from .database import db_session, utc_now_iso
from .security import hash_token, log_audit


class DeviceHub:
    """Manages live WebSocket links between PC and Android VELORA apps."""

    def __init__(self) -> None:
        self.connections: dict[str, dict[str, Any]] = {}

    async def register(
        self,
        connection_id: str,
        ws: WebSocket,
        user_id: int,
        device_id: str,
        device_name: str,
        platform: str,
    ) -> None:
        self.connections[connection_id] = {
            "ws": ws,
            "user_id": user_id,
            "device_id": device_id,
            "device_name": device_name,
            "platform": platform,
            "battery": None,
            "connected_at": utc_now_iso(),
        }
        await self.broadcast_presence(user_id)

    async def unregister(self, connection_id: str) -> None:
        info = self.connections.pop(connection_id, None)
        if info:
            await self.broadcast_presence(info["user_id"])

    def update_status(self, connection_id: str, battery: Any = None) -> None:
        if connection_id in self.connections and battery is not None:
            self.connections[connection_id]["battery"] = battery

    def get_online_devices(self, user_id: int) -> list[dict[str, Any]]:
        return [
            {
                "connection_id": cid,
                "device_id": info["device_id"],
                "device_name": info["device_name"],
                "platform": info["platform"],
                "battery": info["battery"],
                "connected_at": info["connected_at"],
            }
            for cid, info in self.connections.items()
            if info["user_id"] == user_id
        ]

    async def broadcast_presence(self, user_id: int) -> None:
        payload = {
            "type": "presence",
            "online_devices": self.get_online_devices(user_id),
        }
        await self.send_to_user(user_id, payload)

    async def send_to_user(
        self,
        user_id: int,
        payload: dict[str, Any],
        target_platform: str | None = None,
        target_device_id: str | None = None,
    ) -> int:
        delivered = 0
        dead: list[str] = []
        for cid, info in list(self.connections.items()):
            if info["user_id"] != user_id:
                continue
            if target_platform and target_platform.lower() not in info["platform"].lower():
                continue
            if target_device_id and info["device_id"] != target_device_id:
                continue
            try:
                await info["ws"].send_json(payload)
                delivered += 1
            except Exception:
                dead.append(cid)
        for cid in dead:
            self.connections.pop(cid, None)
        return delivered


device_hub = DeviceHub()


def create_pairing_code(user_id: int, device_hint: str = "Android Mobile") -> dict[str, Any]:
    """Create a short-lived 6-digit pairing PIN (no USB debugging or Developer Options needed)."""
    code = f"{secrets.randbelow(900000) + 100000}"
    expires = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    with db_session() as conn:
        conn.execute("DELETE FROM pairing_codes WHERE expires_at <= ?", (utc_now_iso(),))
        conn.execute(
            """
            INSERT OR REPLACE INTO pairing_codes (code, user_id, device_hint, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (code, user_id, device_hint[:60], expires, utc_now_iso()),
        )
    lan_ip = get_lan_ip()
    https_url = f"https://{lan_ip}:{HTTPS_PORT}/?pair={code}"
    http_url = f"http://{lan_ip}:{HTTP_PORT}/?pair={code}"
    return {
        "code": code,
        "expires_at": expires,
        "lan_ip": lan_ip,
        "https_url": https_url,
        "http_url": http_url,
    }


def complete_pairing(code: str, device_name: str, platform: str = "Android App") -> dict[str, Any] | None:
    now_iso = utc_now_iso()
    cleaned_code = "".join(ch for ch in code if ch.isdigit())
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM pairing_codes WHERE code = ? AND expires_at > ?",
            (cleaned_code, now_iso),
        ).fetchone()
        if not row:
            return None

        user_id = row["user_id"]
        conn.execute("DELETE FROM pairing_codes WHERE code = ?", (cleaned_code,))

        raw_token = secrets.token_urlsafe(32)
        device_id = f"dev-{uuid.uuid4().hex[:10]}"
        conn.execute(
            """
            INSERT INTO paired_devices (id, user_id, device_name, device_type, platform, token_hash, capabilities_json, last_seen, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                device_id,
                user_id,
                device_name.strip()[:60] or "Android Device",
                "mobile" if "android" in platform.lower() or "mobile" in platform.lower() else "pc",
                platform.strip()[:40] or "Android App",
                hash_token(raw_token),
                json.dumps(["voice", "notifications", "intents", "clipboard"]),
                now_iso,
                now_iso,
            ),
        )
        user_row = conn.execute("SELECT id, username, display_name, role FROM users WHERE id = ?", (user_id,)).fetchone()

    log_audit(user_id, device_name, "device_paired", device_id, "success", f"Platform: {platform}")
    return {
        "device_id": device_id,
        "device_token": raw_token,
        "user": dict(user_row) if user_row else {"id": user_id},
    }


def list_paired_devices(user_id: int) -> list[dict[str, Any]]:
    online = {d["device_id"]: d for d in device_hub.get_online_devices(user_id)}
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT id, device_name, device_type, platform, last_seen, created_at
            FROM paired_devices
            WHERE user_id = ?
            ORDER BY last_seen DESC
            """,
            (user_id,),
        ).fetchall()
    result = []
    for r in rows:
        item = dict(r)
        live = online.get(item["id"])
        item["online"] = live is not None
        item["battery"] = live["battery"] if live else None
        result.append(item)
    return result


def revoke_paired_device(user_id: int, device_id: str) -> bool:
    with db_session() as conn:
        cur = conn.execute(
            "DELETE FROM paired_devices WHERE id = ? AND user_id = ?",
            (device_id, user_id),
        )
        if cur.rowcount > 0:
            log_audit(user_id, "Security Panel", "device_revoked", device_id, "success")
            return True
    return False


def generate_qr_png(url: str) -> bytes:
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_M,
        box_size=8,
        border=2,
    )
    qr.add_data(url)
    qr.make(fit=True)
    img = qr.make_image(fill_color="#00F0FF", back_color="#050B18")
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def get_all_lan_ips() -> list[str]:
    ips: list[str] = []
    primary = get_lan_ip()
    if primary and primary != "127.0.0.1":
        ips.append(primary)
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith(("127.", "169.254.")) and ip not in ips:
                ips.append(ip)
    except OSError:
        pass
    return ips or ["127.0.0.1"]


def get_network_diagnostics() -> dict[str, Any]:
    lan_ip = get_lan_ip()
    firewall_configured = False
    if os.name == "nt":
        try:
            res = subprocess.run(
                ["netsh", "advfirewall", "firewall", "show", "rule", "name=VELORA AI Assistant"],
                capture_output=True,
                text=True,
                timeout=4,
                check=False,
            )
            firewall_configured = res.returncode == 0 and "VELORA AI Assistant" in (res.stdout or "")
        except Exception:
            firewall_configured = False
    else:
        firewall_configured = True

    return {
        "lan_ip": lan_ip,
        "all_ips": get_all_lan_ips(),
        "http_port": HTTP_PORT,
        "https_port": HTTPS_PORT,
        "firewall_configured": firewall_configured,
    }


def trigger_firewall_elevation() -> dict[str, Any]:
    """Request standard Windows UAC elevation to allow inbound LAN TCP ports 8000 & 8443."""
    if os.name != "nt":
        return {"started": False, "message": "Only applicable on Windows."}

    cmd_args = (
        f'/c netsh advfirewall firewall delete rule name="VELORA AI Assistant" >nul 2>&1 & '
        f'netsh advfirewall firewall add rule name="VELORA AI Assistant" dir=in action=allow '
        f'protocol=TCP localport={HTTP_PORT},{HTTPS_PORT} profile=any'
    )
    ps_cmd = f"Start-Process -FilePath 'cmd.exe' -Verb RunAs -Wait -ArgumentList '{cmd_args}'"
    subprocess.run(
        ["powershell", "-NoProfile", "-Command", ps_cmd],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    diag = get_network_diagnostics()
    return {
        "configured": diag["firewall_configured"],
        "message": (
            f"Windows Firewall rule added for ports {HTTP_PORT} & {HTTPS_PORT}."
            if diag["firewall_configured"]
            else "Firewall elevation was cancelled or not completed."
        ),
    }
