import { useState } from "react";

// Paths are relative to the camera or recorder, not to the VMS server.
const realMonitor = "cam/realmonitor?channel={ch}&subtype=";
type Preset = { id: string; label: string; main: string; sub?: string };
const presets: Preset[] = [
  { id: "cp-plus", label: "CP Plus (RealMonitor)", main: realMonitor + "0", sub: realMonitor + "1" },
  { id: "dahua", label: "Dahua (RealMonitor)", main: realMonitor + "0", sub: realMonitor + "1" },
  { id: "hikvision", label: "Hikvision", main: "Streaming/channels/{ch}01", sub: "Streaming/channels/{ch}02" },
  { id: "axis", label: "Axis", main: "axis-media/media.amp?camera={ch}" },
  { id: "reolink", label: "Reolink", main: "Preview_{ch2}_main", sub: "Preview_{ch2}_sub" },
  { id: "tplink", label: "TP-Link Tapo / VIGI (camera)", main: "stream1", sub: "stream2" },
  { id: "uniview", label: "Uniview (unicast)", main: "unicast/c{ch}/s0/live", sub: "unicast/c{ch}/s1/live" },
];

export function cameraSources(fields: FormData) {
  const field = (name: string) => String(fields.get(name) ?? "");
  const preset = presets.find(item => item.id === field("profile"));
  if (!preset) {
    return { url: field("url").trim(), preview_url: field("preview_url").trim() };
  }
  const address = field("address").trim();
  const ipv4 = /^(?:\d{1,3}\.){3}\d{1,3}$/.test(address) && address.split(".").every(part => Number(part) <= 255);
  const host = address.includes(":") ? `[${address}]` : address;
  let ipv6 = false;
  try {
    ipv6 = /^[0-9a-f:]+:[0-9a-f:]+$/i.test(address) && new URL(`http://${host}/`).hostname.startsWith("[");
  } catch { /* Invalid IPv6 is reported with the other invalid addresses below. */ }
  if (!ipv4 && !ipv6) {
    throw new Error("Enter the camera or recorder IP, without a port or URL.");
  }
  const port = Number(field("port"));
  const channel = Number(field("channel") || "1");
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Enter an RTSP port from 1 to 65535.");
  }
  if (!Number.isSafeInteger(channel) || channel < 1) {
    throw new Error("Enter a whole camera channel number starting at 1.");
  }
  const username = encodeURIComponent(field("username"));
  const password = encodeURIComponent(field("password"));
  const base = `rtsp://${username}:${password}@${host}:${port}/`;
  const stream = (path: string) => base + path.replace("{ch}", String(channel)).replace("{ch2}", String(channel).padStart(2, "0"));
  return { url: stream(preset.main), preview_url: preset.sub && fields.has("substream") ? stream(preset.sub) : "" };
}

export default function CameraSourceFields() {
  const [profile, setProfile] = useState("custom");
  const preset = presets.find(item => item.id === profile);
  return <>
    <label htmlFor="camera-profile">Camera or recorder setup</label>
    <select id="camera-profile" name="profile" value={profile} onChange={event => setProfile(event.target.value)}>
      <option value="custom">Any brand — paste stream link</option>
      <optgroup label="Set up by brand">
        {presets.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </optgroup>
    </select>
    {profile === "custom" ? <>
      <small>Use the RTSP link from your IP camera, or from the DVR/NVR channel it is connected to.</small>
      <label htmlFor="rtsp-url">Camera RTSP link</label>
      <input type="text" id="rtsp-url" name="url" placeholder="rtsp://user:password@camera-ip:554/stream" required maxLength={2000} autoComplete="off" spellCheck={false} />
      <label htmlFor="rtsp-preview-url">Preview RTSP link (optional)</label>
      <input type="text" id="rtsp-preview-url" name="preview_url" maxLength={2000} autoComplete="off" spellCheck={false} />
    </> : <>
      <label>Camera or recorder IP<input name="address" required placeholder="192.168.1.108" /></label>
      <div className="camera-connection-row">
        <label>RTSP port<input type="number" name="port" min="1" max="65535" defaultValue="554" required /></label>
        {preset?.main.includes("{ch") && <label>Camera channel<input type="number" name="channel" min="1" defaultValue="1" required /></label>}
      </div>
      <label>Camera username<input name="username" autoComplete="off" required /></label>
      <label>Camera password<input name="password" type="password" autoComplete="new-password" required /></label>
      {preset?.sub && <label><input type="checkbox" name="substream" /> Use camera substream for preview</label>}
    </>}
  </>;
}
