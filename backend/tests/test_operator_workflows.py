"""Exercise registered routes and real session/RBAC dependencies on temporary DBs."""

import importlib.util
import json
import math
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from uuid import UUID, uuid4

import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastapi.testclient import TestClient
from sqlalchemy import delete, func, inspect, select, update
from sqlalchemy.exc import IntegrityError

from backend.app.main import COOKIE, create_app
from backend.app.models.operator_workflows import bookmarks, saved_layouts
from backend.app.models.recordings import cameras, rtsp_cameras, videos
from backend.app.models.users import audit_logs, roles, user_sessions, users
from backend.app.services.recordings import public_video
from backend.app.services.authentication import issue_token


WRITE = {"X-VMS-Request": "1"}


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("VMS_SCHEMA_MANAGED", "false")
    storage = tmp_path / "recordings"
    storage.mkdir()
    app = create_app(dict(
        storage=storage, database_url="sqlite:///" + (tmp_path / "workflows.db").as_posix(),
        operator_username="admin", operator_password="test-workflow-password",
        session_secret="isolated-workflow-secret-" * 3, secure_cookie=False,
        max_upload_bytes=1000, segment_seconds=1800, min_free_bytes=0,
        frontend_dist=tmp_path / "no-frontend",
    ))
    with TestClient(app) as client:
        engine = app.state.engine
        identities = {}
        cookies = {}
        camera_ids = [str(uuid4()), str(uuid4())]
        video_id = str(uuid4())
        now = time.time()
        with engine.begin() as connection:
            connection.execute(roles.insert().values(id="no_access", display_name="No access"))
            for name, role in (("admin", "super_administrator"), ("viewer", "viewer"),
                               ("other", "viewer"), ("denied", "no_access")):
                user_id, session_id = str(uuid4()), str(uuid4())
                connection.execute(users.insert().values(
                    id=user_id, full_name=name, username="test-" + name,
                    email=name + "@example.test", password_hash="unused-in-session-test",
                    role_id=role, created_at=now, updated_at=now,
                ))
                connection.execute(user_sessions.insert().values(
                    id=session_id, user_id=user_id, created_at=now, expires_at=now + 3600,
                ))
                identities[name] = user_id
                cookies[name] = issue_token(app.state.settings["session_secret"], user_id, session_id)
            for camera_id in camera_ids:
                connection.execute(rtsp_cameras.insert().values(
                    id=camera_id, name="Camera", source_encrypted="unused", created_at=now,
                ))
            connection.execute(videos.insert().values(
                id=video_id, filename="Gate.mp4", status="ready", bytes=100,
                created_at=now, updated_at=now, duration_seconds=60,
                segment_seconds=1800, camera_id=camera_ids[0], lease_token="private-lease",
            ))

        def as_user(name):
            client.cookies.clear()
            if name:
                client.cookies.set(COOKIE, cookies[name])
            return client

        yield SimpleNamespace(client=as_user("admin"), as_user=as_user, engine=engine,
                              ids=identities, cookies=cookies, cameras=camera_ids, video=video_id)


def layout_body(env, **changes):
    return {"name": " Gate view ", "camera_ids": env.cameras[::-1], "grid_columns": 2, **changes}


def bookmark_body(**changes):
    return {"title": " Entrance event ", "notes": "Review person entering", "start_seconds": 2,
            "end_seconds": 5, **changes}


@pytest.mark.parametrize("identity,headers,expected", [
    (None, WRITE, 401), ("viewer", WRITE, 403), ("denied", WRITE, 403),
    ("admin", {}, 403), ("admin", {"X-VMS-Request": "0"}, 403),
])
def test_camera_details_auth(env, identity, headers, expected):
    response = env.as_user(identity).patch(f"/api/cameras/{env.cameras[0]}/details",
        json={"name": "Changed"}, headers=headers)
    assert response.status_code == expected
    with env.engine.connect() as connection:
        assert connection.scalar(select(rtsp_cameras.c.name).where(
            rtsp_cameras.c.id == env.cameras[0])) == "Camera"
        assert connection.scalar(select(func.count()).select_from(audit_logs).where(
            audit_logs.c.action == "camera_details_updated")) == 0


@pytest.mark.parametrize("body", [
    {}, {"name": ""}, {"name": " \t\n "}, {"name": "x" * 121},
    {"location": "x" * 201}, {"name": None}, {"location": None},
    {"name": 42}, {"location": []}, {"status": "running"},
    {"name": "Changed", "source_encrypted": "forged"},
])
def test_camera_details_validation_is_atomic(env, body):
    with env.engine.connect() as connection:
        before = dict(connection.execute(select(rtsp_cameras).where(
            rtsp_cameras.c.id == env.cameras[0])).mappings().one())
    response = env.client.patch(f"/api/cameras/{env.cameras[0]}/details", json=body, headers=WRITE)
    assert response.status_code == 422
    with env.engine.connect() as connection:
        assert dict(connection.execute(select(rtsp_cameras).where(
            rtsp_cameras.c.id == env.cameras[0])).mappings().one()) == before


def test_camera_details_trim_partial_clear_persist_and_audit(env):
    camera_id = env.cameras[0]
    path = f"/api/cameras/{camera_id}/details"
    with env.engine.connect() as connection:
        before = dict(connection.execute(select(rtsp_cameras).where(
            rtsp_cameras.c.id == camera_id)).mappings().one())
    response = env.client.patch(path, json={"name": "  North gate  ", "location": "  Entrance \t"}, headers=WRITE)
    assert response.status_code == 200
    assert response.json() == {"id": camera_id, "name": "North gate", "location": "Entrance"}
    assert env.client.patch(path, json={"name": " Boundary "}, headers=WRITE).json()["location"] == "Entrance"
    assert env.client.patch(path, json={"location": "   "}, headers=WRITE).json() == {
        "id": camera_id, "name": "Boundary", "location": ""}
    assert env.client.patch(path, json={"name": " " + "n" * 120 + " ",
        "location": " " + "l" * 200 + " "}, headers=WRITE).status_code == 200
    env.engine.dispose()
    with env.engine.connect() as connection:
        after = dict(connection.execute(select(rtsp_cameras).where(
            rtsp_cameras.c.id == camera_id)).mappings().one())
        assert after == {**before, "name": "n" * 120, "location": "l" * 200}
        events = connection.execute(select(audit_logs).where(
            audit_logs.c.action == "camera_details_updated")).mappings().all()
        assert len(events) == 4
        assert all(row["actor_user_id"] == env.ids["admin"] for row in events)


def test_renamed_camera_on_existing_recording(env):
    camera_id = env.cameras[0]
    name = "West entrance"
    assert env.client.patch(f"/api/cameras/{camera_id}/details", json={"name": name}, headers=WRITE).status_code == 200
    for url in ("/api/recording-search?q=west", "/api/videos?q=west", f"/api/videos/{env.video}"):
        response = env.client.get(url)
        assert response.status_code == 200
        data = response.json()
        row = data[0] if isinstance(data, list) else data
        assert (row["id"], row["filename"], row["camera_name"]) == (env.video, "Gate.mp4", name)
    with env.engine.begin() as connection:
        connection.execute(delete(rtsp_cameras).where(rtsp_cameras.c.id == camera_id))
    row = env.client.get("/api/recording-search?q=Gate.mp4").json()[0]
    assert row["id"] == env.video and row["camera_name"] is None


def test_camera_details_unknown_invalid_and_virtual_ids(env):
    virtual_id = str(uuid4())
    with env.engine.begin() as connection:
        connection.execute(cameras.insert().values(
            id=virtual_id, video_id=env.video, name="Virtual", created_at=time.time()))
    for camera_id, expected in [(str(uuid4()), 404), ("bad-id", 422), (virtual_id, 404)]:
        assert env.client.patch(f"/api/cameras/{camera_id}/details", json={"name": "Changed"},
                                headers=WRITE).status_code == expected


def test_layout_persistence_order_owner_and_audit(env):
    client = env.as_user("viewer")
    result = client.post("/api/layouts", json=layout_body(env), headers=WRITE)
    assert result.status_code == 201
    layout = result.json()
    assert UUID(layout["id"])
    assert layout == {"id": layout["id"], "name": "Gate view",
                      "camera_ids": env.cameras[::-1], "grid_columns": 2}
    env.as_user("other")
    assert client.get("/api/layouts").json() == []
    assert client.delete(f"/api/layouts/{layout['id']}", headers=WRITE).status_code == 404
    env.as_user("admin")
    assert client.get("/api/layouts").json() == []  # Admin does not bypass ownership.
    env.as_user("viewer")
    env.engine.dispose()  # Force fresh DB connections: state is server-persisted.
    assert client.get("/api/layouts").json() == [layout]
    assert client.delete(f"/api/layouts/{layout['id']}", headers=WRITE).json() == {"deleted": True}
    assert client.delete(f"/api/layouts/{layout['id']}", headers=WRITE).status_code == 404
    with env.engine.connect() as connection:
        events = connection.execute(select(audit_logs).where(
            audit_logs.c.action.in_(["live_layout_created", "live_layout_deleted"])
        )).mappings().all()
    assert len(events) == 2
    assert all(row["actor_user_id"] == env.ids["viewer"] for row in events)


@pytest.mark.parametrize("changes", [
    {"name": " "}, {"name": "x" * 121}, {"camera_ids": ["bad"]},
    {"camera_ids": [str(uuid4())]}, {"camera_ids": [str(uuid4())] * 65},
    {"grid_columns": 0}, {"grid_columns": 5}, {"grid_columns": True},
    {"owner_id": "someone-else"},
])
def test_layout_validation(env, changes):
    response = env.client.post("/api/layouts", json=layout_body(env, **changes), headers=WRITE)
    assert response.status_code in (400, 422)
    assert env.client.get("/api/layouts").json() == []


def test_layout_rejects_virtual_camera_and_accepts_64_ordered_entries(env):
    virtual_id = str(uuid4())
    with env.engine.begin() as connection:
        connection.execute(cameras.insert().values(
            id=virtual_id, video_id=env.video, name="Virtual", created_at=time.time(),
        ))
    assert env.client.post("/api/layouts", json=layout_body(env, camera_ids=[virtual_id]),
                           headers=WRITE).status_code == 400
    ordered = env.cameras * 32
    response = env.client.post("/api/layouts", json=layout_body(env, camera_ids=ordered), headers=WRITE)
    assert response.status_code == 201
    assert response.json()["camera_ids"] == ordered


def test_layout_cap_is_race_safe_and_slots_reusable(env):
    for _ in range(19):
        assert env.client.post("/api/layouts", json=layout_body(env), headers=WRITE).status_code == 201
    barrier = Barrier(4)

    def save(_):
        barrier.wait(timeout=10)
        return env.client.post("/api/layouts", json=layout_body(env), headers=WRITE).status_code

    with ThreadPoolExecutor(max_workers=4) as pool:
        assert sorted(pool.map(save, range(4))) == [201, 409, 409, 409]
    layouts = env.client.get("/api/layouts").json()
    assert len(layouts) == 20
    assert env.client.delete(f"/api/layouts/{layouts[5]['id']}", headers=WRITE).status_code == 200
    assert env.client.post("/api/layouts", json=layout_body(env), headers=WRITE).status_code == 201
    env.as_user("other")
    assert env.client.post("/api/layouts", json=layout_body(env), headers=WRITE).status_code == 201
    with env.engine.connect() as connection:
        assert connection.scalar(select(func.count()).select_from(saved_layouts)) == 21


@pytest.mark.parametrize("identity,expected", [(None, 401), ("denied", 403)])
def test_all_workflow_routes_require_permissions(env, identity, expected):
    client = env.as_user(identity)
    requests = [
        ("GET", "/api/layouts", None), ("POST", "/api/layouts", layout_body(env)),
        ("DELETE", f"/api/layouts/{uuid4()}", None),
        ("GET", f"/api/videos/{env.video}/bookmarks", None),
        ("POST", f"/api/videos/{env.video}/bookmarks", bookmark_body()),
        ("DELETE", f"/api/bookmarks/{uuid4()}", None),
        ("GET", "/api/recording-search", None),
    ]
    for method, path, body in requests:
        assert client.request(method, path, json=body, headers=WRITE).status_code == expected


def test_write_headers_and_recording_manage_are_required(env):
    client = env.client
    path = f"/api/videos/{env.video}/bookmarks"
    for method, url, body in [
        ("POST", "/api/layouts", layout_body(env)),
        ("DELETE", f"/api/layouts/{uuid4()}", None),
        ("POST", path, bookmark_body()), ("DELETE", f"/api/bookmarks/{uuid4()}", None),
    ]:
        assert client.request(method, url, json=body).status_code == 403
    env.as_user("viewer")
    assert client.get(path).status_code == 200
    assert client.get("/api/recording-search").status_code == 200
    assert client.post(path, json=bookmark_body(), headers=WRITE).status_code == 403
    assert client.delete(f"/api/bookmarks/{uuid4()}", headers=WRITE).status_code == 403


def test_bookmarks_ready_bounds_audit_and_cascade_without_hold(env):
    path = f"/api/videos/{env.video}/bookmarks"
    first = env.client.post(path, json=bookmark_body(), headers=WRITE)
    assert first.status_code == 201
    row = first.json()
    assert UUID(row["id"])
    assert row["video_id"] == env.video and row["created_by"] == env.ids["admin"]
    assert row["title"] == "Entrance event" and math.isfinite(row["created_at"])
    point = env.client.post(path, json=bookmark_body(start_seconds=0, end_seconds=0), headers=WRITE)
    assert point.status_code == 201
    boundary = env.client.post(path, json=bookmark_body(start_seconds=60, end_seconds=60), headers=WRITE)
    assert boundary.status_code == 201
    assert [item["start_seconds"] for item in env.client.get(path).json()] == [0, 2, 60]
    with env.engine.connect() as connection:
        recording = connection.execute(select(videos).where(videos.c.id == env.video)).mappings().one()
        assert recording["protected"] is False
        assert recording["lease_token"] == "private-lease"
    assert env.client.delete(f"/api/bookmarks/{row['id']}", headers=WRITE).json() == {"deleted": True}
    assert env.client.delete(f"/api/bookmarks/{row['id']}", headers=WRITE).status_code == 404
    with env.engine.begin() as connection:
        actions = connection.execute(select(audit_logs.c.action).where(
            audit_logs.c.actor_user_id == env.ids["admin"])).scalars().all()
        assert actions.count("recording_bookmark_created") == 3
        assert actions.count("recording_bookmark_deleted") == 1
        connection.execute(delete(videos).where(videos.c.id == env.video))
        assert connection.scalar(select(func.count()).select_from(bookmarks)) == 0
    assert env.client.get(path).status_code == 404
    assert env.client.post(path, json=bookmark_body(), headers=WRITE).status_code == 404


@pytest.mark.parametrize("changes", [
    {"start_seconds": -1}, {"start_seconds": 6}, {"end_seconds": 61},
    {"start_seconds": float("nan")}, {"end_seconds": float("inf")},
    {"start_seconds": float("-inf")}, {"title": " "}, {"title": "x" * 121},
    {"notes": "x" * 2001}, {"created_by": "forged"},
])
def test_invalid_bookmark_payloads_are_clean_errors(env, changes):
    response = env.client.post(f"/api/videos/{env.video}/bookmarks",
        content=json.dumps(bookmark_body(**changes)), headers={**WRITE, "Content-Type": "application/json"})
    assert response.status_code in (400, 422)
    with env.engine.connect() as connection:
        assert connection.scalar(select(func.count()).select_from(bookmarks)) == 0


@pytest.mark.parametrize("status,duration", [
    ("processing", 60), ("queued", 60), ("failed", 60), ("uploading", 60),
    ("ready", None), ("ready", 0), ("ready", -1), ("ready", float("inf")),
])
def test_bookmarks_require_ready_positive_finite_duration(env, status, duration):
    with env.engine.begin() as connection:
        connection.execute(update(videos).where(videos.c.id == env.video).values(
            status=status, duration_seconds=duration))
    assert env.client.post(f"/api/videos/{env.video}/bookmarks", json=bookmark_body(),
                           headers=WRITE).status_code == 409


def test_search_filters_before_pagination_and_preserves_timestamp_meaning(env):
    rows = []
    for number in range(350):
        rows.append(dict(id=str(uuid4()), filename=f"Gate {number}.mp4", status="ready",
                         bytes=1, created_at=1000 + number, updated_at=99999,
                         duration_seconds=60, segment_seconds=1800,
                         camera_id=env.cameras[0], lease_token="secret"))
    rows += [dict(rows[0], id=str(uuid4()), filename="Lobby.mp4", created_at=1200),
             dict(rows[0], id=str(uuid4()), status="failed", created_at=1200),
             dict(rows[0], id=str(uuid4()), camera_id=env.cameras[1], created_at=1200)]
    with env.engine.begin() as connection:
        connection.execute(delete(videos))
        connection.execute(videos.insert(), rows)
    params = dict(from_time=1100, to_time=1250, status="ready", camera_id=env.cameras[0], q=" gate ")
    first = env.client.get("/api/recording-search", params=params).json()
    second = env.client.get("/api/recording-search", params={**params, "offset": 100}).json()
    expected = [public_video(dict(row, camera_name="Camera", progress=0, error=None, attempts=0, protected=False))
                for row in reversed(rows[100:251])]
    assert first + second == expected
    assert len(first) == 100 and len(second) == 51
    assert all("lease_token" not in item for item in first)
    exact = env.client.get("/api/recording-search", params={**params, "from_time": 1250}).json()
    assert [item["created_at"] for item in exact] == [1250]
    assert env.client.get("/api/recording-search", params={"q": "%"}).json() == []
    assert len(env.client.get("/api/videos").json()) == 100  # Existing endpoint remains intact.


def test_search_status_is_exact_and_zero_negative_times_are_not_reinterpreted(env):
    statuses = ["uploading", "queued", "processing", "ready", "failed"]
    with env.engine.begin() as connection:
        connection.execute(delete(videos))
        for index, status in enumerate(statuses):
            connection.execute(videos.insert().values(
                id=str(uuid4()), filename=status + ".mp4", status=status, bytes=0,
                created_at=index - 2, updated_at=5000, segment_seconds=1800,
            ))
    for status in statuses:
        rows = env.client.get("/api/recording-search", params={"status": status}).json()
        assert len(rows) == 1 and rows[0]["status"] == status
    assert len(env.client.get("/api/recording-search").json()) == 5
    rows = env.client.get("/api/recording-search", params={"from_time": -1, "to_time": 0}).json()
    assert [row["created_at"] for row in rows] == [0, -1]


@pytest.mark.parametrize("params", [
    {"from_time": "nan"}, {"to_time": "Infinity"}, {"from_time": "-inf"},
    {"from_time": 3, "to_time": 2}, {"from_time": "not-a-time"},
    {"status": "unknown"}, {"status": "all"}, {"limit": 0}, {"limit": 101},
    {"offset": -1}, {"q": "x" * 241},
])
def test_search_rejects_invalid_bounds_status_and_pagination(env, params):
    assert env.client.get("/api/recording-search", params=params).status_code in (400, 422)


def test_migration_creates_matching_schema_and_database_cap(env):
    path = Path(__file__).parents[1] / "migrations/versions/0007_operator_workflows.py"
    spec = importlib.util.spec_from_file_location("workflow_migration", path)
    migration = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(migration)
    assert migration.revision == "0007_operator_workflows"
    assert migration.down_revision == "0006_retention_workers"
    with env.engine.begin() as connection:
        bookmarks.drop(connection)
        saved_layouts.drop(connection)
        with Operations.context(MigrationContext.configure(connection)):
            migration.upgrade()
            migration.upgrade()  # Safe with a previously bootstrapped local schema.
        schema = inspect(connection)
        for model in (saved_layouts, bookmarks):
            assert {column["name"] for column in schema.get_columns(model.name)} == set(model.c.keys())
        foreign_keys = schema.get_foreign_keys("recording_bookmarks")
        assert any(fk["referred_table"] == "recording_videos" and
                   fk["options"]["ondelete"] == "CASCADE" for fk in foreign_keys)
    with pytest.raises(IntegrityError), env.engine.begin() as connection:
        connection.execute(saved_layouts.insert().values(
            id=str(uuid4()), owner_id=env.ids["admin"], slot=20, name="Overflow",
            camera_ids=[], grid_columns=2, created_at=time.time(),
        ))
    result = env.client.post("/api/layouts", json=layout_body(env), headers=WRITE)
    assert result.status_code == 201
    with env.engine.begin() as connection:
        with Operations.context(MigrationContext.configure(connection)):
            migration.downgrade()
        assert not inspect(connection).has_table("saved_live_layouts")
        assert inspect(connection).has_table("recording_videos")
