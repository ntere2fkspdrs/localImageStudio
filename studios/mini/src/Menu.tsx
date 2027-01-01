import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

interface MenuProps { label: string; trigger: ReactNode; children: (close: () => void) => ReactNode; up?: boolean; align?: "left" | "right"; wide?: boolean; className?: string }

/** A small popover. Closes on Escape or a click elsewhere, and hands focus back to its button. */
export function Menu({ label, trigger, children, up, align = "left", wide, className = "control" }: MenuProps) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const close = () => { setOpen(false); button.current?.focus(); };
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away, true);
    const first = box.current?.querySelector<HTMLElement>(".menu [aria-checked=true], .menu input, .menu button");
    first?.focus();
    return () => document.removeEventListener("pointerdown", away, true);
  }, [open]);
  const keys = (event: KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") { event.stopPropagation(); close(); return; }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...(box.current?.querySelectorAll<HTMLElement>(".menu button:not(:disabled), .menu input") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    event.preventDefault();
  };
  return (
    <div className="menu-box" ref={box} onKeyDown={keys}>
      <button ref={button} type="button" className={className} aria-label={label} title={label} aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)}>{trigger}</button>
      {open && <div className={["menu", up ? "up" : "down", align, wide ? "wide" : ""].join(" ")} role="group" aria-label={label}>{children(close)}</div>}
    </div>
  );
}

export function Choice({ on, onPick, children }: { on: boolean; onPick: () => void; children: ReactNode }) {
  return <button type="button" role="radio" aria-checked={on} className="choice" onClick={onPick}>{children}</button>;
}
