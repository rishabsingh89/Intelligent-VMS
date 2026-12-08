import { useEffect, useState } from "react";
import type { ReactNode } from "react";

// Connect only after the first visit, then retain the same media elements until
// sign-out. Hiding a page must not tear down its HLS/MJPEG connections.
export default function PersistentLiveView({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(false);
  useEffect(() => { if (active) setVisited(true); }, [active]);
  if (!active && !visited) return null;
  return <div hidden={!active} style={{ display: active ? "contents" : "none" }}>{children}</div>;
}
