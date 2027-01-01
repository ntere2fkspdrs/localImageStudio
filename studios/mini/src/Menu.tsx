import { useState, type KeyboardEvent, type ReactNode } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

type Look = { variant?: "ghost" | "secondary" | "outline"; size?: "default" | "sm" | "icon" | "icon-sm" };
interface MenuProps extends Look { label: string; trigger: ReactNode; children: (close: () => void) => ReactNode; up?: boolean; align?: "start" | "end"; wide?: boolean; on?: boolean }

/** True while a menu is on screen: Escape then closes the menu, and nothing behind it. */
export const menuIsOpen = (): boolean => document.querySelector("[data-slot=popover-content], [data-slot=select-content]") !== null;

/** A button that opens a small panel. The arrow keys move through what is in it. */
export function Menu({ label, trigger, children, up, align = "start", wide, on, variant = "ghost", size = "icon" }: MenuProps) {
  const [open, setOpen] = useState(false);
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const items = [...event.currentTarget.querySelectorAll<HTMLElement>("button:not(:disabled), input")], at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    event.preventDefault();
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<Button variant={variant} size={size} aria-label={label} title={label} data-on={on || undefined} className="data-on:bg-secondary" />}>{trigger}</PopoverTrigger>
      <PopoverContent side={up ? "top" : "bottom"} align={align} sideOffset={6} aria-label={label} onKeyDown={keys} className={(wide ? "w-80" : "w-52") + " gap-0 p-1"}>{children(() => setOpen(false))}</PopoverContent>
    </Popover>
  );
}

export function Choice({ on, onPick, children }: { on: boolean; onPick: () => void; children: ReactNode }) {
  return <button type="button" role="radio" aria-checked={on} className="choice" onClick={onPick}>{children}{on && <Check size={16} className="tick" />}</button>;
}

/** A button with only an icon, and its name in a tooltip. */
export function IconButton({ label, onClick, children, pressed, disabled, small, className }: { label: string; onClick: () => void; children: ReactNode; pressed?: boolean; disabled?: boolean; small?: boolean; className?: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size={small ? "icon-sm" : "icon"} aria-label={label} aria-pressed={pressed} disabled={disabled} onClick={onClick} className={className} />}>{children}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
