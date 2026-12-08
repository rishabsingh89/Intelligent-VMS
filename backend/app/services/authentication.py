"""JWT authentication backed by revocable database sessions."""
import hashlib
import hmac
from pathlib import Path
import time

import jwt
import psutil

SESSION_SECONDS = 8 * 3600
ISSUER = "intelligent-vms"
AUDIENCE = "vms-browser"


def authentication_start_time():
    # All Uvicorn workers in a Docker container share the same PID 1 lifetime.
    # Native worker pools use their common server parent, not each worker's start.
    process = psutil.Process(1) if Path("/.dockerenv").exists() else psutil.Process()
    started = process.create_time()
    if process.pid != 1:
        for parent in process.parents():
            try:
                command = " ".join(parent.cmdline())
                if any(server in command for server in ("uvicorn", "gunicorn", "backend.app.main")):
                    started = min(started, parent.create_time())
            except (psutil.AccessDenied, psutil.NoSuchProcess):
                continue
    return started


def signing_key(secret):
    # Domain separation: never reuse the camera-encryption key as the JWT key.
    return hmac.new(secret.encode(), b"vms-jwt-signing-v1", hashlib.sha256).digest()


def issue_token(secret, user_id, session_id):
    now = int(time.time())
    return jwt.encode({
        "iss": ISSUER, "aud": AUDIENCE, "sub": user_id, "jti": session_id,
        "iat": now, "nbf": now, "exp": now + SESSION_SECONDS,
    }, signing_key(secret), algorithm="HS256")


def read_token(secret, token):
    if not isinstance(token, str) or len(token) > 4096:
        raise jwt.InvalidTokenError("Invalid token")
    claims = jwt.decode(token, signing_key(secret), algorithms=["HS256"],
                        issuer=ISSUER, audience=AUDIENCE,
                        options={"require": ["iss", "aud", "sub", "jti", "iat", "nbf", "exp"]})
    if not claims["sub"] or not claims["jti"]:
        raise jwt.InvalidTokenError("Invalid identity")
    return claims
