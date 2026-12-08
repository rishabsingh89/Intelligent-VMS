import type { CameraSample } from "./CameraLiveTrend";
import CameraLiveTrend from "./CameraLiveTrend";
import "./CameraStatusChart.css";

export default function CameraStatusChart({ samples, loaded, stale }: {
  samples: CameraSample[];
  loaded: boolean;
  stale: boolean;
}) {
  return <section className="panel camera-status-panel" aria-label="Live camera line graph">
    <CameraLiveTrend samples={samples} loaded={loaded} stale={stale} />
  </section>;
}
