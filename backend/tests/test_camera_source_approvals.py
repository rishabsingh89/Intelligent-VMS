from types import SimpleNamespace

import pytest
from sqlalchemy import select, update

from backend.tests.test_product_boundary import product
from backend.app.models.recordings import rtsp_cameras, camera_source_approvals
from backend.app.services.camera_sources import approvable_source, stored_source_allowed
from backend.app.services.rtsp import MediaMTXHub, cipher, update_rtsp_camera
from services.recording_engine.rtsp_recorder import reconcile_sources


def test_city_camera_approval_survives_recorder_with_old_networks(product):
    source = "rtsp://operator:private@10.0.196.11/live"
    preview = "rtsp://operator:private@192.168.77.12/sub"
    response = product.post('/api/cameras/rtsp', headers={'X-VMS-Request':'1'},
                            json={'name':'City camera','url':source,'preview_url':preview})
    assert response.status_code == 201
    camera_id = response.json()['id']
    state = product.app.state
    settings = {**state.settings, 'camera_networks': []}
    assert stored_source_allowed(state.engine, settings, camera_id, source)
    assert stored_source_allowed(state.engine, settings, camera_id, preview)
    assert not stored_source_allowed(state.engine, settings, camera_id, source + 'changed')
    assert not stored_source_allowed(state.engine, settings, 'different-camera', source)
    with state.engine.connect() as connection:
        approvals = connection.execute(select(camera_source_approvals)).mappings().all()
    assert len(approvals) == 2
    assert all(row['approved_by'] and 'private' not in str(row) for row in approvals)
    started, stopped = [], []
    hub = SimpleNamespace(start=started.append, stop=stopped.append)
    update_rtsp_camera(state.engine, camera_id, 'running')
    reconcile_sources(state.engine, settings, hub)
    reconcile_sources(state.engine, settings, hub)
    assert started == [camera_id, camera_id]
    assert stopped == []
    with state.engine.begin() as connection:
        connection.execute(update(rtsp_cameras).where(rtsp_cameras.c.id == camera_id).values(
            source_encrypted=cipher(settings['session_secret']).encrypt((source+'changed').encode()).decode()))
    reconcile_sources(state.engine, settings, hub)
    assert stopped == [camera_id]
    update_rtsp_camera(state.engine, camera_id)
    with state.engine.connect() as connection:
        assert connection.execute(select(camera_source_approvals)).first() is None


@pytest.mark.parametrize('source', ['rtsp://127.0.0.1/a','rtsp://169.254.169.254/a',
    'rtsp://[::1]/a','rtsp://[::ffff:10.0.0.1]/a','rtsp://224.0.0.1/a',
    'rtsp://172.30.85.3/a','rtsp://10.20.0.2/a','rtsp://camera.example/a'])
def test_system_destinations_cannot_be_approved(source):
    assert not approvable_source(source, {'trusted_proxy_cidrs':['172.30.85.0/24'],
        'database_url':'postgresql://user:password@10.20.0.2/vms'})


def test_auto_start_and_edit_ip_preserve_camera_and_preview(product, monkeypatch):
    state = product.app.state
    started, restarted = [], []
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": True})
    monkeypatch.setattr(state.stream_hub, "start", started.append)
    monkeypatch.setattr(state.stream_hub, "status", lambda _: "connecting")
    monkeypatch.setattr(state.stream_hub, "restart", restarted.append)
    headers = {"X-VMS-Request": "1"}
    source = "rtsp://user:old@10.0.196.11:5554/cam/realmonitor?channel=2&subtype="
    result = product.post("/api/cameras/rtsp", headers=headers, json={
        "name": "CP Plus", "url": source + "0", "preview_url": source + "1"})
    assert result.status_code == 201
    camera = result.json()
    assert started == [camera["id"]] and camera["status"] == "running"
    path = f"/api/cameras/{camera['id']}/address"
    assert product.get(path).json() == {"address": "10.0.196.11"}
    change = {"address": "10.0.197.12", "username": "user", "password": "new@pw"}
    assert product.put(path, json=change).status_code == 403
    assert product.put(path, json={**change, "address": "127.0.0.1"}, headers=headers).status_code == 400
    assert product.put(path, json=change, headers=headers).json() == {"address": change["address"], "warning": None}
    assert restarted == [camera["id"]]
    settings = {**state.settings, "camera_networks": []}
    for subtype in ("0", "1"):
        assert not stored_source_allowed(state.engine, settings, camera["id"], source + subtype)
        assert stored_source_allowed(state.engine, settings, camera["id"],
            source.replace("old@10.0.196.11", "new%40pw@10.0.197.12") + subtype)


def test_media_outage_on_add_recovers_without_start_button(product, monkeypatch):
    state = product.app.state
    hub = MediaMTXHub(state.engine, state.settings["session_secret"], "", "", "")
    state.stream_hub = hub
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": True})

    def unavailable(*args, **kwargs):
        raise RuntimeError("Media server unavailable")

    monkeypatch.setattr(hub, "request", unavailable)
    response = product.post("/api/cameras/rtsp", headers={"X-VMS-Request": "1"},
                            json={"name": "Gate", "url": "rtsp://10.0.196.11/live"})
    assert response.status_code == 201
    camera = response.json()
    assert camera["status"] == "running" and camera["connection_status"] == "reconnecting"
    recovered = []
    monkeypatch.setattr(hub, "start", recovered.append)
    reconcile_sources(state.engine, state.settings, hub)
    assert recovered == [camera["id"]]


def test_saved_camera_waits_and_connects_automatically_when_pressure_clears(product, monkeypatch):
    state = product.app.state
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": False})
    started = []
    monkeypatch.setattr(state.stream_hub, "start", started.append)
    result = product.post("/api/cameras/rtsp", headers={"X-VMS-Request": "1"},
                          json={"name": "Gate", "url": "rtsp://10.0.196.11/live"})
    assert result.status_code == 201
    assert result.json()["status"] == "pending" and result.json()["connection_status"] == "waiting"
    reconcile_sources(state.engine, state.settings, state.stream_hub, admit_new=False)
    assert started == []
    reconcile_sources(state.engine, state.settings, state.stream_hub, admit_new=True)
    assert started == [result.json()["id"]]
    assert product.get("/api/cameras").json()[0]["status"] == "running"


def test_reconciliation_continues_after_another_camera_fails(product, monkeypatch):
    state = product.app.state
    monkeypatch.setattr(state.resource_guard, "snapshot", lambda: {"admit_new": True})
    monkeypatch.setattr(state.stream_hub, "start", lambda _: None)
    headers = {"X-VMS-Request": "1"}
    first, second = [product.post("/api/cameras/rtsp", headers=headers,
                  json={"name": name, "url": f"rtsp://192.168.50.10/{name}"}).json()["id"]
                     for name in ("Gate", "Yard")]
    recovered = []

    def provision(camera_id):
        if camera_id == first:
            raise RuntimeError("Unavailable")
        recovered.append(camera_id)

    reconcile_sources(state.engine, state.settings, SimpleNamespace(start=provision))
    assert recovered == [second]
    assert {camera["status"] for camera in product.get("/api/cameras").json()} == {"running"}


def test_viewer_cannot_approve_camera(product):
    headers={'X-VMS-Request':'1'}
    response=product.post('/api/users', headers=headers, json={
        'full_name':'Viewer','username':'cityviewer','email':'viewer@example.com',
        'password':'viewer-long-password','role_id':'viewer'})
    assert response.status_code == 201
    product.post('/api/auth/logout', headers=headers)
    assert product.post('/api/auth/login',headers=headers,json={
        'username':'cityviewer','password':'viewer-long-password'}).status_code == 200
    assert product.post('/api/cameras/rtsp',headers=headers,json={
        'name':'Denied','url':'rtsp://10.0.196.11/live'}).status_code == 403
