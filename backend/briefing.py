from __future__ import annotations

import asyncio
from datetime import datetime
from typing import Any

import httpx

from .automation import get_system_telemetry
from .database import db_session
from .llm import ask_ollama
from .memory import list_memories
from .research import search_news


async def fetch_weather(city: str = "auto") -> dict[str, Any]:
    """Fetch live weather without requiring an API key."""
    target = "" if city.lower() in {"", "auto"} else city.strip()
    url = f"https://wttr.in/{target}?format=j1" if target else "https://wttr.in/?format=j1"
    try:
        async with httpx.AsyncClient(timeout=5.0, headers={"User-Agent": "VELORA/2.0"}) as client:
            resp = await client.get(url)
            resp.raise_for_status()
            data = resp.json()
            current = data.get("current_condition", [{}])[0]
            nearest = data.get("nearest_area", [{}])[0]
            area_name = nearest.get("areaName", [{}])[0].get("value", target or "Local Area")
            desc = current.get("weatherDesc", [{}])[0].get("value", "Clear")
            return {
                "available": True,
                "location": area_name,
                "temp_c": current.get("temp_C", "--"),
                "feels_like_c": current.get("FeelsLikeC", "--"),
                "humidity": current.get("humidity", "--"),
                "condition": desc,
            }
    except Exception:
        return {
            "available": False,
            "location": target or "Offline",
            "temp_c": "--",
            "condition": "Weather unavailable offline",
        }


async def generate_daily_briefing(user: dict[str, Any]) -> dict[str, Any]:
    """Assemble weather, headlines, reminders, telemetry, and an AI executive summary."""
    now = datetime.now()
    hour = now.hour
    if hour < 12:
        greeting = "Good morning"
    elif hour < 17:
        greeting = "Good afternoon"
    else:
        greeting = "Good evening"

    prefs = user.get("preferences", {})
    city = str(prefs.get("city", "auto"))
    topics = prefs.get("briefing_topics") or ["technology", "AI"]
    topic_query = " ".join(str(t) for t in topics[:2])

    weather_task = fetch_weather(city)
    news_task = asyncio.to_thread(search_news, topic_query, 4)
    telemetry = get_system_telemetry()

    with db_session() as conn:
        reminders = [
            dict(r)
            for r in conn.execute(
                "SELECT id, title, due_at, completed FROM reminders WHERE user_id = ? AND completed = 0 ORDER BY id DESC LIMIT 8",
                (user["id"],),
            ).fetchall()
        ]

    memories = list_memories(user["id"], limit=5)
    weather, headlines = await asyncio.gather(weather_task, news_task)

    summary_lines = [
        f"{greeting}, {user['display_name']}. Today is {now.strftime('%A, %B %d, %Y')}, {now.strftime('%I:%M %p')}.",
    ]
    if weather.get("available"):
        summary_lines.append(
            f"Weather in {weather['location']}: {weather['temp_c']}°C, {weather['condition']} (feels like {weather['feels_like_c']}°C)."
        )
    summary_lines.append(
        f"PC System Status: CPU {telemetry['cpu_percent']}%, RAM {telemetry['memory_percent']}%, Disk {telemetry['disk_percent']}%."
    )
    if reminders:
        summary_lines.append("Pending tasks: " + "; ".join(r["title"] for r in reminders[:4]) + ".")
    else:
        summary_lines.append("You have no pending reminders.")

    ai_brief = ""
    try:
        headline_text = "\n".join(f"- {h['title']}" for h in headlines[:4]) or "No headlines fetched."
        prompt = [
            {
                "role": "system",
                "content": (
                    "You are VELORA delivering a crisp futuristic executive daily briefing. "
                    "Keep it to 4-6 clear sentences suitable for reading aloud."
                ),
            },
            {
                "role": "user",
                "content": (
                    "\n".join(summary_lines)
                    + f"\n\nTop Headlines:\n{headline_text}\n\nUser Notes:\n"
                    + "\n".join(f"- {m['content']}" for m in memories[:3])
                ),
            },
        ]
        ai_brief = await ask_ollama(prompt, timeout=25.0)
    except Exception:
        ai_brief = ""

    return {
        "greeting": f"{greeting}, {user['display_name']}",
        "date_label": now.strftime("%A, %B %d, %Y"),
        "time_label": now.strftime("%I:%M %p"),
        "weather": weather,
        "headlines": headlines[:4],
        "reminders": reminders,
        "telemetry": telemetry,
        "memory_highlights": memories[:3],
        "summary_text": ai_brief or " ".join(summary_lines),
    }
