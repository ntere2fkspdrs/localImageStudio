/** The prompt field: plain text with reference chips. Typing @ offers the attached references. */
import { useEffect, useImperativeHandle, useRef, useState, type KeyboardEvent, type Ref as ReactRef } from "react";
import { parse, tag } from "./prompt.ts";
import type { Ref } from "./store.ts";

export interface PromptHandle { focus: () => void; insert: (ref: Ref) => void }
interface Props { value: string; refs: Ref[]; onChange: (template: string) => void; onSubmit: () => void; onHover: (refId: string | null) => void; hovered: string | null; handle: ReactRef<PromptHandle> }

function chip(ref: Ref | undefined, id: string): HTMLSpanElement {
  const el = document.createElement("span");
  el.className = ref ? "chip" : "chip broken";
  el.contentEditable = "false";
  el.dataset.ref = id;
  if (ref) { const img = document.createElement("img"); img.src = ref.url; img.alt = ""; el.append(img); }
  el.append("@" + (ref?.name ?? "missing"));
  return el;
}

/** What the field holds, as a stored prompt. Browsers add <br> and <div> for new lines. */
function read(root: Node): string {
  let out = "";
  for (const node of root.childNodes) {
    if (node.nodeType === Node.TEXT_NODE) out += node.textContent ?? "";
    else if (node instanceof HTMLElement) {
      if (node.dataset.ref) out += tag(node.dataset.ref);
      else if (node.tagName === "BR") out += "\n";
      else out += (out && !out.endsWith("\n") ? "\n" : "") + read(node);
    }
  }
  return out.replace(/\u00a0/g, " ");
}

export function PromptBox({ value, refs, onChange, onSubmit, onHover, hovered, handle }: Props) {
  const field = useRef<HTMLDivElement>(null);
  const shown = useRef<string | null>(null);
  const [asking, setAsking] = useState<{ text: string } | null>(null);
  const [pick, setPick] = useState(0);
  const offered = asking ? refs.filter((ref) => ref.name.toLowerCase().startsWith(asking.text.toLowerCase())) : [];

  // Redraw only when the prompt or a name changed from outside; typing must not move the cursor.
  const names = refs.map((ref) => ref.id + ref.name).join();
  const drawnNames = useRef(names);
  useEffect(() => {
    if (!field.current || (shown.current === value && drawnNames.current === names)) return;
    field.current.replaceChildren(...parse(value).map((part) => ("text" in part ? document.createTextNode(part.text) : chip(refs.find((ref) => ref.id === part.refId), part.refId))));
    shown.current = value;
    drawnNames.current = names;
  }, [value, names, refs]);
  useEffect(() => { for (const el of field.current?.querySelectorAll<HTMLElement>(".chip") ?? []) el.classList.toggle("lit", el.dataset.ref === hovered); }, [hovered, value]);

  const emit = () => {
    if (!field.current) return;
    let next = read(field.current);
    if (next === "\n") { next = ""; field.current.replaceChildren(); }
    shown.current = next;
    onChange(next);
    look();
  };
  /** The "@word" being typed right before the cursor, if any. */
  const typed = (): { node: Text; start: number; end: number; text: string } | null => {
    const at = window.getSelection();
    if (!at?.isCollapsed || !(at.anchorNode instanceof Text) || !field.current?.contains(at.anchorNode)) return null;
    const match = /(?:^|[\s(,])@([\p{L}\p{N}_-]*)$/u.exec(at.anchorNode.data.slice(0, at.anchorOffset));
    return match ? { node: at.anchorNode, start: at.anchorOffset - match[1]!.length - 1, end: at.anchorOffset, text: match[1]! } : null;
  };
  const look = () => { const now = typed(); setAsking(now ? { text: now.text } : null); setPick(0); };

  const insert = (ref: Ref) => {
    const root = field.current;
    if (!root) return;
    const now = typed(), range = document.createRange(), selection = window.getSelection();
    if (now) { range.setStart(now.node, now.start); range.setEnd(now.node, now.end); range.deleteContents(); }
    else if (selection?.rangeCount && root.contains(selection.anchorNode)) range.setStart(selection.anchorNode!, selection.anchorOffset);
    else { range.selectNodeContents(root); range.collapse(false); }
    const space = document.createTextNode(" ");
    range.insertNode(space);
    range.insertNode(chip(ref, ref.id));
    range.setStart(space, 1);
    range.collapse(true);
    root.focus();
    selection?.removeAllRanges();
    selection?.addRange(range);
    emit();
    setAsking(null);
  };
  useImperativeHandle(handle, () => ({
    insert,
    focus: () => {
      const root = field.current;
      if (!root) return;
      root.focus();
      const range = document.createRange();
      range.selectNodeContents(root);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
  }));

  const keys = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); if (!event.repeat) onSubmit(); return; }
    if (asking && offered.length) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); setPick((pick + (event.key === "ArrowDown" ? 1 : -1) + offered.length) % offered.length); return; }
      if (event.key === "Enter" || event.key === "Tab") { event.preventDefault(); insert(offered[pick]!); return; }
    }
    if (asking && event.key === "Escape") { event.stopPropagation(); setAsking(null); return; }
    if (event.key === "Enter") { event.preventDefault(); document.execCommand("insertText", false, "\n"); }
  };

  return (
    <div className="prompt-wrap">
      {asking && (
        <div className="menu up left tag-menu" role="listbox" aria-label="Tag a reference">
          {offered.map((ref, i) => (
            <button key={ref.id} type="button" role="option" aria-selected={i === pick} className="choice" onPointerDown={(e) => { e.preventDefault(); insert(ref); }} onPointerEnter={() => setPick(i)}>
              <img src={ref.url} alt="" />{ref.name}
            </button>
          ))}
          {!offered.length && <p className="hint">{refs.length ? "No reference with that name" : "Add a reference image first, then tag it here"}</p>}
        </div>
      )}
      <div ref={field} className="prompt" contentEditable suppressContentEditableWarning role="textbox" aria-multiline="true" aria-label="Prompt" spellCheck
        data-empty={value === "" || undefined} data-placeholder="Describe your image, or type @ to tag a reference"
        onInput={emit} onKeyDown={keys} onKeyUp={(e) => { if (e.key.startsWith("Arrow") && !asking) look(); }} onBlur={() => setAsking(null)}
        onPaste={(event) => { if (event.clipboardData.files.length) return; event.preventDefault(); document.execCommand("insertText", false, event.clipboardData.getData("text/plain")); }}
        onPointerOver={(event) => onHover((event.target as HTMLElement).closest<HTMLElement>(".chip")?.dataset.ref ?? null)} onPointerLeave={() => onHover(null)} />
    </div>
  );
}
