import { memo, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Copy, CornerUpLeft, ImagePlus, Loader2, RotateCcw, Star, Trash2, X } from "lucide-react";
import type { HistoryItem } from "@ima2/studio-kit";
import { DRAG_RESULT, EFFORT } from "./Panel.tsx";
import { modelById, MODELS, usd } from "./models.ts";
import { parse } from "./prompt.ts";
import { cancel, copyImage, costQuestion, dismiss, minimisePanel, more, remove, retry, reuse, runsOf, toggleStar, useAsReference, useStudio, view, type Run } from "./store.ts";

const dayOf = (iso: string): string => {
  const date = new Date(iso), today = new Date(), days = Math.round((new Date(today.toDateString()).getTime() - new Date(date.toDateString()).getTime()) / 86_400_000);
  return days === 0 ? "Today" : days === 1 ? "Yesterday" : date.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }) });
};
export const modelName = (id: string): string => MODELS.find((m) => m.id === id)?.name ?? id.split("/").pop()!;

export function Feed() {
  const items = useStudio((s) => s.items), jobs = useStudio((s) => s.jobs), metas = useStudio((s) => s.metas), gigId = useStudio((s) => s.gigId);
  const query = useStudio((s) => s.query), starredOnly = useStudio((s) => s.starredOnly), cursor = useStudio((s) => s.cursor), loading = useStudio((s) => s.loading), open = useStudio((s) => s.panelOpen);
  const runs = useMemo(() => runsOf({ items, jobs, metas, gigId, query, starredOnly }), [items, jobs, metas, gigId, query, starredOnly]);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current || !cursor) return;
    const watch = new IntersectionObserver((entries) => { if (entries[0]?.isIntersecting) void more(); }, { rootMargin: "1200px" });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [cursor, items.length]);

  let day = "";
  return (
    <main className={open ? "feed panel-open" : "feed"} onWheel={minimisePanel} onTouchMove={minimisePanel}
      onClick={(e) => { if (!(e.target as HTMLElement).closest("[data-keeps-panel]")) minimisePanel(); }}>
      {runs.map((run) => {
        const label = dayOf(run.createdAt), heading = label !== day;
        day = label;
        return <div key={run.jobId}>{heading && <h2>{label}</h2>}<RunRow run={run} /></div>;
      })}
      {!runs.length && !loading && <p className="empty">{query ? "No images match that search." : starredOnly ? "Nothing starred yet." : gigId ? "Nothing in this gig yet." : "Your images will appear here."}</p>}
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

/** The prompt as written, with tags by name. */
export function PromptText({ run }: { run: Run }) {
  const { meta } = run;
  return <p className="run-prompt">{meta ? parse(meta.template).map((part, i) => ("text" in part ? part.text : <span key={i} className="mention">@{meta.refs.find((ref) => ref.id === part.refId)?.name ?? "missing"}</span>)) : run.prompt}</p>;
}

const RunRow = memo(function RunRow({ run }: { run: Run }) {
  const { meta } = run, model = modelById(meta?.model ?? run.model);
  const [question, setQuestion] = useState<string | null>(null);
  const ratio = meta ? meta.ratio.replace(":", " / ") : undefined;
  return (
    <article className="run" aria-label={run.prompt || "Generation"}>
      <div className={run.items.length === 1 || (run.status === "working" && meta?.count === 1) ? "grid one" : "grid"}>
        {run.status === "done" && run.items.map((item) => <Tile key={item.historyId} item={item} run={run} ratio={item.width && item.height ? `${item.width} / ${item.height}` : ratio} />)}
        {run.status === "working" && Array.from({ length: meta?.count ?? 1 }, (_, i) => <div key={i} className="tile waiting" style={frame(ratio ?? "1 / 1")} aria-label="Generating" />)}
        {(run.status === "failed" || run.status === "canceled") && (
          <div className="tile failed" role="alert">
            <p>{run.status === "canceled" ? "Canceled" : run.error ?? "This run failed"}</p>
            {question && <p className="ask">{question}</p>}
            <div>{meta && <button type="button" className="chip-button" data-keeps-panel onClick={() => { const ask = question ? null : costQuestion(meta); setQuestion(ask); if (!ask) void retry(run); }}><RotateCcw size={14} />{question ? "Retry anyway" : "Retry"}</button>}
              <button type="button" className="chip-button" data-keeps-panel onClick={() => dismiss(run)}><X size={14} />Dismiss</button></div>
          </div>
        )}
      </div>
      <aside>
        <PromptText run={run} />
        <div className="facts">
          <span>{modelName(run.model)}</span>
          {meta && <><span>{meta.ratio}</span><span>{meta.resolution}</span>{model.efforts.length > 0 && <span>{EFFORT[meta.effort] ?? meta.effort}</span>}{meta.price !== null && <span>{usd(meta.price)}</span>}</>}
        </div>
        {meta && meta.refs.length > 0 && <div className="run-refs">{meta.refs.map((ref) => <img key={ref.id} src={ref.url} alt={ref.name} title={"@" + ref.name} loading="lazy" />)}</div>}
        <div className="run-buttons">
        <button type="button" className="chip-button" data-keeps-panel onClick={() => reuse(run)}><CornerUpLeft size={14} />Reuse</button>
        {run.status === "working" && <button type="button" className="chip-button" data-keeps-panel onClick={() => void cancel(run)}><X size={14} />Cancel</button>}
        </div>
      </aside>
    </article>
  );
});

function Tile({ item, run, ratio }: { item: HistoryItem; run: Run; ratio: string | undefined }) {
  return (
    <div className="tile" style={frame(ratio)}>
      <button type="button" className="tile-open" aria-label="View image" onClick={() => view(item.historyId)}>
        <img src={item.url} alt={run.prompt} loading="lazy" decoding="async" draggable onDragStart={(e) => { e.dataTransfer.setData(DRAG_RESULT, item.historyId); e.dataTransfer.effectAllowed = "copy"; }} />
      </button>
      {item.favorite && <Star size={16} className="starred" aria-label="Starred" />}
      <Actions item={item} run={run} />
    </div>
  );
}

export function Actions({ item, run }: { item: HistoryItem; run: Run }) {
  return (
    <div className="actions" data-keeps-panel>
      <button type="button" aria-label="Reuse prompt" title="Reuse prompt" onClick={() => { view(null); reuse(run); }}><CornerUpLeft size={16} /></button>
      <button type="button" aria-label="Use as reference" title="Use as reference" onClick={() => { view(null); useAsReference(item); }}><ImagePlus size={16} /></button>
      <button type="button" aria-label={item.favorite ? "Unstar" : "Star"} title={item.favorite ? "Unstar" : "Star"} aria-pressed={item.favorite === true} onClick={() => void toggleStar(item)}><Star size={16} /></button>
      <button type="button" aria-label="Copy image" title="Copy image" onClick={() => void copyImage(item)}><Copy size={16} /></button>
      <button type="button" aria-label="Delete" title="Delete" onClick={() => remove(item)}><Trash2 size={16} /></button>
    </div>
  );
}
