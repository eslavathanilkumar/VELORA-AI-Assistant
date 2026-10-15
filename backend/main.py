
import asyncio
from pathlib import Path
from typing import Literal

import httpx
from ddgs import DDGS
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

load_dotenv(BASE_DIR / ".env")

APP_NAME = "VELORA | Personal Intelligence System"
OLLAMA_URL = "http://127.0.0.1:11434"
OLLAMA_MODEL = "llama3.2:3b"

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
    "Do not invent facts or claim to have opened full web pages."
)

app = FastAPI(title=APP_NAME, version="0.5.0")

app.mount(
    "/static",
    StaticFiles(directory=FRONTEND_DIR),
    name="static",
)


class ChatMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str = Field(max_length=MAX_MESSAGE_LENGTH)


class ChatRequest(BaseModel):
    message: str = Field(max_length=MAX_MESSAGE_LENGTH)
    history: list[ChatMessage] = Field(default_factory=list)


def search_web(query: str) -> list[dict]:
    """Retrieve public web search results."""
    with DDGS(timeout=15) as client:
        results = client.text(query, max_results=MAX_SEARCH_RESULTS)

    cleaned = []

    for result in results or []:
        title = str(result.get("title", "")).strip()
        url = str(result.get("href", "")).strip()
        snippet = str(result.get("body", "")).strip()

        if title and url.startswith(("https://", "http://")):
            cleaned.append({
                "title": title[:300],
                "url": url[:1500],
                "snippet": snippet[:1200],
            })

    return cleaned


def get_search_query(message: str) -> str | None:
    prefixes = (
        "search web for ",
        "search the web for ",
        "search online for ",
        "web search: ",
        "search web: ",
    )

    normalized = message.strip()

    for prefix in prefixes:
        if normalized.lower().startswith(prefix):
            return normalized[len(prefix):].strip() or None

    return None


async def ask_ollama(messages: list[dict]) -> str:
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


def is_unhelpful_summary(reply: str) -> bool:
    """Detect common model refusals that ignore supplied search results."""
    text = reply.lower()

    refusal_phrases = (
        "my training data",
        "training data only goes",
        "i don't have direct access to web",
        "i do not have direct access to web",
        "i cannot browse the internet",
        "i can't browse the internet",
        "i don't have the ability to browse",
        "i do not have the ability to browse",
        "i cannot access current events",
        "i can't access current events",
    )

    return not reply.strip() or any(
        phrase in text for phrase in refusal_phrases
    )


def build_search_fallback(query: str, results: list[dict]) -> str:
    """Present retrieved snippets directly when AI summarization fails."""
    lines = [
        f"Here are the web search results I found for: {query}",
        "",
        "The following information comes from search-result snippets. "
        "I have not independently verified the full articles.",
        "",
    ]

    for index, item in enumerate(results, start=1):
        lines.extend([
            f"[{index}] {item['title']}",
            item["snippet"] or "No preview snippet was provided.",
            f"Source: {item['url']}",
            "",
        ])

    return "\n".join(lines).strip()


@app.get("/")
async def home():
    return FileResponse(FRONTEND_DIR / "index.html")


@app.get("/api/health")
async def health():
    ollama_available = False

    try:
        async with httpx.AsyncClient(timeout=2.0) as client:
            response = await client.get(f"{OLLAMA_URL}/api/tags")
            ollama_available = response.status_code == 200
    except httpx.HTTPError:
        pass

    return {
        "status": "online",
        "app": APP_NAME,
        "python_ai_model": OLLAMA_MODEL,
        "ollama_available": ollama_available,
        "web_search": "DuckDuckGo",
    }


@app.post("/api/chat")
async def chat(request: ChatRequest):
    message = request.message.strip()

    if not message:
        return {"reply": "Please enter a message."}

    if len(message) > MAX_MESSAGE_LENGTH:
        return {"reply": "Please keep your message under 4,000 characters."}

    history = [
        item.model_dump()
        for item in request.history[-MAX_HISTORY_MESSAGES:]
        if item.content.strip()
    ]

    if (
        not history
        or history[-1]["role"] != "user"
        or history[-1]["content"].strip() != message
    ):
        history.append({"role": "user", "content": message})

    history = history[-MAX_HISTORY_MESSAGES:]
    search_query = get_search_query(message)

    try:
        if search_query:
            results = await asyncio.to_thread(search_web, search_query)

            if not results:
                return {
                    "reply": (
                        "DuckDuckGo returned no results for this query. "
                        "Try different keywords or try again later."
                    )
                }

            formatted_results = "\n\n".join(
                f"[{index}] {item['title']}\n"
                f"URL: {item['url']}\n"
                f"Snippet: {item['snippet']}"
                for index, item in enumerate(results, start=1)
            )

            messages = [
                {
                    "role": "system",
                    "content": (
                        SYSTEM_PROMPT
                        + "\nYour task is to summarize the supplied "
                        "search results. Write a short summary using only "
                        "the evidence in the snippets. If the snippets "
                        "are insufficient, say so briefly. Never deny "
                        "having web access because results are supplied."
                    ),
                },
                *history[:-1],
                {
                    "role": "user",
                    "content": (
                        f"Search query: {search_query}\n\n"
                        f"Retrieved web results:\n{formatted_results}\n\n"
                        "Summarize the relevant findings and cite sources "
                        "using their bracketed numbers."
                    ),
                },
            ]

            # Always retain a reliable answer built from actual results.
            fallback = build_search_fallback(search_query, results)

            try:
                summary = await ask_ollama(messages)

                if is_unhelpful_summary(summary):
                    reply = fallback
                else:
                    sources = "\n\nSources:\n" + "\n".join(
                        f"[{index}] {item['title']}\n{item['url']}"
                        for index, item in enumerate(results, start=1)
                    )
                    reply = summary + sources

            except (httpx.HTTPError, ValueError, KeyError):
                reply = fallback

            return {"reply": reply}

        # Normal conversation continues to use local Ollama.
        messages = [
            {"role": "system", "content": SYSTEM_PROMPT},
            *history,
        ]

        reply = await ask_ollama(messages)

        if not reply:
            return {
                "reply": (
                    "The local AI returned an empty response. Please try again."
                )
            }

        return {"reply": reply}

    except httpx.ConnectError:
        return {
            "reply": (
                "VELORA is running, but Ollama is unreachable. "
                "Please check that Ollama is running."
            )
        }
    except httpx.HTTPStatusError:
        return {
            "reply": (
                "Ollama returned an error. Check that llama3.2:3b "
                "is installed and available."
            )
        }
    except Exception as exc:
        print(f"VELORA request error: {type(exc).__name__}: {exc}")
        return {
            "reply": (
                "The request failed. Check your internet connection "
                "for web search, then try again."
            )
        }
