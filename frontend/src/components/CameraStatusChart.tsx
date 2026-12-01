import type { Camera } from "../api";
import CameraLiveTrend from "./CameraLiveTrend";
import "./CameraStatusChart.css";

export default function CameraStatusChart({ cameras, loaded, stale }: {
  cameras: Camera[];
  loaded: boolean;
  stale: boolean;
}) {
  return <section className="panel camera-status-panel" aria-label="Live camera line graph">
    <CameraLiveTrend cameras={cameras} loaded={loaded} stale={stale} />
  </section>;
}
