import { useEffect, useMemo, useRef, useState } from "react";
import type { Camera, Recording } from "../api";
import Icon from "./Icon";
import { useDialogFocus } from "./ToolDialog";

export type CommandItem = {
  id: string;
  group: "Pages" | "Cameras" | "Recordings" | "Actions";
  label: string;
  hint: string;
  icon: string;
  onSelect: () => void;
};

type CommandPaletteProps = {
  open: boolean;
  onClose: () => void;
  items: CommandItem[];
};

export function buildCommandItems({
  pages,
  cameras,
  recordings,
  onNavigate,
  onSelectCamera,
  onSelectRecording,
  onLogout,
}: {
  pages: Array<{ id: string; label: string }>;
  cameras: Camera[];
  recordings: Recording[];
  onNavigate: (pageId: string) => void;
  onSelectCamera: (camera: Camera) => void;
  onSelectRecording: (recording: Recording) => void;
  onLogout: () => void;
}): CommandItem[] {
  const list: CommandItem[] = [];

  for (const page of pages) {
    list.push({
      id: `page-${page.id}`,
      group: "Pages",
      label: page.label,
      hint: "Open page",
      icon: page.id,
      onSelect: () => onNavigate(page.id),
    });
  }

  for (const camera of cameras) {
    list.push({
      id: `cam-${camera.id}`,
      group: "Cameras",
      label: camera.name,
      hint: `${camera.location || "Location not set"} · ${camera.status}`,
      icon: "cameras",
      onSelect: () => onSelectCamera(camera),
    });
  }

  for (const recording of recordings.slice(0, 8)) {
    list.push({
      id: `rec-${recording.id}`,
      group: "Recordings",
      label: recording.camera_name ?? recording.filename,
      hint: `${new Date(recording.created_at * 1000).toLocaleString()} · ${recording.status}`,
      icon: "recordings",
      onSelect: () => onSelectRecording(recording),
    });
  }

  list.push({
    id: "action-logout",
    group: "Actions",
    label: "Sign out",
    hint: "Log out of your account",
    icon: "roles",
    onSelect: onLogout,
  });

  return list;
}

export default function CommandPalette({ open, onClose, items }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  useDialogFocus(open, dialogRef, onClose);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items.slice(0, 100);
    return items.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        item.hint.toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q),
    ).slice(0, 100);
  }, [items, query]);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setActiveIndex(0);
      return;
    }
    window.setTimeout(() => inputRef.current?.focus(), 10);
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  if (!open) return null;

  function handleKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (filtered.length ? (current + 1) % filtered.length : 0));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) =>
        filtered.length ? (current - 1 + filtered.length) % filtered.length : 0,
      );
    } else if (event.key === "Enter" && filtered[activeIndex]) {
      event.preventDefault();
      filtered[activeIndex].onSelect();
      onClose();
    }
  }

  return (
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <div
        ref={dialogRef}
        tabIndex={-1}
        className="command-palette"
        role="dialog"
        aria-modal="true"
        aria-label="Quick command palette"
        onClick={(event) => event.stopPropagation()}
        onKeyDown={handleKeyDown}
      >
        <div className="command-search-row">
          <svg
            width="17"
            height="17"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Find a camera, page or recent video"
            aria-label="Search commands"
          />
          <button type="button" className="command-kbd" aria-label="Close quick find" title="Close (Escape)" onClick={onClose}>Close</button>
        </div>

        <p className="command-scope">Pages, loaded cameras and recent loaded recordings. Use Saved Videos to search the full recording history.</p>
        <div className="command-list">
          {filtered.slice(0, 100).map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={`command-item ${index === activeIndex ? "active" : ""}`}
              onMouseEnter={() => setActiveIndex(index)}
              onClick={() => {
                item.onSelect();
                onClose();
              }}
            >
              <span className="command-item-icon">
                <Icon name={item.icon} />
              </span>
              <span className="command-item-copy">
                <strong>{item.label}</strong>
                <small>{item.hint}</small>
              </span>
              <span className="command-item-group">{item.group}</span>
            </button>
          ))}
          {!filtered.length && (
            <div className="command-empty">No matching commands for “{query}”.</div>
          )}
        </div>
      </div>
    </div>
  );
}
