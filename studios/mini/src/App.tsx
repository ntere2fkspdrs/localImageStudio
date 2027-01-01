import { useEffect, useMemo, useRef } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";
import { clearNotice, getState, useStudio } from "./core.ts";
import { Actions, Feed, modelName, PromptText } from "./Feed.tsx";
import { IconButton, menuIsOpen } from "./Menu.tsx";
import { Panel } from "./Panel.tsx";
import { usd } from "./models.ts";
import { runsOf } from "./runs.ts";
import { minimisePanel, openPanel, view } from "./store.ts";
import { KeyForm, Peeks, TopBar } from "./Top.tsx";

const typing = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

export function App() {
  const theme = useStudio((s) => s.settings.theme), notices = useStudio((s) => s.notices), viewing = useStudio((s) => s.viewing), keyReady = useStudio((s) => s.keyReady), offline = useStudio((s) => s.offline);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => {
    // Looked at before anything handles the key: by the time it gets here, Escape may already have closed the menu.
    let inMenu = false;
    const before = () => { inMenu = menuIsOpen(); };
    const keys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || inMenu || getState().viewing) return;
      if (event.key === "/" && !typing(event.target)) { event.preventDefault(); openPanel(); }
      if (event.key === "Escape") minimisePanel();
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", keys);
    return () => { window.removeEventListener("keydown", before, true); window.removeEventListener("keydown", keys); };
  }, []);
  return (
    <>
      <TopBar />
      <Peeks />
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

function KeyCard() {
  return <section className="panel key-card" aria-label="Connect fal"><h1>Connect fal to start</h1><p>Images are made on your own fal account. The key is checked with fal and stored on this computer's image server.</p><KeyForm /><a className="quiet-link" href="https://fal.ai/dashboard/keys" target="_blank" rel="noreferrer">Create a key at fal.ai</a></section>;
}

function Viewer({ id }: { id: string }) {
  const items = useStudio((s) => s.items), jobs = useStudio((s) => s.jobs), metas = useStudio((s) => s.metas), gigId = useStudio((s) => s.gigId);
  const runs = useMemo(() => runsOf({ items, jobs, metas, gigId, query: "-", starredOnly: false, until: null }), [items, jobs, metas, gigId]);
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
        <IconButton label="Close" className="close" onClick={() => view(null)}><X /></IconButton>
        <PromptText run={run} />
        <dl>
          <dt>Model</dt><dd>{modelName(run.model)}</dd>
          {item.width && item.height && <><dt>Size</dt><dd>{item.width} × {item.height}</dd></>}
          {run.meta && <><dt>Ratio</dt><dd>{run.meta.ratio}</dd><dt>Resolution</dt><dd>{run.meta.resolution}</dd><dt>Run cost</dt><dd>{run.meta.price === null ? "Billed by usage" : usd(run.meta.price)}</dd></>}
          <dt>Made</dt><dd>{new Date(run.createdAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}</dd>
        </dl>
        <Actions item={item} run={run} />
        <div className="viewer-nav"><IconButton label="Newer image" disabled={at <= 0} onClick={() => go(-1)}><ChevronLeft /></IconButton><IconButton label="Older image" disabled={at >= all.length - 1} onClick={() => go(1)}><ChevronRight /></IconButton></div>
      </aside>
    </dialog>
  );
}
