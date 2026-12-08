import { useLayoutEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import Icon from "./Icon";

export type WallMenuItem = {
  label: string;
  icon: string;
  run: () => void;
};

export default function WallContextMenu({ title, subtitle, status, icon, items, point, trigger, onDismiss }: {
  title: string;
  subtitle: string;
  status?: string;
  icon: string;
  items: WallMenuItem[];
  point: { x: number; y: number };
  trigger: HTMLElement;
  onDismiss: (restoreFocus: boolean) => void;
}) {
  const menu = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = menu.current;
    if (!panel) return;
    const anchor = trigger.getBoundingClientRect();
    const sidebar = trigger.closest(".camera-tree-panel");
    const place = () => {
      const margin = 8;
      const { width, height } = panel.getBoundingClientRect();
      const right = document.documentElement.clientWidth - margin;
      const bottom = document.documentElement.clientHeight - margin;
      const bounds = trigger.getBoundingClientRect();
      const left = point.x + bounds.left - anchor.left;
      const top = point.y + bounds.top - anchor.top;
      const sidebarRight = sidebar?.getBoundingClientRect().right;
      const x = sidebarRight !== undefined && sidebarRight + margin + width <= right ? sidebarRight + margin
        : left + width <= right ? left : left - width;
      const y = top + height <= bottom ? top : top - height;
      panel.style.left = `${Math.max(margin, Math.min(x, right - width))}px`;
      panel.style.top = `${Math.max(margin, Math.min(y, bottom - height))}px`;
    };
    place();
    panel.querySelector<HTMLButtonElement>("[role=menuitem]")?.focus({ preventScroll: true });

    const resize = new ResizeObserver(place);
    resize.observe(panel);
    const visibility = new IntersectionObserver(([entry]) => {
      if (entry && !entry.isIntersecting) onDismiss(false);
    });
    visibility.observe(trigger);
    window.addEventListener("resize", place);
    const dismissOutside = (event: Event) => {
      if (event.target instanceof Node && (panel.contains(event.target) || trigger.contains(event.target))) return;
      onDismiss(false);
    };
    const dismissFullscreen = () => onDismiss(false);
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    document.addEventListener("scroll", place, true);
    document.addEventListener("fullscreenchange", dismissFullscreen);
    return () => {
      resize.disconnect();
      visibility.disconnect();
      window.removeEventListener("resize", place);
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
      document.removeEventListener("scroll", place, true);
      document.removeEventListener("fullscreenchange", dismissFullscreen);
    };
  }, [point, trigger, onDismiss]);

  function handleKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" || event.key === "Tab") {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
      }
      onDismiss(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=menuitem]"));
    const current = buttons.findIndex(button => button === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus();
  }

  return createPortal(
    <div ref={menu} className="wall-context-menu" role="menu" aria-label={title} aria-description={subtitle} onKeyDown={handleKeys}
      onContextMenu={event => { event.preventDefault(); event.stopPropagation(); }}>
      <div className="wall-menu-header" aria-hidden="true">
        <span className="wall-menu-icon"><Icon name={icon} /></span>
        <div><strong>{title}</strong><small>{status && <i className={`tree-dot ${status}`} />}{subtitle}</small></div>
      </div>
      {items.map(item => <button key={item.label} type="button" role="menuitem" tabIndex={-1}
        onClick={() => { onDismiss(true); item.run(); }}>
        <Icon name={item.icon} /><span>{item.label}</span>
      </button>)}
    </div>, document.fullscreenElement ?? document.body,
  );
}
