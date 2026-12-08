import time

import jwt
import pytest
from fastapi.testclient import TestClient
from itsdangerous import URLSafeTimedSerializer

from backend.app.main import create_app
from backend.app.services.authentication import AUDIENCE, ISSUER, read_token, signing_key
from backend.tests.test_recordings import client, settings, sign_in

HEADERS = {"X-VMS-Request": "1"}


def test_login_issues_jwt_and_logout_revokes_replay(client):
    sign_in(client)
    token = client.cookies.get("vms_session")
    claims = read_token(client.app.state.settings["session_secret"], token)
    assert claims["sub"] == client.get("/api/auth/session").json()["id"]
    assert claims["exp"] - claims["iat"] == 8 * 3600
    assert client.post("/api/auth/logout", headers=HEADERS).status_code == 200
    client.cookies.set("vms_session", token)
    assert client.get("/api/cameras").status_code == 401


def test_logout_is_idempotent_but_requires_write_header(client):
    assert client.post("/api/auth/logout").status_code == 403
    client.cookies.set("vms_session", "invalid-or-expired-cookie")
    response = client.post("/api/auth/logout", headers=HEADERS)
    assert response.status_code == 200
    assert "Max-Age=0" in response.headers["set-cookie"]


@pytest.mark.parametrize("changes", [
    {"exp": 1}, {"nbf": int(time.time()) + 3600}, {"iss": "another-app"},
    {"aud": "another-client"}, {"sub": "wrong-user"}, {"jti": "unknown-session"},
])
def test_jwt_claims_are_enforced(client, changes):
    sign_in(client)
    secret = client.app.state.settings["session_secret"]
    claims = read_token(secret, client.cookies.get("vms_session"))
    claims.update(changes)
    client.cookies.clear()
    client.cookies.set("vms_session", jwt.encode(claims, signing_key(secret), algorithm="HS256"))
    assert client.get("/api/cameras").status_code == 401


def test_unsigned_tampered_and_legacy_tokens_rejected(client):
    sign_in(client)
    secret = client.app.state.settings["session_secret"]
    token = client.cookies.get("vms_session")
    claims = read_token(secret, token)
    for invalid in [
        jwt.encode(claims, "", algorithm="none"),
        jwt.encode(claims, b"incorrect-signing-key" * 3, algorithm="HS256"),
        URLSafeTimedSerializer(secret, salt="vms-operator").dumps({"session_id": claims["jti"]}),
        jwt.encode({"iss": ISSUER, "aud": AUDIENCE}, signing_key(secret), algorithm="HS256"),
    ]:
        client.cookies.clear()
        client.cookies.set("vms_session", invalid)
        assert client.get("/api/auth/session").status_code == 401


def test_restart_revokes_old_sessions_and_late_worker_preserves_new_login(settings, monkeypatch):
    boot = time.time()
    monkeypatch.setattr("backend.app.main.authentication_start_time", lambda: boot)
    with TestClient(create_app(settings)) as first:
        sign_in(first)
        old = first.cookies.get("vms_session")
    boot = time.time()
    with TestClient(create_app(settings)) as restarted:
        restarted.cookies.set("vms_session", old)
        assert restarted.get("/api/auth/session").status_code == 401
        restarted.cookies.clear()
        sign_in(restarted)
        fresh = restarted.cookies.get("vms_session")
        with TestClient(create_app(settings)) as another_worker:
            another_worker.cookies.set("vms_session", fresh)
            assert another_worker.get("/api/auth/session").status_code == 200
