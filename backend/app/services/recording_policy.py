"""Weekly recording windows are separate from camera/live-view desired state."""

from datetime import datetime, timezone
from typing import Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator
from sqlalchemy import select

from backend.app.models.recording_policy import recording_policies


class RecordingWindow(BaseModel):
    model_config = ConfigDict(extra="forbid")
    days: list[StrictInt] = Field(min_length=1, max_length=7)
    start_minute: int = Field(strict=True, ge=0, le=1439)
    end_minute: int = Field(strict=True, ge=1, le=1440)

    @field_validator("days")
    @classmethod
    def valid_days(cls, value):
        if len(set(value)) != len(value) or any(day < 0 or day > 6 for day in value):
            raise ValueError("Days must be unique weekdays, Monday=0 through Sunday=6")
        return sorted(value)

    @model_validator(mode="after")
    def valid_interval(self):
        if self.end_minute <= self.start_minute:
            raise ValueError("Split overnight recording into two day windows")
        return self


class RecordingPolicy(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["continuous", "scheduled"] = "continuous"
    timezone: str = Field(default="UTC", min_length=1, max_length=80)
    windows: list[RecordingWindow] = Field(default_factory=list, max_length=64)

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ZoneInfoNotFoundError, ValueError):
            raise ValueError("Use a supported IANA timezone such as UTC or Asia/Kolkata") from None
        return value

    @model_validator(mode="after")
    def non_overlapping(self):
        for day in range(7):
            intervals = sorted((window.start_minute, window.end_minute)
                               for window in self.windows if day in window.days)
            if any(right[0] < left[1] for left, right in zip(intervals, intervals[1:])):
                raise ValueError("Recording windows must not overlap on the same weekday")
        return self


def policy_is_active(policy, now=None):
    if policy["mode"] == "continuous":
        return True
    instant = datetime.now(timezone.utc) if now is None else datetime.fromtimestamp(now, timezone.utc)
    local = instant.astimezone(ZoneInfo(policy["timezone"]))
    minute = local.hour * 60 + local.minute
    return any(local.weekday() in window["days"] and window["start_minute"] <= minute < window["end_minute"]
               for window in policy["windows"])


def policies_for_cameras(engine, camera_ids):
    ids = list(camera_ids)
    result = {camera_id: {"mode": "continuous", "timezone": "UTC", "windows": []} for camera_id in ids}
    if not ids or engine is None:
        return result
    with engine.connect() as connection:
        rows = connection.execute(select(recording_policies).where(recording_policies.c.camera_id.in_(ids))).mappings()
        for row in rows:
            result[row["camera_id"]] = {key: row[key] for key in ("mode", "timezone", "windows")}
    return result


def partition_recording_cameras(engine, camera_ids, now=None):
    policies = policies_for_cameras(engine, camera_ids)
    active = {camera_id for camera_id, policy in policies.items() if policy_is_active(policy, now)}
    return active, set(policies) - active
