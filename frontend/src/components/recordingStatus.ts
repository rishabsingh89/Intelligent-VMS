export function recordingStatus(status: string | undefined, desired = "running") {
  if (desired === "stopped" || desired === "deleting") return "Off";
  return ({
    online: "Saving", online_video_only: "Saving video (audio unavailable)",
    connecting: "Starting recorder", reconnecting: "Stream interrupted - retrying",
    stale: "No recent recording progress - recovering", waiting: "Queued for admission",
    stopped: "Recorder not started - checking", offline: "Recorder failed - retrying",
    capacity_limited: "Recorder count limit reached", resource_limited: "Recorder resource limit",
    process_limited: "Process/thread limit reached", storage_full: "Storage full - recording paused",
    write_denied: "Storage permission/read-only error", source_missing: "Recording stream unavailable (404)",
    source_timeout: "Recording connection timed out", auth_failed: "Recording access denied",
    audio_error: "Audio failed - retrying video-only", codec_error: "Unsupported recording codec",
    scheduled_idle: "Outside recording schedule", recorder_error: "Recorder error - retrying",
  } as Record<string, string>)[status ?? ""] ?? "Recorder status unavailable";
}
