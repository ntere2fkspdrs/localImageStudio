import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Copy, CornerUpLeft, FolderInput, ImagePlus, Library, Loader2, RotateCcw, Star, Trash2, X } from "lucide-react";
import type { HistoryItem, Job } from "@ima2/studio-kit";
import { useStudio, type Run } from "./core.ts";
import { Choice, Menu } from "./Menu.tsx";
import { DRAG_RESULT, EFFORT } from "./Panel.tsx";
import { modelById, MODELS, usd } from "./models.ts";
import { parse, readable } from "./prompt.ts";
import { cells, expected, outOfCredit, runsOf, waitKey } from "./runs.ts";
import { cancel, copyImage, copyText, costQuestion, dismiss, failedPart, minimisePanel, more, moveRun, remove, retry, reuse, sendToEagle, toggleStar, useAsReference, view } from "./store.ts";

export const BILLING = "https://fal.ai/dashboard/billing";

const dayOf = (iso: string): string => {
  const date = new Date(iso), today = new Date(), days = Math.round((new Date(today.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
};
export const modelName = (id: string): string => MODELS.find((m) => m.id === id)?.name ?? id.split("/").pop()!;

export function Feed() {
  const items = useStudio((s) => s.items), jobs = useStudio((s) => s.jobs), metas = useStudio((s) => s.metas), gigId = useStudio((s) => s.gigId), until = useStudio((s) => s.until);
  const query = useStudio((s) => s.query), starredOnly = useStudio((s) => s.starredOnly), cursor = useStudio((s) => s.cursor), loading = useStudio((s) => s.loading), open = useStudio((s) => s.panelOpen), look = useStudio((s) => s.look);
  const runs = useMemo(() => runsOf({ items, jobs, metas, gigId, query, starredOnly, until }), [items, jobs, metas, gigId, query, starredOnly, until]);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || !cursor) return;
    const watch = new IntersectionObserver((entries) => { if (entries[0]?.isIntersecting) void more(); }, { rootMargin: "1200px" });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [cursor, items.length]);

  const days: { label: string; runs: Run[] }[] = [];
  for (const run of runs) {
    const label = dayOf(run.createdAt), last = days.at(-1);
    if (last?.label === label) last.runs.push(run);
    else days.push({ label, runs: [run] });
  }
  return (
    <main className={["feed", look.layout, open ? "panel-open" : "", look.square ? "square" : ""].join(" ")} style={{ "--columns": look.columns } as CSSProperties} onWheel={minimisePanel} onTouchMove={minimisePanel}
      onClick={(e) => { if (!(e.target as HTMLElement).closest("[data-keeps-panel]")) minimisePanel(); }}>
      {days.map((day) => (
        <section key={day.label}>
          <h2>{day.label}</h2>
          {look.layout === "grid"
            ? <div className="grid">{day.runs.map((run) => <Cells key={run.runId} run={run} />)}</div>
            : day.runs.map((run) => <RunRow key={run.runId} run={run} />)}
        </section>
      ))}
      {!runs.length && !loading && <p className="empty">{query ? "No images match that search." : starredOnly ? "Nothing starred yet." : until ? "Nothing that far back." : gigId ? "Nothing in this gig yet." : "Your images will appear here."}</p>}
      <div ref={end} className="feed-end">{loading && <Loader2 className="spin" size={18} aria-label="Loading" />}</div>
    </main>
  );
}

/** The shape a tile keeps while its image loads; --ratio also keeps a single tall image inside the window. */
function frame(ratio: string | undefined): CSSProperties {
  if (!ratio) return {};
  const [w, h] = ratio.split("/").map(Number) as [number, number];
  return { aspectRatio: ratio, "--ratio": w / h } as CSSProperties;
}

/** The prompt as written, with tags by name. A click copies it, unless part of it is being selected. */
export function PromptText({ run }: { run: Run }) {
  const { meta } = run;
  const copy = () => { if (window.getSelection()?.isCollapsed !== false) void copyText(meta ? readable(meta.template, meta.refs) : run.prompt); };
  return (
    <p className="run-prompt copies" role="button" tabIndex={0} title="Click to copy the prompt" data-keeps-panel onClick={copy} onKeyDown={(e) => { if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) copy(); }}>
      {meta ? parse(meta.template).map((part, i) => ("text" in part ? part.text : <span key={i} className="mention">@{meta.refs.find((ref) => ref.id === part.refId)?.name ?? "missing"}</span>)) : run.prompt}
    </p>
  );
}

const ratioOf = (run: Run): string | undefined => run.meta?.ratio.replace(":", " / ");

/** A run's images, those still being made, and what went wrong. */
const Cells = memo(function Cells({ run }: { run: Run }) {
  const ratio = ratioOf(run);
  return (
    <>
      {cells(run).map((cell) => ("item" in cell
        ? <Tile key={cell.item.historyId} item={cell.item} run={run} ratio={cell.item.width && cell.item.height ? `${cell.item.width} / ${cell.item.height}` : ratio} />
        : <Waiting key={cell.key} job={cell.job} run={run} ratio={ratio ?? "1 / 1"} />))}
      {run.failed.length > 0 && <Failed run={run} />}
    </>
  );
});

const RunRow = memo(function RunRow({ run }: { run: Run }) {
  const { meta } = run, model = modelById(meta?.model ?? run.model), starredOnly = useStudio((s) => s.starredOnly), columns = useStudio((s) => s.look.columns);
  return (
    <article className="run" aria-label={run.prompt || "Generation"}>
      <div className={columns === 2 && cells(run).length === 1 ? "grid one" : "grid"}><Cells run={run} /></div>
      <aside>
        <PromptText run={run} />
        <div className="facts">
          <span>{modelName(run.model)}</span>
          {meta && <><span>{meta.ratio}</span><span>{meta.resolution}</span>{model.efforts.length > 0 && <span>{EFFORT[meta.effort] ?? meta.effort}</span>}{meta.price !== null && <span>{usd(meta.price)}</span>}</>}
        </div>
        {meta && meta.refs.length > 0 && (
          <div className="run-refs">{meta.refs.map((ref) => (
            <button key={ref.id} type="button" className="copies" data-keeps-panel aria-label={"Copy image " + ref.name} title={`@${ref.name}: click to copy the image`} onClick={() => void copyImage(ref.url)}><img src={ref.url} alt="" loading="lazy" /></button>))}
          </div>
        )}
        <div className="run-buttons" data-keeps-panel>
          <button type="button" className="chip-button" onClick={() => reuse(run)}><CornerUpLeft size={14} />Reuse</button>
          {run.active.length > 0 && <button type="button" className="chip-button" onClick={() => void cancel(run)}><X size={14} />Cancel</button>}
          {run.active.length === 0 && run.items.length > 0 && !starredOnly && <MoveMenu run={run} />}
        </div>
      </aside>
    </article>
  );
});

function MoveMenu({ run }: { run: Run }) {
  const gigs = useStudio((s) => s.gigs), at = run.items[0]?.folderId ?? null;
  if (!gigs.length) return null;
  return (
    <Menu label="Move to gig" className="chip-button" trigger={<FolderInput size={14} />}>{(close) => (
      <>
        {gigs.map((gig) => <Choice key={gig.id} on={gig.id === at} onPick={() => { if (gig.id !== at) void moveRun(run, gig.id); close(); }}>{gig.name}</Choice>)}
        {at && <Choice on={false} onPick={() => { void moveRun(run, null); close(); }}>No gig</Choice>}
      </>)}
    </Menu>
  );
}

/** fal says only "queued" or "running". The bar is a guess from how long the last runs like this one took. */
function Waiting({ job, run, ratio }: { job: Job; run: Run; ratio: string }) {
  const waits = useStudio((s) => s.waits), [now, setNow] = useState(Date.now);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 500); return () => clearInterval(timer); }, []);
  const seconds = Math.max(0, (now - new Date(job.createdAt).getTime()) / 1000), usual = run.meta ? expected(waits[waitKey(run.meta)]) : null;
  return (
    <div className="tile waiting" style={frame(ratio)} aria-label="Generating">
      <span className="wait-text">{job.status === "queued" ? "Queued" : "Generating"} · {Math.floor(seconds)}s{usual !== null && <span className="wait-usual"> of about {Math.round(usual)}s</span>}</span>
      {usual !== null && <i className="wait-bar" style={{ width: Math.min(96, (seconds / Math.max(usual, 1)) * 100) + "%" }} />}
    </div>
  );
}

function Failed({ run }: { run: Run }) {
  const [question, setQuestion] = useState<string | null>(null), alone = useStudio((s) => s.look.layout === "grid");
  const reasonText = run.failed.find((job) => job.error)?.error?.message, broke = outOfCredit(reasonText), part = failedPart(run);
  const text = broke ? "Your fal balance is empty." : reasonText ?? "Canceled", many = run.failed.length * (run.meta?.each ?? run.meta?.count ?? 1);
  return (
    <div className="tile failed" role="alert">
      {alone && <PromptText run={run} />}
      <p>{run.items.length + run.active.length > 0 && `${many} of ${run.meta?.count ?? many} not made. `}{text}</p>
      {question && <p className="ask">{question}</p>}
      <div data-keeps-panel>
        {broke && <a className="chip-button" href={BILLING} target="_blank" rel="noreferrer">Top up</a>}
        {part && <button type="button" className="chip-button" onClick={() => { const ask = question ? null : costQuestion(part); setQuestion(ask); if (!ask) void retry(run); }}><RotateCcw size={14} />{question ? "Retry anyway" : "Retry"}</button>}
        <button type="button" className="chip-button" onClick={() => dismiss(run)}><X size={14} />Dismiss</button>
      </div>
    </div>
  );
}

function Tile({ item, run, ratio }: { item: HistoryItem; run: Run; ratio: string | undefined }) {
  return (
    <div className="tile" style={frame(ratio)}>
      <button type="button" className="tile-open" aria-label="View image" title={run.meta ? readable(run.meta.template, run.meta.refs) : run.prompt} onClick={() => view(item.historyId)}>
        <img src={item.url} alt={run.prompt} loading="lazy" decoding="async" draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_RESULT, item.historyId); e.dataTransfer.effectAllowed = "copy"; }} />
      </button>
      {item.favorite && <Star size={16} className="starred" aria-label="Starred" />}
      <Actions item={item} run={run} />
    </div>
  );
}

export function Actions({ item, run }: { item: HistoryItem; run: Run }) {
  const sent = useStudio((s) => s.inEagle.includes(item.historyId));
  return (
    <div className="actions" data-keeps-panel>
      <button type="button" aria-label="Reuse prompt" title="Reuse prompt" onClick={() => { view(null); reuse(run); }}><CornerUpLeft size={16} /></button>
      <button type="button" aria-label="Use as reference" title="Use as reference" onClick={() => { view(null); useAsReference(item); }}><ImagePlus size={16} /></button>
      <button type="button" aria-label={item.favorite ? "Unstar" : "Star"} title={item.favorite ? "Unstar" : "Star"} aria-pressed={item.favorite === true} onClick={() => void toggleStar(item)}><Star size={16} /></button>
      <button type="button" aria-label="Copy image" title="Copy image" onClick={() => void copyImage(item.url)}><Copy size={16} /></button>
      <button type="button" aria-label="Send to Eagle" title={sent ? "Already in Eagle" : "Send to Eagle"} disabled={sent} onClick={() => void sendToEagle(item, run)}><Library size={16} /></button>
      <button type="button" aria-label="Delete" title="Delete" onClick={() => remove(item)}><Trash2 size={16} /></button>
    </div>
  );
}
