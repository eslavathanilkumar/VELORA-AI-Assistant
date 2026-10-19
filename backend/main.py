
import asyncio
import os
from pathlib import Path
from typing import Literal

import httpx
from ddgs import DDGS
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field


# ---------------------------------------------------------
# Configuration
# ---------------------------------------------------------

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

load_dotenv(BASE_DIR / ".env")

APP_NAME = os.getenv("APP_NAME", "VELORA | Personal Intelligence System").strip()
OLLAMA_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip().rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:3b").strip()

MAX_MESSAGE_LENGTH = 4000
MAX_HISTORY_MESSAGES = 20
MAX_SEARCH_RESULTS = 5

SYSTEM_PROMPT = (
    "You are VELORA, a helpful AI assistant. "
    "Answer clearly and accurately. Use conversation history for "
    "follow-up questions. Never claim to perform actions you did not "
    "perform. When provided with web search snippets, use that supplied "
    "information. You are not being asked whether you can browse. "
    "Do not mention a training-data cutoff when search results are supplied. "
    "Do not invent facts or claim to have opened full webpages when you "
    "have only received search-result snippets."
)


# ---------------------------------------------------------
# FastAPI application
# ---------------------------------------------------------

app = FastAPI(
    title=APP_NAME,
    version="0.5.0",
)

app.mount(
    "/static",
    StaticFiles(directory=str(FRONTEND_DIR)),
    name="static",
)


# ---------------------------------------------------------
# Request models
# ---------------------------------------------------------

class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=MAX_MESSAGE_LENGTH)


class ChatRequest(BaseModel):
    message: str = Field(max_length=MAX_MESSAGE_LENGTH)
    history: list[ChatMessage] = Field(default_factory=list)


# ---------------------------------------------------------
# Web search
# ---------------------------------------------------------

def search_web(query: str) -> list[dict]:
    """Retrieve and normalize public web search results."""

    with DDGS(timeout=15) as client:
        results = client.text(
            query,
            max_results=MAX_SEARCH_RESULTS,
        )

    cleaned = []

    for result in results or []:
        title = str(result.get("title", "")).strip()
        url = str(result.get("href", "")).strip()
        snippet = str(result.get("body", "")).strip()

        if not url.startswith(("https://", "http://")):
            continue

        cleaned.append(
            {
                "title": title or "Untitled result",
                "url": url,
                "snippet": snippet or "No description available.",
            }
        )

    return cleaned


def get_search_query(message: str) -> str | None:
    """Recognize explicit web-search commands."""

    prefixes = (
        "search web for ",
        "search the web for ",
        "search online for ",
        "web search: ",
        "search web: ",
    )

    lowered = message.strip().lower()

    for prefix in prefixes:
        if lowered.startswith(prefix):
            query = message.strip()[len(prefix):].strip()
            return query or None

    return None


def build_search_fallback(
    query: str,
    results: list[dict],
) -> str:
    """Return search snippets directly without slow AI summarization."""

    lines = [
        f"Web search results for: {query}",
        "",
        (
            "These results are based on search-result snippets. "
            "I have not independently verified the full articles."
        ),
        "",
    ]

    for index, item in enumerate(results, start=1):
        lines.extend(
            [
                f"[{index}] {item['title']}",
                item["snippet"],
                f"Source: {item['url']}",
                "",
            ]
        )

    return "\n".join(lines).strip()


# ---------------------------------------------------------
# Local Ollama AI
# ---------------------------------------------------------

async def ask_ollama(messages: list[dict]) -> str:
    """Send a conversation to the local Ollama model."""

    payload = {
        "model": OLLAMA_MODEL,
        "messages": messages,
        "stream": False,
    }

    async with httpx.AsyncClient(timeout=120.0) as client:
        response = await client.post(
            f"{OLLAMA_URL}/api/chat",
            json=payload,
        )
        response.raise_for_status()
        data = response.json()

    return data.get("message", {}).get("content", "").strip()


# ---------------------------------------------------------
# Frontend route
# ---------------------------------------------------------

@app.get("/")
async def home():
    """Serve the VELORA frontend."""

    index_file = FRONTEND_DIR / "index.html"

    if not index_file.is_file():
        return {
            "status": "online",
            "message": "VELORA backend is running, but index.html was not found.",
        }

    return FileResponse(index_file)


# ---------------------------------------------------------
# Health endpoint
# ---------------------------------------------------------

@app.get("/api/health")
async def health():
    """Check backend and local Ollama availability."""

    ollama_available = False

    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            response = await client.get(
                f"{OLLAMA_URL}/api/tags"
            )
            response.raise_for_status()
            ollama_available = True

    except (httpx.HTTPError, ValueError):
        ollama_available = False

    return {
        "status": "online",
        "app": APP_NAME,
        "python_ai_model": OLLAMA_MODEL,
        "ollama_available": ollama_available,
        "web_search": "DuckDuckGo",
    }


# ---------------------------------------------------------
# Chat endpoint
# ---------------------------------------------------------

@app.post("/api/chat")
async def chat(request: ChatRequest):
    message = request.message.strip()

    if not message:
        return {"reply": "Please enter a message."}

    if len(message) > MAX_MESSAGE_LENGTH:
        return {
            "reply": "Please keep your message under 4,000 characters."
        }

    history = [
        item.model_dump()
        for item in request.history[-MAX_HISTORY_MESSAGES:]
        if item.content.strip()
    ]

    # Ensure the current user message is included exactly once.
    if (
        not history
        or history[-1]["role"] != "user"
        or history[-1]["content"].strip() != message
    ):
        history.append(
            {
                "role": "user",
                "content": message,
            }
        )

    history = history[-MAX_HISTORY_MESSAGES:]
    search_query = get_search_query(message)

    try:
        # -------------------------------------------------
        # Fast web search: no Ollama summarization
        # -------------------------------------------------

        if search_query:
            try:
                results = await asyncio.to_thread(
                    search_web,
                    search_query,
                )

            except Exception:
                return {
                    "reply": (
                        "I couldn't retrieve web search results right now. "
                        "Please check your internet connection and try again."
                    )
                }

            if not results:
                return {
                    "reply": (
                        "DuckDuckGo returned no results for this query. "
                        "Try different keywords or try again later."
                    )
                }

            # Return real snippets and source URLs directly.
            # This avoids waiting for slow local AI summarization.
            reply = build_search_fallback(
                search_query,
                results,
            )

            return {"reply": reply}

        # -------------------------------------------------
        # Normal conversation: continue using local Ollama
        # -------------------------------------------------

        messages = [
            {
                "role": "system",
                "content": SYSTEM_PROMPT,
            },
            *history,
        ]

        reply = await ask_ollama(messages)

        if not reply:
            return {
                "reply": (
                    "The local AI returned an empty response. "
                    "Please try again."
                )
            }

        return {"reply": reply}

    except httpx.ConnectError:
        return {
            "reply": (
                "I couldn't connect to the local AI service. "
                "Please make sure Ollama is running and try again."
            )
        }

    except httpx.HTTPStatusError as exc:
        return {
            "reply": (
                "The local AI service returned an error "
                f"(HTTP {exc.response.status_code}). "
                "Please try again."
            )
        }

    except httpx.TimeoutException:
        return {
            "reply": (
                "The local AI service took too long to respond. "
                "Please try again."
            )
        }

    except Exception:
        return {
            "reply": (
                "Something went wrong while processing your request. "
                "Please try again."
            )
        }
