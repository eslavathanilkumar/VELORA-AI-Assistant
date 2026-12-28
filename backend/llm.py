from __future__ import annotations

import json
from typing import AsyncIterator

import httpx

from .config import OLLAMA_MODEL, OLLAMA_URL

OLLAMA_OPTIONS = {
    "num_ctx": 2048,
    "num_predict": 320,
    "temperature": 0.6,
}


async def ask_ollama(messages: list[dict], timeout: float = 60.0) -> str:
    """Send chat messages to the local Ollama model with warm memory retention."""
    async with httpx.AsyncClient(timeout=timeout) as client:
        response = await client.post(
            f"{OLLAMA_URL}/api/chat",
            json={
                "model": OLLAMA_MODEL,
                "messages": messages,
                "stream": False,
                "keep_alive": "30m",
                "options": OLLAMA_OPTIONS,
            },
        )
        response.raise_for_status()
        data = response.json()
    return str(data.get("message", {}).get("content", "")).strip()


async def stream_ollama(messages: list[dict], timeout: float = 90.0) -> AsyncIterator[str]:
    """Stream response tokens from local Ollama for instant responsiveness."""
    async with httpx.AsyncClient(timeout=timeout) as client:
        async with client.stream(
            "POST",
            f"{OLLAMA_URL}/api/chat",
            json={
                "model": OLLAMA_MODEL,
                "messages": messages,
                "stream": True,
                "keep_alive": "30m",
                "options": OLLAMA_OPTIONS,
            },
        ) as response:
            response.raise_for_status()
            async for line in response.aiter_lines():
                if not line:
                    continue
                try:
                    chunk = json.loads(line)
                except json.JSONDecodeError:
                    continue
                token = chunk.get("message", {}).get("content", "")
                if token:
                    yield token
                if chunk.get("done"):
                    break


async def warmup_ollama() -> None:
    """Pre-load the local model into memory so the first prompt replies quickly."""
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            await client.post(
                f"{OLLAMA_URL}/api/chat",
                json={
                    "model": OLLAMA_MODEL,
                    "messages": [],
                    "keep_alive": "30m",
                },
            )
    except Exception:
        pass


async def check_ollama_status() -> tuple[bool, list[str]]:
    """Return (is_available, installed_models)."""
    try:
        async with httpx.AsyncClient(timeout=2.5) as client:
            response = await client.get(f"{OLLAMA_URL}/api/tags")
            response.raise_for_status()
            data = response.json()
            models = [m.get("name", "") for m in data.get("models", []) if m.get("name")]
            return True, models
    except Exception:
        return False, []
