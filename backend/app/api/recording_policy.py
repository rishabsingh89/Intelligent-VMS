import time

from fastapi import Depends, HTTPException, Request
from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError

from backend.app.models.recording_policy import recording_policies
from backend.app.models.recordings import rtsp_cameras
from backend.app.services.recording_policy import RecordingPolicy, policies_for_cameras, policy_is_active
from backend.app.services.users import add_audit


def register_recording_policy(app, require_permission, require_write_header):
    @app.get("/api/cameras/{camera_id}/recording-policy", dependencies=[Depends(require_permission("camera.read"))])
    def get_policy(camera_id: str, request: Request):
        engine = request.app.state.engine
        with engine.connect() as connection:
            if connection.execute(select(rtsp_cameras.c.id).where(rtsp_cameras.c.id == camera_id)).first() is None:
                raise HTTPException(404, "Camera not found")
        policy = policies_for_cameras(engine, [camera_id])[camera_id]
        return {**policy, "active_now": policy_is_active(policy)}

    @app.put("/api/cameras/{camera_id}/recording-policy",
             dependencies=[Depends(require_permission("camera.manage")), Depends(require_write_header)])
    def save_policy(camera_id: str, body: RecordingPolicy, request: Request):
        engine = request.app.state.engine
        policy = body.model_dump()
        try:
            with engine.begin() as connection:
                # Serialize policy replacement with camera deletion and other saves.
                camera = connection.execute(select(rtsp_cameras.c.id).where(
                    rtsp_cameras.c.id == camera_id).with_for_update()).first()
                if camera is None:
                    raise HTTPException(404, "Camera not found")
                values = {**policy, "updated_at": time.time()}
                result = connection.execute(update(recording_policies).where(
                    recording_policies.c.camera_id == camera_id).values(**values))
                if result.rowcount == 0:
                    connection.execute(recording_policies.insert().values(camera_id=camera_id, **values))
                add_audit(connection, "recording_policy_updated", actor_user_id=request.state.user["id"])
        except IntegrityError:
            raise HTTPException(409, "Camera settings changed; refresh and try again") from None
        return {**policy, "active_now": policy_is_active(policy)}
