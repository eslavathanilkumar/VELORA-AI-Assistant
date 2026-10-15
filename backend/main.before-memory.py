
from pathlib import Path

import httpx
from dotenv import load_dotenv
from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"

load_dotenv(BASE_DIR / ".env")

APP_NAME = "VELORA | Personal Intelligence System"
OLLAMA_URL = "http://127.0.0.1:11434"
OLLAMA_MODEL = "llama3.2:3b"

app = FastAPI(title=APP_NAME, version="0.1.0")

app.mount(
    "/static",
    StaticFiles(directory=FRONTEND_DIR),
    name="static",
)


class ChatRequest(BaseModel):
    message: str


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
    }


@app.post("/api/chat")
async def chat(request: ChatRequest):
    message = request.message.strip()

    if not message:
        return {"reply": "Please enter a message."}

    if len(message) > 4000:
        return {"reply": "Please keep your message under 4,000 characters."}

    payload = {
        "model": OLLAMA_MODEL,
        "messages": [
            {
                "role": "system",
                "content": (
                    "You are VELORA, a calm, intelligent, and professional "
                    "assistant. Be clear, practical, and concise. "
                    "Never claim to have performed an action you "
                    "have not actually performed."
                ),
            },
            {"role": "user", "content": message},
        ],
        "stream": False,
    }

    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            response = await client.post(
                f"{OLLAMA_URL}/api/chat",
                json=payload,
            )
            response.raise_for_status()
            data = response.json()

        return {"reply": data["message"]["content"]}

    except httpx.ConnectError:
        return {
            "reply": (
                "Your JARVIS interface is running, but the local AI "
                "is not connected yet. We will set up Ollama next."
            )
        }
    except httpx.HTTPStatusError:
        return {
            "reply": (
                "The AI model could not respond. Check that Ollama "
                "is running and the required model is installed."
            )
        }
    except (httpx.HTTPError, KeyError, ValueError):
        return {
            "reply": (
                "I could not complete that request. Please try again."
            )
        }
