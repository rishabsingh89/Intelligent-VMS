"""Production audit regressions using isolated storage and database state."""

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select, update
from sqlalchemy.exc import OperationalError, IntegrityError

from backend.app import main
from backend.app.core import config
from backend.app.database.session import create_database
from backend.app.models.recordings import segments, videos
from backend.app.models.users import users, user_sessions
from backend.tests.test_production_config import production_env
from backend.tests.test_recordings import client, settings
from backend.tests.test_retention import _seed_rtsp_segment


@pytest.mark.parametrize("key,value", [
    ("VMS_SECURE_COOKIE", "treu"),
    ("VMS_SCHEMA_MANAGED", "yes"),
    ("VMS_ENABLE_DOCS", "tru"),
    ("VMS_TRUSTED_PROXY_CIDRS", "not-a-network"),
    ("VMS_TRUSTED_PROXY_CIDRS", "0.0.0.0/0"),
    ("VMS_NETWORK_MBPS", "nan"),
    ("VMS_NETWORK_MBPS", "inf"),
    ("VMS_MAX_ADMITTED_CAMERAS", "-1"),
    ("VMS_MAX_RECORDERS", "-1"),
])
def test_invalid_security_or_capacity_config_rejected(production_env, key, value):
    production_env.setenv(key, value)
    with pytest.raises(RuntimeError):
        config.load_settings()


def test_managed_deployment_defaults_to_production(production_env):
    production_env.delenv("VMS_ENVIRONMENT")
    assert config.load_settings()["environment"] == "production"


@pytest.mark.parametrize("explicit_global", [False, True])
def test_zero_camera_count_caps_are_valid_in_production(production_env, explicit_global):
    production_env.setenv("VMS_MAX_RECORDERS", "0")
    if explicit_global:
        production_env.setenv("VMS_MAX_ADMITTED_CAMERAS", "0")
    settings = config.load_settings()
    assert settings["max_recorders"] == settings["max_admitted_cameras"] == 0
    assert settings["resource_thresholds"] == (75, 80, 85)


def test_docs_follow_settings_loaded_at_startup(settings, monkeypatch):
    settings.update(internal_test_tools=False, docs_enabled=False)
    monkeypatch.setenv("VMS_ENABLE_DOCS", "true")
    monkeypatch.setattr(main, "load_settings", lambda: settings)
    with TestClient(main.create_app()) as connection:
        assert connection.get("/docs").status_code == 404
        assert connection.get("/openapi.json").status_code == 404


def test_database_outage_is_sanitized_json(client, monkeypatch):
    def unavailable(*args, **kwargs):
        raise OperationalError("SELECT secret", {}, Exception("private database credentials"))

    monkeypatch.setattr(client.app.state.engine, "connect", unavailable)
    response = client.get("/api/health")
    assert response.status_code == 503
    assert response.json() == {"detail": "Database is temporarily unavailable"}
    assert response.headers["cache-control"] == "no-store"
    assert "private" not in response.text


@pytest.mark.parametrize("change", ["password", "disabled"])
def test_login_cannot_race_account_revocation(client, monkeypatch, change):
    engine = client.app.state.engine
    verify = main.verify_password

    def verify_then_revoke(password, encoded_hash):
        verified = verify(password, encoded_hash)
        with engine.begin() as connection:
            values = {"password_hash": main.hash_password("replacement-password")} if change == "password" else {"is_active": False}
            connection.execute(update(users).values(**values))
            connection.execute(delete(user_sessions))
        return verified

    monkeypatch.setattr(main, "verify_password", verify_then_revoke)
    # Exercise the rehash path too: a stale verification must not overwrite a reset.
    monkeypatch.setattr(main, "password_needs_rehash", lambda _: True)
    response = client.post("/api/auth/login", json={
        "username": "admin", "password": "test-operator-password",
    }, headers={"X-VMS-Request": "1"})
    assert response.status_code == 401
    assert "set-cookie" not in response.headers
    with engine.connect() as connection:
        assert connection.execute(select(user_sessions)).first() is None
        if change == "password":
            assert verify("replacement-password", connection.execute(select(users.c.password_hash)).scalar_one())


def test_managed_sqlite_keeps_foreign_key_enforcement(tmp_path, monkeypatch):
    url = "sqlite:///" + (tmp_path / "managed.db").as_posix()
    monkeypatch.setenv("VMS_SCHEMA_MANAGED", "false")
    engine = create_database(url)
    engine.dispose()
    monkeypatch.setenv("VMS_SCHEMA_MANAGED", "true")
    engine = create_database(url)
    try:
        with pytest.raises(IntegrityError), engine.begin() as connection:
            connection.execute(segments.insert().values(
                id="orphan", video_id="missing", number=0, start_seconds=0,
                end_seconds=1, duration_seconds=1, bytes=1, relative_path="missing.mp4",
            ))
    finally:
        engine.dispose()


def test_retention_preserves_recording_protected_after_candidate_query(client, settings, monkeypatch):
    from backend.app.services.recordings import set_video_protection
    from services.recording_engine import retention

    engine = client.app.state.engine
    video_id, path = _seed_rtsp_segment(engine, settings["storage"], age_days=10)
    disk_usage = retention.shutil.disk_usage

    def protect_before_deletion(root):
        # The candidate SELECT has finished, but no file has been removed yet.
        assert set_video_protection(engine, video_id, True)
        return disk_usage(root)

    monkeypatch.setattr(retention.shutil, "disk_usage", protect_before_deletion)
    retention.retention_cycle(engine, dict(
        storage=settings["storage"], retention_days=1,
        min_free_bytes=0, retention_free_high_bytes=0,
    ))
    with engine.connect() as connection:
        assert connection.execute(select(videos.c.protected).where(videos.c.id == video_id)).scalar_one()
    assert path.is_file(), "Protection was acknowledged, but retention deleted the recording file"
