from __future__ import annotations

import asyncio
import html
import re
from typing import Any

import httpx
from ddgs import DDGS

from .config import MAX_SEARCH_RESULTS
from .llm import ask_ollama


def search_web(query: str, max_results: int = MAX_SEARCH_RESULTS) -> list[dict[str, str]]:
    """Retrieve and normalize public web search results via DuckDuckGo."""
    with DDGS(timeout=15) as client:
        results = client.text(query, max_results=max_results)

    cleaned: list[dict[str, str]] = []
    for result in results or []:
        title = str(result.get("title", "")).strip()
        url = str(result.get("href", "")).strip()
        snippet = str(result.get("body", "")).strip()

        if not url.startswith(("https://", "http://")):
            continue

        cleaned.append({
            "title": title or "Untitled result",
            "url": url,
            "snippet": snippet or "No description available.",
        })
    return cleaned


def search_news(query: str = "world technology AI", max_results: int = 5) -> list[dict[str, str]]:
    """Retrieve latest headlines via DuckDuckGo news/text."""
    try:
        with DDGS(timeout=10) as client:
            results = client.news(query, max_results=max_results)
        cleaned = []
        for item in results or []:
            title = str(item.get("title", "")).strip()
            url = str(item.get("url", "") or item.get("href", "")).strip()
            body = str(item.get("body", "")).strip()
            source = str(item.get("source", "")).strip()
            if title:
                cleaned.append({
                    "title": title,
                    "url": url,
                    "snippet": body,
                    "source": source,
                })
        if cleaned:
            return cleaned
    except Exception:
        pass
    return search_web(f"{query} latest news", max_results=max_results)


def get_search_query(message: str) -> tuple[str | None, bool]:
    """Return (query, deep_mode) if the message requests web research."""
    cleaned = message.strip()
    lower = cleaned.lower()

    deep_prefixes = (
        "research ",
        "deep research ",
        "investigate ",
        "web research:",
        "deep search ",
    )
    for prefix in deep_prefixes:
        if lower.startswith(prefix):
            q = cleaned[len(prefix) :].strip()
            return (q or None), True

    quick_prefixes = (
        "search web for ",
        "search the web for ",
        "search online for ",
        "web search:",
        "search web:",
        "search for ",
        "google ",
        "look up ",
    )
    for prefix in quick_prefixes:
        if lower.startswith(prefix):
            q = cleaned[len(prefix) :].strip()
            return (q or None), False

    return None, False


def _strip_html(raw_html: str) -> str:
    text = re.sub(r"(?is)<(script|style|noscript|svg|header|footer|nav).*?>.*?</\1>", " ", raw_html)
    text = re.sub(r"(?s)<[^>]+>", " ", text)
    text = html.unescape(text)
    text = re.sub(r"\s+", " ", text).strip()
    return text[:3500]


async def fetch_page_excerpt(url: str) -> str:
    """Safely fetch a public HTTP(S) webpage excerpt for deep research."""
    try:
        async with httpx.AsyncClient(
            timeout=6.0,
            follow_redirects=True,
            headers={"User-Agent": "VELORA-Research-Bot/2.0"},
        ) as client:
            resp = await client.get(url)
            if resp.status_code != 200:
                return ""
            ctype = resp.headers.get("content-type", "")
            if "html" not in ctype and "text" not in ctype:
                return ""
            return _strip_html(resp.text)
    except Exception:
        return ""


def format_sources_block(query: str, results: list[dict[str, str]]) -> str:
    lines = [f"Sources:"]
    for idx, res in enumerate(results, start=1):
        lines.append(f"[{idx}] {res['title']} {res['url']}")
    return "\n".join(lines)


async def run_web_research(query: str, deep: bool = False) -> dict[str, Any]:
    """Perform search, optionally extract top pages, and synthesize with Ollama."""
    results = await asyncio.to_thread(search_web, query, MAX_SEARCH_RESULTS)
    if not results:
        return {
            "reply": f"No web results were returned for '{query}'. Try rephrasing your query.",
            "sources": [],
        }

    excerpts: list[str] = []
    if deep:
        fetched = await asyncio.gather(
            *(fetch_page_excerpt(r["url"]) for r in results[:3]),
            return_exceptions=True,
        )
        for idx, res in enumerate(results[:3]):
            page_txt = fetched[idx] if isinstance(fetched[idx], str) else ""
            excerpts.append(
                f"[{idx + 1}] {res['title']} ({res['url']})\n"
                f"Snippet: {res['snippet']}\n"
                + (f"Excerpt: {page_txt[:1500]}" if page_txt else "")
            )
    else:
        for idx, res in enumerate(results):
            excerpts.append(
                f"[{idx + 1}] {res['title']} ({res['url']})\nSnippet: {res['snippet']}"
            )

    sources_block = format_sources_block(query, results)

    # Attempt concise AI synthesis; fall back to crisp structured snippets if Ollama is offline.
    try:
        synthesis_prompt = [
            {
                "role": "system",
                "content": (
                    "You are VELORA Web Research Engine. Synthesize an accurate, well-structured answer "
                    "using ONLY the provided search findings. Cite claims using [1], [2], etc. "
                    "Keep it concise and factual. Do not invent facts."
                ),
            },
            {
                "role": "user",
                "content": f"Research query: {query}\n\nFindings:\n" + "\n\n".join(excerpts),
            },
        ]
        summary = await ask_ollama(synthesis_prompt, timeout=35.0)
        if summary:
            return {
                "reply": f"{summary}\n\n{sources_block}",
                "sources": results,
            }
    except Exception:
        pass

    snippet_lines = [f"Web research findings for: {query}", ""]
    for idx, res in enumerate(results, start=1):
        snippet_lines.append(f"[{idx}] {res['title']}: {res['snippet']}")
    snippet_lines.extend(["", sources_block])
    return {
        "reply": "\n".join(snippet_lines),
        "sources": results,
    }
