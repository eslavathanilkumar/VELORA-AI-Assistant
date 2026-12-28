from __future__ import annotations

import csv
import re
import secrets
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

from docx import Document
from openpyxl import load_workbook
from pypdf import PdfReader

from .config import ALLOWED_LOCAL_ROOTS, MAX_DOCUMENT_CHARS, SUPPORTED_DOCUMENT_TYPES
from .database import db_session, utc_now_iso


def extract_document_text(filename: str, file_bytes: bytes) -> str:
    """Extract readable text from supported document & code formats."""
    extension = Path(filename).suffix.lower()

    if extension in {".txt", ".md", ".json", ".py", ".js", ".html", ".css", ".log"}:
        try:
            return file_bytes.decode("utf-8-sig")
        except UnicodeDecodeError:
            return file_bytes.decode("cp1252", errors="replace")

    if extension == ".pdf":
        reader = PdfReader(BytesIO(file_bytes))
        if reader.is_encrypted:
            raise ValueError("Password-protected PDFs are not supported.")
        return "\n".join((page.extract_text() or "") for page in reader.pages)

    if extension == ".docx":
        document = Document(BytesIO(file_bytes))
        parts = [paragraph.text for paragraph in document.paragraphs]
        for table in document.tables:
            for row in table.rows:
                parts.append(" | ".join(cell.text for cell in row.cells))
        return "\n".join(parts)

    if extension == ".csv":
        try:
            content = file_bytes.decode("utf-8-sig")
        except UnicodeDecodeError:
            content = file_bytes.decode("cp1252", errors="replace")
        rows = csv.reader(content.splitlines())
        return "\n".join(" | ".join(row) for row in rows)

    if extension in {".xlsx", ".xlsm"}:
        workbook = load_workbook(BytesIO(file_bytes), read_only=True, data_only=True)
        try:
            parts = []
            for sheet in workbook.worksheets:
                parts.append(f"Sheet: {sheet.title}")
                for row in sheet.iter_rows(values_only=True):
                    values = [str(v) if v is not None else "" for v in row]
                    if any(values):
                        parts.append(" | ".join(values))
            return "\n".join(parts)
        finally:
            workbook.close()

    raise ValueError(f"Unsupported document type: {extension}")


def select_document_context(
    document_text: str,
    question: str,
    max_chars: int = 14000,
) -> str:
    """Select the most relevant document evidence for a question."""
    if len(document_text) <= max_chars:
        return document_text

    question_lower = question.lower()
    if any(word in question_lower for word in ("summarize", "summary", "overview")):
        return document_text[:max_chars]

    question_terms = {
        term for term in re.findall(r"[a-z0-9+#.-]+", question_lower) if len(term) > 2
    }
    lines = document_text.splitlines()
    scores: list[tuple[int, int]] = []
    for index, line in enumerate(lines):
        line_terms = set(re.findall(r"[a-z0-9+#.-]+", line.lower()))
        score = len(question_terms & line_terms)
        if score > 0:
            scores.append((score, index))

    if not scores:
        return document_text[:max_chars]

    selected_indices: set[int] = set()
    for _, index in sorted(scores, reverse=True):
        for nearby in range(max(0, index - 1), min(len(lines), index + 2)):
            selected_indices.add(nearby)

    selected_parts = []
    total_chars = 0
    for index in sorted(selected_indices):
        part = lines[index].strip()
        if not part:
            continue
        if total_chars + len(part) + 1 > max_chars:
            continue
        selected_parts.append(part)
        total_chars += len(part) + 1

    return "\n".join(selected_parts).strip() or document_text[:max_chars]


def store_document_session(user_id: int, filename: str, text_content: str, summary: str = "") -> str:
    session_id = secrets.token_urlsafe(24)
    now = utc_now_iso()
    with db_session() as conn:
        conn.execute(
            """
            INSERT INTO document_sessions (id, user_id, filename, text_content, summary, created_at, last_access)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (session_id, user_id, filename, text_content[:MAX_DOCUMENT_CHARS], summary[:4000], now, now),
        )
    return session_id


def get_document_session(user_id: int, session_id: str) -> dict[str, Any] | None:
    with db_session() as conn:
        row = conn.execute(
            "SELECT * FROM document_sessions WHERE id = ? AND user_id = ?",
            (session_id, user_id),
        ).fetchone()
        if not row:
            return None
        conn.execute(
            "UPDATE document_sessions SET last_access = ? WHERE id = ?",
            (utc_now_iso(), session_id),
        )
        return dict(row)


def list_document_sessions(user_id: int, limit: int = 15) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT id, filename, summary, created_at, last_access, length(text_content) AS chars
            FROM document_sessions
            WHERE user_id = ?
            ORDER BY last_access DESC
            LIMIT ?
            """,
            (user_id, limit),
        ).fetchall()
        return [dict(r) for r in rows]


def _is_path_allowed(candidate: Path) -> bool:
    try:
        resolved = candidate.resolve()
    except Exception:
        return False
    for root in ALLOWED_LOCAL_ROOTS:
        try:
            if root.exists() and resolved.is_relative_to(root.resolve()):
                return True
        except Exception:
            continue
    return False


def search_local_files(query: str = "", limit: int = 25) -> list[dict[str, Any]]:
    """Search allowed local folders (Desktop, Documents, Downloads) safely."""
    q_lower = query.strip().lower()
    seen: set[str] = set()
    matches: list[dict[str, Any]] = []

    for root in ALLOWED_LOCAL_ROOTS:
        if not root.exists() or not root.is_dir():
            continue
        try:
            for item in root.rglob("*"):
                if len(matches) >= limit:
                    break
                if not item.is_file():
                    continue
                if any(part.startswith(".") or part in {"node_modules", "__pycache__", ".venv", "venv"} for part in item.parts):
                    continue
                resolved_str = str(item.resolve())
                if resolved_str in seen:
                    continue
                if q_lower and q_lower not in item.name.lower() and q_lower not in resolved_str.lower():
                    continue
                seen.add(resolved_str)
                stat = item.stat()
                matches.append({
                    "name": item.name,
                    "path": resolved_str,
                    "extension": item.suffix.lower(),
                    "supported": item.suffix.lower() in SUPPORTED_DOCUMENT_TYPES,
                    "size_bytes": stat.st_size,
                    "modified": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                    "folder": root.name,
                })
        except PermissionError:
            continue

    matches.sort(key=lambda f: f["modified"], reverse=True)
    return matches[:limit]


def load_allowed_local_file(file_path: str) -> tuple[str, bytes]:
    target = Path(file_path)
    if not target.exists() or not target.is_file():
        raise FileNotFoundError("File does not exist.")
    if not _is_path_allowed(target):
        raise PermissionError("Access restricted to Desktop, Documents, and Downloads folders.")
    if target.suffix.lower() not in SUPPORTED_DOCUMENT_TYPES:
        raise ValueError(f"Unsupported file type: {target.suffix}")
    raw = target.read_bytes()
    return target.name, raw
