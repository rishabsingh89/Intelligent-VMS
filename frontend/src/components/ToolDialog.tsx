import { useEffect, useRef } from "react";
import type { ReactNode, RefObject } from "react";

export function useDialogFocus(open: boolean, root: RefObject<HTMLElement | null>, onClose: () => void) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (!open || !root.current) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const element = root.current;
    const focusable = () => [...element.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"],a[href]')].filter(item => item.getClientRects().length);
    (focusable()[0] ?? element).focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close.current(); }
      if (event.key !== "Tab") return;
      const items = focusable();
      const index = items.indexOf(document.activeElement as HTMLElement);
      if (!items.length) { event.preventDefault(); element.focus(); }
      else if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && (index < 0 || index === items.length - 1)) { event.preventDefault(); items[0].focus(); }
    };
    document.addEventListener("keydown", keydown, true);
    return () => { document.removeEventListener("keydown", keydown, true); if (previous?.isConnected) previous.focus(); };
  }, [open, root]);
}

export default function ToolDialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  useDialogFocus(true, root, onClose);
  return <div className="dialog-backdrop" onClick={onClose}>
    <div ref={root} tabIndex={-1} className="camera-dialog feature-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}>
      <div className="dialog-header-row"><h2>{title}</h2><button type="button" className="dialog-close" aria-label="Close dialog" onClick={onClose}>×</button></div>
      {children}
    </div>
  </div>;
}
