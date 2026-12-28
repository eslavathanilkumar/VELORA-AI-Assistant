from __future__ import annotations

import ipaddress
import os
import socket
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = BASE_DIR / "frontend"
DATA_DIR = BASE_DIR / "data"
SCREENSHOT_DIR = DATA_DIR / "screenshots"
CERT_DIR = DATA_DIR / "certs"
DB_PATH = DATA_DIR / "velora.db"

for directory in (DATA_DIR, SCREENSHOT_DIR, CERT_DIR):
    directory.mkdir(parents=True, exist_ok=True)

load_dotenv(BASE_DIR / ".env")

APP_NAME = os.getenv("APP_NAME", "VELORA | Personal Intelligence System").strip()
if not APP_NAME or APP_NAME.upper().startswith("JARVIS"):
    APP_NAME = "VELORA | Personal Intelligence System"

APP_VERSION = "2.0.0"
OLLAMA_URL = os.getenv("OLLAMA_BASE_URL", "http://127.0.0.1:11434").strip().rstrip("/")
OLLAMA_MODEL = os.getenv("OLLAMA_MODEL", "llama3.2:3b").strip()
DEFAULT_CITY = os.getenv("VELORA_CITY", "auto").strip()
SECRET_KEY_FILE = DATA_DIR / ".secret.key"

HTTP_PORT = int(os.getenv("VELORA_PORT", "8000"))
HTTPS_PORT = int(os.getenv("VELORA_HTTPS_PORT", "8443"))

MAX_MESSAGE_LENGTH = 4000
MAX_HISTORY_MESSAGES = 24
MAX_SEARCH_RESULTS = 6
MAX_DOCUMENT_BYTES = 15 * 1024 * 1024
MAX_DOCUMENT_CHARS = 60000

SUPPORTED_DOCUMENT_TYPES = {
    ".pdf",
    ".txt",
    ".md",
    ".docx",
    ".csv",
    ".xlsx",
    ".xlsm",
    ".json",
    ".py",
    ".js",
    ".html",
    ".css",
    ".log",
}

ALLOWED_LOCAL_ROOTS = [
    Path.home() / "Desktop",
    Path.home() / "OneDrive" / "Desktop",
    Path.home() / "Documents",
    Path.home() / "OneDrive" / "Documents",
    Path.home() / "Downloads",
]


def get_secret_key() -> str:
    """Load or generate a persistent HMAC secret key for session tokens."""
    env_key = os.getenv("VELORA_SECRET_KEY", "").strip()
    if env_key:
        return env_key
    if SECRET_KEY_FILE.exists():
        stored = SECRET_KEY_FILE.read_text(encoding="utf-8").strip()
        if stored:
            return stored
    import secrets
    generated = secrets.token_hex(32)
    SECRET_KEY_FILE.write_text(generated, encoding="utf-8")
    return generated


def get_lan_ip() -> str:
    """Detect the primary LAN IPv4 address for PC-to-Android linking."""
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.connect(("8.8.8.8", 80))
        ip = sock.getsockname()[0]
        if ip and not ip.startswith("127."):
            return ip
    except OSError:
        pass
    finally:
        sock.close()

    try:
        hostname_ip = socket.gethostbyname(socket.gethostname())
        if hostname_ip and not hostname_ip.startswith("127."):
            return hostname_ip
    except OSError:
        pass
    return "127.0.0.1"


def ensure_tls_certs(lan_ip: str | None = None) -> tuple[Path, Path] | None:
    """Generate a self-signed local TLS certificate for LAN HTTPS mobile voice/PWA support."""
    cert_path = CERT_DIR / "velora.crt"
    key_path = CERT_DIR / "velora.key"
    ip_marker = CERT_DIR / "lan_ip.txt"
    current_ip = lan_ip or get_lan_ip()

    if (
        cert_path.exists()
        and key_path.exists()
        and ip_marker.exists()
        and ip_marker.read_text(encoding="utf-8").strip() == current_ip
    ):
        return cert_path, key_path

    try:
        from cryptography import x509
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import rsa
        from cryptography.x509.oid import NameOID
    except ImportError:
        return None

    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    subject = issuer = x509.Name([
        x509.NameAttribute(NameOID.COMMON_NAME, "VELORA Local Intelligence"),
        x509.NameAttribute(NameOID.ORGANIZATION_NAME, "VELORA Personal AI"),
    ])

    san_entries: list[x509.GeneralName] = [
        x509.DNSName("localhost"),
        x509.IPAddress(ipaddress.ip_address("127.0.0.1")),
    ]
    try:
        parsed_ip = ipaddress.ip_address(current_ip)
        if current_ip != "127.0.0.1":
            san_entries.append(x509.IPAddress(parsed_ip))
    except ValueError:
        pass

    now = datetime.now(timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(subject)
        .issuer_name(issuer)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - timedelta(days=1))
        .not_valid_after(now + timedelta(days=825))
        .add_extension(x509.SubjectAlternativeName(san_entries), critical=False)
        .sign(key, hashes.SHA256())
    )

    key_path.write_bytes(
        key.private_bytes(
            encoding=serialization.Encoding.PEM,
            format=serialization.PrivateFormat.TraditionalOpenSSL,
            encryption_algorithm=serialization.NoEncryption(),
        )
    )
    cert_path.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    ip_marker.write_text(current_ip, encoding="utf-8")
    return cert_path, key_path
