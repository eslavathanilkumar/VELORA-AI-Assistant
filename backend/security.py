from __future__ import annotations

import hashlib
import hmac
import json
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import HTTPException, Request

from .database import db_session, utc_now_iso

SESSION_TTL_DAYS = 14


def hash_secret(secret: str, salt: str | None = None) -> tuple[str, str]:
    actual_salt = salt or secrets.token_hex(16)
    derived = hashlib.pbkdf2_hmac(
        "sha256",
        secret.encode("utf-8"),
        actual_salt.encode("utf-8"),
        150_000,
    ).hex()
    return derived, actual_salt


def verify_secret(secret: str, stored_hash: str, salt: str) -> bool:
    if not stored_hash:
        return secret == ""
    computed, _ = hash_secret(secret, salt)
    return hmac.compare_digest(computed, stored_hash)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def is_loopback_host(host: str | None) -> bool:
    if not host:
        return False
    return host in {"127.0.0.1", "::1", "localhost", "::ffff:127.0.0.1"}


def log_audit(
    user_id: int | None,
    actor_device: str,
    action: str,
    target: str = "",
    status: str = "success",
    details: str = "",
) -> None:
    try:
        with db_session() as conn:
            conn.execute(
                """
                INSERT INTO audit_logs (user_id, actor_device, action, target, status, details, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (user_id, actor_device[:80], action[:80], target[:180], status[:32], details[:500], utc_now_iso()),
            )
    except Exception:
        pass


def parse_user_row(row: Any) -> dict[str, Any]:
    prefs = {}
    try:
        prefs = json.loads(row["preferences_json"] or "{}")
    except Exception:
        prefs = {}
    return {
        "id": row["id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "role": row["role"],
        "has_password": bool(row["password_hash"]),
        "preferences": prefs,
        "created_at": row["created_at"],
    }


def create_session_token(user_id: int, device_name: str = "VELORA App", device_type: str = "pc") -> str:
    raw_token = secrets.token_urlsafe(32)
    expires_at = (datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)).isoformat()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO sessions (token_hash, user_id, device_name, device_type, expires_at, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (hash_token(raw_token), user_id, device_name[:80], device_type[:32], expires_at, utc_now_iso()),
        )
    return raw_token


def resolve_token(token: str) -> tuple[dict[str, Any], str] | None:
    if not token:
        return None
    t_hash = hash_token(token)
    now_iso = utc_now_iso()
    with db_session() as conn:
        sess = conn.execute(
            """
            SELECT s.user_id, s.device_name, s.expires_at, u.*
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token_hash = ?
            """,
            (t_hash,),
        ).fetchone()
        if sess and sess["expires_at"] > now_iso:
            return parse_user_row(sess), sess["device_name"]

        device = conn.execute(
            """
            SELECT d.id AS device_id, d.device_name, u.*
            FROM paired_devices d
            JOIN users u ON u.id = d.user_id
            WHERE d.token_hash = ?
            """,
            (t_hash,),
        ).fetchone()
        if device:
            conn.execute(
                "UPDATE paired_devices SET last_seen = ? WHERE id = ?",
                (now_iso, device["device_id"]),
            )
            user_dict = parse_user_row(device)
            user_dict["paired_device_id"] = device["device_id"]
            return user_dict, device["device_name"]
    return None


def extract_bearer_token(request: Request) -> str | None:
    auth = request.headers.get("Authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:].strip()
    cookie_token = request.cookies.get("velora_token")
    if cookie_token:
        return cookie_token.strip()
    query_token = request.query_params.get("token")
    if query_token:
        return query_token.strip()
    return None


def get_active_user(request: Request, require_explicit_for_remote: bool = True) -> dict[str, Any]:
    token = extract_bearer_token(request)
    if token:
        resolved = resolve_token(token)
        if resolved:
            user, actor = resolved
            user["actor_device"] = actor
            return user

    client_host = request.client.host if request.client else None
    is_local = is_loopback_host(client_host)

    with db_session() as conn:
        primary = conn.execute("SELECT * FROM users ORDER BY id ASC LIMIT 1").fetchone()
        if primary is None:
            raise HTTPException(status_code=500, detail="No user profile initialized.")
        primary_user = parse_user_row(primary)

        # Remote devices on LAN MUST authenticate via paired device token or user login
        if require_explicit_for_remote and not is_local:
            raise HTTPException(
                status_code=401,
                detail="Device authentication required. Pair this device using the 6-digit code or sign in.",
            )

        # On local PC: if primary user has set a password/PIN, require login token
        if primary_user["has_password"]:
            raise HTTPException(
                status_code=401,
                detail="VELORA is locked. Sign in with your user PIN or password.",
            )

        primary_user["actor_device"] = "Local PC"
        return primary_user


def create_user_account(username: str, display_name: str, password: str, role: str = "user") -> dict[str, Any]:
    cleaned = "".join(ch for ch in username.lower().strip() if ch.isalnum() or ch in "._-")
    if len(cleaned) < 2:
        raise HTTPException(status_code=400, detail="Username must be at least 2 alphanumeric characters.")
    if password and len(password) < 4:
        raise HTTPException(status_code=400, detail="PIN/Password must be at least 4 characters.")

    pwd_hash, salt = hash_secret(password) if password else ("", "")
    default_prefs = json.dumps({
        "city": "auto",
        "safe_mode": True,
        "voice_wake_word": True,
        "speak_replies": False,
        "briefing_topics": ["technology", "ai", "world news"],
    })
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM users WHERE username = ?", (cleaned,)).fetchone()
        if existing:
            raise HTTPException(status_code=409, detail="Username already exists.")
        cursor = conn.execute(
            """
            INSERT INTO users (username, display_name, password_hash, salt, role, preferences_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (cleaned, display_name.strip() or cleaned, pwd_hash, salt, role, default_prefs, utc_now_iso()),
        )
        row = conn.execute("SELECT * FROM users WHERE id = ?", (cursor.lastrowid,)).fetchone()
        return parse_user_row(row)


def authenticate_user(username: str, password: str) -> dict[str, Any]:
    with db_session() as conn:
        row = conn.execute("SELECT * FROM users WHERE username = ?", (username.strip().lower(),)).fetchone()
        if not row:
            raise HTTPException(status_code=401, detail="Invalid username or PIN/password.")
        if row["password_hash"] and not verify_secret(password, row["password_hash"], row["salt"]):
            log_audit(row["id"], "auth", "login_failed", row["username"], "denied", "Incorrect PIN/password")
            raise HTTPException(status_code=401, detail="Invalid username or PIN/password.")
        return parse_user_row(row)
