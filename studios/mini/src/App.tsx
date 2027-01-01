import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronLeft, ChevronRight, ChevronsUpDown, Plus, Search, Settings as Gear, Star, X } from "lucide-react";
import { Actions, Feed, modelName, PromptText } from "./Feed.tsx";
import { Choice, Menu } from "./Menu.tsx";
import { Panel } from "./Panel.tsx";
import { usd } from "./models.ts";
import { clearNotice, createGig, editSettings, getState, minimisePanel, openPanel, runsOf, saveKey, setFilter, useStudio, view } from "./store.ts";

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function App() {
  const theme = useStudio((s) => s.settings.theme), notices = useStudio((s) => s.notices), viewing = useStudio((s) => s.viewing), keyReady = useStudio((s) => s.keyReady), offline = useStudio((s) => s.offline);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || getState().viewing) return;
      if (event.key === "/" && !typing(event.target)) { event.preventDefault(); openPanel(); }
      if (event.key === "Escape") minimisePanel();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);
  return (
    <>
      <TopBar />
      {offline && <p className="offline" role="status">Can't reach the image server. Reconnecting…</p>}
      <Feed />
      <Panel />
      {keyReady === false && <KeyCard />}
      {viewing && <Viewer id={viewing} />}
      <div className="notices">{notices.map((n) => (
        <div key={n.id} className="notice" role="status">{n.text}{n.undo && <button type="button" onClick={() => { clearNotice(n.id); n.undo!(); }}>Undo</button>}<button type="button" aria-label="Dismiss" onClick={() => clearNotice(n.id)}><X size={14} /></button></div>
      ))}</div>
    </>
  );
}

function TopBar() {
  const gigs = useStudio((s) => s.gigs), gigId = useStudio((s) => s.gigId), starredOnly = useStudio((s) => s.starredOnly), settings = useStudio((s) => s.settings);
  const [text, setText] = useState(""), [name, setName] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const timer = setTimeout(() => setFilter({ query: text.trim() }), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <header className="top">
      <Menu label="Gig" className="control gig" trigger={<>{gigs.find((gig) => gig.id === gigId)?.name ?? "All images"}<ChevronsUpDown size={14} /></>}>{(close) => (
        <>
          <Choice on={gigId === null} onPick={() => { setFilter({ gigId: null }); close(); }}>All images{gigId === null && <Check size={14} />}</Choice>
          {gigs.map((gig) => <Choice key={gig.id} on={gig.id === gigId} onPick={() => { setFilter({ gigId: gig.id }); close(); }}>{gig.name}{gig.id === gigId && <Check size={14} />}</Choice>)}
          <form className="menu-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void createGig(name); setName(""); close(); } }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New gig" aria-label="New gig name" maxLength={60} /><button type="submit" aria-label="Create gig" className="icon-button"><Plus size={16} /></button>
          </form>
        </>)}
      </Menu>
      <label className="search"><Search size={16} /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search prompts and models" aria-label="Search" /></label>
      <div className="top-right">
        <button type="button" className="icon-button" aria-pressed={starredOnly} aria-label="Starred only" title="Starred only" onClick={() => setFilter({ starredOnly: !starredOnly })}><Star size={18} /></button>
        <Menu label="Settings" align="right" wide className="icon-button" trigger={<Gear size={18} />}>{() => (
          <div className="settings">
            <label>Ask before runs above<span className="money">$<input type="number" min="0" step="0.5" value={settings.confirmAbove} onChange={(e) => editSettings({ confirmAbove: Math.max(0, Number(e.target.value) || 0) })} /></span></label>
            <label>Ask when the price is unknown<input type="checkbox" checked={!settings.skipUnknownPrice} onChange={(e) => editSettings({ skipUnknownPrice: !e.target.checked })} /></label>
            <label>Appearance<select value={settings.theme} onChange={(e) => editSettings({ theme: e.target.value as typeof settings.theme })}><option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
            <KeyForm />
            <a href="/?ui=classic">Open the full ima2 interface</a>
          </div>)}
        </Menu>
      </div>
    </header>
  );
}

function KeyForm() {
  const ready = useStudio((s) => s.keyReady);
  const [key, setKey] = useState(""), [state, setState] = useState<"" | "saving" | "saved" | string>("");
  return (
    <form className="key-form" onSubmit={async (e) => { e.preventDefault(); if (!key.trim()) return; setState("saving"); const problem = await saveKey(key.trim()); setState(problem ?? "saved"); if (!problem) setKey(""); }}>
      <label htmlFor="fal-key">fal key{ready && " (saved)"}</label>
      <div><input id="fal-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={ready ? "Replace the saved key" : "Paste your key"} /><button type="submit" className="solid-button" disabled={state === "saving"}>{state === "saving" ? "Checking" : "Save"}</button></div>
      {state && state !== "saving" && <p role="status">{state === "saved" ? "Key saved" : state}</p>}
    </form>
  );
}

function KeyCard() {
  return <section className="panel key-card" aria-label="Connect fal"><h1>Connect fal to start</h1><p>Images are made on your own fal account. The key is checked with fal and stored on this computer's image server.</p><KeyForm /><a href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">Create a key at fal.ai</a></section>;
}

function Viewer({ id }: { id: string }) {
  const items = useStudio((s) => s.items), jobs = useStudio((s) => s.jobs), metas = useStudio((s) => s.metas), gigId = useStudio((s) => s.gigId);
  const runs = useMemo(() => runsOf({ items, jobs, metas, gigId, query: "-", starredOnly: false }), [items, jobs, metas, gigId]);
  const all = useMemo(() => runs.flatMap((run) => run.items.map((item) => ({ item, run }))), [runs]);
  const at = all.findIndex(({ item }) => item.historyId === id), shown = all[at];
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => { box.current?.showModal(); }, []);
  useEffect(() => { if (!shown) view(null); }, [shown]);
  if (!shown) return null;
  const { item, run } = shown, go = (step: number) => { const next = all[at + step]; if (next) view(next.item.historyId); };
  return (
    <dialog ref={box} className="viewer" aria-label="Image" onClose={() => view(null)} onClick={(e) => { if (e.target === e.currentTarget) view(null); }}
      onKeyDown={(e) => {
        // The browser reports its own close a moment later, and keys pressed in between would be lost.
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); box.current?.close(); view(null); }
        if (e.key === "ArrowLeft") go(-1); if (e.key === "ArrowRight") go(1);
      }}>
      <div className="viewer-image"><img src={item.url} alt={run.prompt} /></div>
      <aside>
        <button type="button" className="icon-button close" aria-label="Close" onClick={() => view(null)}><X size={18} /></button>
        <PromptText run={run} />
        <dl>
          <dt>Model</dt><dd>{modelName(run.model)}</dd>
          {item.width && item.height && <><dt>Size</dt><dd>{item.width} × {item.height}</dd></>}
          {run.meta && <><dt>Ratio</dt><dd>{run.meta.ratio}</dd><dt>Resolution</dt><dd>{run.meta.resolution}</dd><dt>Run cost</dt><dd>{run.meta.price === null ? "Billed by usage" : usd(run.meta.price)}</dd></>}
          <dt>Made</dt><dd>{new Date(run.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</dd>
        </dl>
        <Actions item={item} run={run} />
        <div className="viewer-nav"><button type="button" className="icon-button" aria-label="Newer image" disabled={at <= 0} onClick={() => go(-1)}><ChevronLeft size={18} /></button><button type="button" className="icon-button" aria-label="Older image" disabled={at >= all.length - 1} onClick={() => go(1)}><ChevronRight size={18} /></button></div>
      </aside>
    </dialog>
  );
}
