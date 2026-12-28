from __future__ import annotations

import json
import re
import uuid
from typing import Any

from .config import MAX_HISTORY_MESSAGES
from .database import db_session, utc_now_iso

MEMORY_PATTERNS = [
    re.compile(r"^(?:please\s+)?remember\s+(?:that\s+)?(.+)$", re.IGNORECASE),
    re.compile(r"^(?:please\s+)?don'?t\s+forget\s+(?:that\s+)?(.+)$", re.IGNORECASE),
    re.compile(r"^note\s+(?:that\s+)?(.+)$", re.IGNORECASE),
    re.compile(r"^(my\s+name\s+is\s+[A-Za-z0-9 ._-]{2,40})$", re.IGNORECASE),
    re.compile(r"^(i\s+(?:live|am\s+based)\s+in\s+[A-Za-z0-9 ,.-]{2,50})$", re.IGNORECASE),
    re.compile(r"^(my\s+favorite\s+[A-Za-z ]+\s+is\s+.+)$", re.IGNORECASE),
]


def add_memory(
    user_id: int,
    content: str,
    category: str = "general",
    importance: int = 3,
    source: str = "manual",
) -> dict[str, Any]:
    cleaned = content.strip()
    if not cleaned:
        raise ValueError("Memory content cannot be empty.")

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, category, content, importance, source, created_at FROM memories WHERE user_id = ? AND lower(content) = lower(?)",
            (user_id, cleaned),
        ).fetchone()
        if existing:
            return dict(existing)

        now = utc_now_iso()
        cur = conn.execute(
            """
            INSERT INTO memories (user_id, category, content, importance, source, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (user_id, category[:32], cleaned[:600], max(1, min(5, importance)), source[:24], now),
        )
        row = conn.execute("SELECT * FROM memories WHERE id = ?", (cur.lastrowid,)).fetchone()
        return dict(row)


def list_memories(user_id: int, query: str = "", limit: int = 50) -> list[dict[str, Any]]:
    with db_session() as conn:
        if query.strip():
            like_q = f"%{query.strip()}%"
            rows = conn.execute(
                """
                SELECT * FROM memories
                WHERE user_id = ? AND (content LIKE ? OR category LIKE ?)
                ORDER BY importance DESC, id DESC
                LIMIT ?
                """,
                (user_id, like_q, like_q, limit),
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT * FROM memories WHERE user_id = ? ORDER BY importance DESC, id DESC LIMIT ?",
                (user_id, limit),
            ).fetchall()
        return [dict(r) for r in rows]


def delete_memory(user_id: int, memory_id: int) -> bool:
    with db_session() as conn:
        cur = conn.execute(
            "DELETE FROM memories WHERE id = ? AND user_id = ?",
            (memory_id, user_id),
        )
        return cur.rowcount > 0


def extract_and_store_memories(user_id: int, message: str) -> list[dict[str, Any]]:
    stored: list[dict[str, Any]] = []
    text = message.strip()
    for pattern in MEMORY_PATTERNS:
        match = pattern.match(text)
        if match:
            fact = match.group(1).strip().rstrip(".")
            if len(fact) >= 4:
                category = "identity" if "name" in fact.lower() or "live" in fact.lower() else "preference"
                stored.append(add_memory(user_id, fact, category=category, importance=4, source="auto"))
                break
    return stored


def build_memory_context(user_id: int, query: str = "", max_items: int = 8) -> str:
    memories = list_memories(user_id, limit=40)
    if not memories:
        return ""

    query_terms = {t for t in re.findall(r"[a-z0-9]{3,}", query.lower())}
    scored = []
    for item in memories:
        content_terms = set(re.findall(r"[a-z0-9]{3,}", item["content"].lower()))
        overlap = len(query_terms & content_terms)
        score = overlap * 3 + int(item.get("importance", 3))
        scored.append((score, item))

    scored.sort(key=lambda pair: (pair[0], pair[1]["id"]), reverse=True)
    top = [pair[1] for pair in scored[:max_items]]
    lines = [f"- [{m['category']}] {m['content']}" for m in top]
    return "\n".join(lines)


# ---------------------------------------------------------
# Persistent Conversations
# ---------------------------------------------------------

def list_conversations(user_id: int, limit: int = 40) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT c.id, c.title, c.document_session_id, c.created_at, c.updated_at,
                   (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
            FROM conversations c
            WHERE c.user_id = ?
            ORDER BY c.updated_at DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]


def get_conversation(user_id: int, conversation_id: str) -> dict[str, Any] | None:
    with db_session() as conn:
        conv = conn.execute(
            "SELECT * FROM conversations WHERE id = ? AND user_id = ?",
            (conversation_id, user_id),
        ).fetchone()
        if not conv:
            return None
        msgs = conn.execute(
            "SELECT role, content, metadata_json, created_at FROM messages WHERE conversation_id = ? ORDER BY id ASC",
            (conversation_id,),
        ).fetchall()
        result = dict(conv)
        result["messages"] = [
            {
                "role": m["role"],
                "content": m["content"],
                "metadata": json.loads(m["metadata_json"] or "{}"),
                "created_at": m["created_at"],
            }
            for m in msgs[-MAX_HISTORY_MESSAGES * 2 :]
        ]
        return result


def save_conversation_turn(
    user_id: int,
    conversation_id: str | None,
    user_message: str,
    assistant_reply: str,
    document_session_id: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> str:
    now = utc_now_iso()
    conv_id = conversation_id or f"velora-{uuid.uuid4().hex[:12]}"
    title_clean = " ".join(user_message.split()).strip()
    title = title_clean[:46] + ("…" if len(title_clean) > 46 else "")
    meta_json = json.dumps(metadata or {})

    with db_session() as conn:
        existing = conn.execute(
            "SELECT id, document_session_id FROM conversations WHERE id = ? AND user_id = ?",
            (conv_id, user_id),
        ).fetchone()
        if existing is None:
            conn.execute(
                """
                INSERT INTO conversations (id, user_id, title, document_session_id, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (conv_id, user_id, title or "New conversation", document_session_id, now, now),
            )
        else:
            conn.execute(
                """
                UPDATE conversations
                SET updated_at = ?, document_session_id = COALESCE(?, document_session_id)
                WHERE id = ? AND user_id = ?
                """,
                (now, document_session_id, conv_id, user_id),
            )

        conn.execute(
            "INSERT INTO messages (conversation_id, role, content, metadata_json, created_at) VALUES (?, 'user', ?, '{}', ?)",
            (conv_id, user_message, now),
        )
        conn.execute(
            "INSERT INTO messages (conversation_id, role, content, metadata_json, created_at) VALUES (?, 'assistant', ?, ?, ?)",
            (conv_id, assistant_reply, meta_json, now),
        )
    return conv_id


def delete_conversation(user_id: int, conversation_id: str) -> bool:
    with db_session() as conn:
        cur = conn.execute(
            "DELETE FROM conversations WHERE id = ? AND user_id = ?",
            (conversation_id, user_id),
        )
        return cur.rowcount > 0
