type SaveFileHandle = {
  createWritable(): Promise<WritableStream<Uint8Array>>;
};

type SavePickerWindow = Window & {
  showSaveFilePicker?: (options: {
    id: string;
    suggestedName: string;
    excludeAcceptAllOption: boolean;
    types: Array<{ description: string; accept: Record<string, string[]> }>;
  }) => Promise<SaveFileHandle>;
};

export function supportsSavePicker() {
  return typeof (window as SavePickerWindow).showSaveFilePicker === "function";
}

export async function saveRecording(url: string, filename: string, format: string) {
  const browser = window as SavePickerWindow;
  // Ask while the click still has user activation, before making a network request.
  const handle = browser.showSaveFilePicker
    ? await browser.showSaveFilePicker({
      id: "saved-recordings",
      suggestedName: filename,
      excludeAcceptAllOption: true,
      types: [{ description: `${format.toUpperCase()} video`, accept: {
        [format === "mp4" ? "video/mp4" : "video/x-matroska"]: [`.${format}`],
      } }],
    })
    : null;
  const response = await fetch(url, {
    credentials: "same-origin",
    headers: { "X-VMS-Request": "1" },
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    if (response.status === 401) window.dispatchEvent(new Event("session-expired"));
    throw new Error(body?.detail === "Not Found"
      ? "Download service is unavailable. Restart the backend and try again."
      : typeof body?.detail === "string" ? body.detail : `Download failed (${response.status}). Please try again.`);
  }
  if (handle) {
    if (!response.body) throw new Error("The download was empty. Please try again.");
    // Stream to the chosen file; pipeTo closes on success and aborts on failure.
    await response.body.pipeTo(await handle.createWritable());
    return;
  }
  const blob = await response.blob();
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}
