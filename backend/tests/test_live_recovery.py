"""Live recovery remains active without the recording supervisor."""
from threading import Event
from types import SimpleNamespace

import pytest

from fastapi.testclient import TestClient

import backend.app.main as main
from backend.tests.test_recordings import settings
from backend.app.services.rtsp import create_rtsp_camera, get_rtsp_camera


@pytest.mark.parametrize("admit_new", [False, True])
def test_media_mode_reconciles_without_recorder(settings, monkeypatch, admit_new):
    settings.update(mediamtx_api_url="http://unused.invalid:9997",
                    mediamtx_api_user="test", mediamtx_api_password="test")
    recovered = Event()
    calls = []
    started = []
    original_reconcile = main.reconcile_sources

    def reconcile(engine, config, hub, **options):
        calls.append(options)
        original_reconcile(engine, config, hub, **options)
        recovered.set()

    monkeypatch.setattr(main, "reconcile_sources", reconcile)
    monkeypatch.setattr(main.MediaMTXHub, "start", lambda self, camera_id: started.append(camera_id))
    monkeypatch.setattr(main, "ResourceGuard", lambda _: SimpleNamespace(snapshot=lambda: {"admit_new": admit_new}))
    with TestClient(main.create_app(settings)) as client:
        camera_id = create_rtsp_camera(client.app.state.engine, settings["session_secret"],
                                       "Queued gate", "", "rtsp://192.168.50.10/live")
        assert recovered.wait(25), "Media-mode API must supervise live sources"
        assert get_rtsp_camera(client.app.state.engine, camera_id)["status"] == ("running" if admit_new else "pending")
        assert started == ([camera_id] if admit_new else [])
    assert calls
    assert all(call["admit_new"] is admit_new for call in calls)
