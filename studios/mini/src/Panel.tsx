/** The generation panel: every control for a run, over the results. Minimises to a slim bar. */
import { useEffect, useRef, useState, type DragEvent } from "react";
import { ArrowUp, ChevronDown, Copy, Gauge, ImagePlus, Layers, Loader2, Maximize2, Sparkles, X } from "lucide-react";
import { pickImages } from "./local.ts";
import { Choice, IconButton, Menu } from "./Menu.tsx";
import { PromptBox, type PromptHandle } from "./PromptBox.tsx";
import { MODELS, RATIOS, RESOLUTIONS, modelById, sizeFor, usd } from "./models.ts";
import { readable } from "./prompt.ts";
import { Button } from "@/components/ui/button";
import { Kbd } from "@/components/ui/kbd";
import { getState, notify, useStudio } from "./core.ts";
import { runIdOf } from "./runs.ts";
import { addFiles, copyImage, costQuestion, draftPrice, draftProblem, editDraft, editSettings, generate, minimisePanel, openPanel, removeRef, renameRef, useAsReference } from "./store.ts";

export const DRAG_RESULT = "application/x-studio-result";
export const EFFORT: Record<string, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Max" };

const wanted = (event: DragEvent) => event.dataTransfer.types.includes("Files") || event.dataTransfer.types.includes(DRAG_RESULT);
function dropped(event: DragEvent): void {
  event.preventDefault();
  const id = event.dataTransfer.getData(DRAG_RESULT);
  const item = id ? getState().items.find((i) => i.historyId === id) : undefined;
  if (item) useAsReference(item);
  else void addFiles([...event.dataTransfer.files]);
}

export function Panel() {
  const open = useStudio((s) => s.panelOpen);
  const keyReady = useStudio((s) => s.keyReady);
  return keyReady === false ? null : open ? <Open /> : <Bar />;
}

/** Images being made right now, in every gig. */
export function useMaking(): number {
  const jobs = useStudio((s) => s.jobs), metas = useStudio((s) => s.metas);
  return Object.values(jobs).filter((job) => job.status === "queued" || job.status === "running").reduce((sum, job) => sum + (metas[runIdOf(job.jobId)]?.each ?? metas[job.jobId]?.count ?? 1), 0);
}

function Bar() {
  const draft = useStudio((s) => s.draft), making = useMaking();
  return (
    <button type="button" className="bar" aria-label="Open the generation panel" title="Open (press /)" onClick={openPanel} onDragEnter={(e) => { if (wanted(e)) openPanel(); }}>
      <span className="bar-text">{readable(draft.template, draft.refs) || "Describe your image"}</span>
      <span className="bar-model">{modelById(draft.model).name}</span>
      {making > 0 && <span className="bar-busy"><Loader2 size={14} className="animate-spin" />{making} generating</span>}
      <Kbd>/</Kbd>
    </button>
  );
}

function Open() {
  const draft = useStudio((s) => s.draft), uploading = useStudio((s) => s.uploading);
  const [hovered, setHovered] = useState<string | null>(null);
  const [over, setOver] = useState(false);
  const [asked, setAsking] = useState(false);
  const prompt = useRef<PromptHandle>(null), file = useRef<HTMLInputElement>(null);
  const model = modelById(draft.model), price = draftPrice(draft), problem = draftProblem(draft), size = sizeFor(draft.ratio, draft.resolution);

  const question = asked ? costQuestion(draft) : null;

  useEffect(() => { prompt.current?.focus(); }, []);
  useEffect(() => { setAsking(false); }, [draft]);

  const submit = () => {
    if (problem) { notify(problem); return; }
    if (costQuestion(draft)) { setAsking(true); return; }
    void generate();
  };

  // Anywhere on the page, not just in the prompt, which handles the same keys itself.
  useEffect(() => {
    const keys = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.defaultPrevented || event.repeat || question || getState().viewing) return;
      if (event.target instanceof Element && event.target.closest("[data-slot=popover-content]")) return;
      event.preventDefault();
      submit();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  });

  return (
    <section className={over ? "panel over" : "panel"} aria-label="Generate images"
      onDragOver={(e) => { if (wanted(e)) { e.preventDefault(); setOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false); }}
      onDrop={(e) => { setOver(false); dropped(e); }}
      onPaste={(e) => { const files = [...e.clipboardData.files]; if (files.length) { e.preventDefault(); void addFiles(files); } }}>
      <div className="panel-top">
        <div className="refs">
          {draft.refs.map((ref) => (
            <figure key={ref.id} className={hovered === ref.id ? "ref lit" : "ref"} onPointerEnter={() => setHovered(ref.id)} onPointerLeave={() => setHovered(null)}>
              <button type="button" className="ref-image" title={"Tag @" + ref.name + " in the prompt"} aria-label={"Tag " + ref.name} onPointerDown={(e) => e.preventDefault()} onClick={() => prompt.current?.insert(ref)}><img src={ref.url} alt="" /></button>
              <button type="button" className="ref-remove" aria-label={"Remove " + ref.name} onClick={() => { setHovered(null); removeRef(ref.id); }}><X size={12} /></button>
              <button type="button" className="ref-copy" aria-label={"Copy " + ref.name} title="Copy image" onClick={() => void copyImage(ref.url)}><Copy size={11} /></button>
              <RefName key={ref.name} name={ref.name} onRename={(name) => renameRef(ref.id, name)} />
            </figure>
          ))}
          {draft.refs.length < model.maxRefs && (
            <button type="button" className={draft.refs.length ? "ref-add small" : "ref-add"} aria-label="Add reference images" title="Click, paste or drop images" onClick={() => void pickImages().then((files) => { if (files) void addFiles(files); else file.current?.click(); }, () => file.current?.click())}>
              {uploading > 0 ? <Loader2 size={16} className="animate-spin" /> : <ImagePlus size={16} />}{!draft.refs.length && <span>References</span>}
            </button>
          )}
          <input ref={file} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden onChange={(e) => { void addFiles([...(e.target.files ?? [])]); e.target.value = ""; }} />
        </div>
        <IconButton label="Minimise" onClick={minimisePanel}><ChevronDown /></IconButton>
      </div>

      <PromptBox handle={prompt} value={draft.template} refs={draft.refs} hovered={hovered} onHover={setHovered} onSubmit={submit} onChange={(template) => editDraft({ template })} />

      {question && (
        <div className="confirm" role="alertdialog" aria-label="Confirm cost" onKeyDown={(e) => { if (e.key === "Enter" && e.repeat) e.preventDefault(); /* keys still held from Generate */ }}>
          <p>{question}</p>
          <div>
            {price === null && <Button variant="ghost" onClick={() => { editSettings({ skipUnknownPrice: true }); setAsking(false); void generate(); }}>Generate and don't ask again</Button>}
            <Button variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
            <Button autoFocus onClick={() => { setAsking(false); void generate(); }}>Generate</Button>
          </div>
        </div>
      )}

      <div className="panel-bottom">
        <div className="controls">
          <Menu up variant="secondary" size="default" wide label="Model" trigger={<><Sparkles />{model.name}</>}>{(close) => MODELS.map((m) => (
            <Choice key={m.id} on={m.id === model.id} onPick={() => { editDraft({ model: m.id }); close(); }}>
              <span className="model-row"><span>{m.name}<em>{m.priceHint}</em></span><small>{m.blurb}</small></span>
            </Choice>))}
          </Menu>
          <Menu up variant="secondary" size="default" label="Aspect ratio" trigger={<><Shape ratio={draft.ratio} />{draft.ratio}</>}>{(close) => RATIOS.map((ratio) => (
            <Choice key={ratio} on={ratio === draft.ratio} onPick={() => { editDraft({ ratio }); close(); }}><Shape ratio={ratio} />{ratio}</Choice>))}
          </Menu>
          <Menu up variant="secondary" size="default" label="Resolution" trigger={<><Maximize2 />{draft.resolution}</>}>{(close) => RESOLUTIONS.map((resolution) => {
            const s = sizeFor(draft.ratio, resolution);
            return <Choice key={resolution} on={resolution === draft.resolution} onPick={() => { editDraft({ resolution }); close(); }}>{resolution}<small>{s.width} × {s.height}</small></Choice>;
          })}</Menu>
          {model.efforts.length > 0 && (
            <Menu up variant="secondary" size="default" label="Effort" trigger={<><Gauge />{EFFORT[draft.effort] ?? draft.effort}</>}>{(close) => model.efforts.map((effort) => (
              <Choice key={effort} on={effort === draft.effort} onPick={() => { editDraft({ effort }); close(); }}>{EFFORT[effort] ?? effort}</Choice>))}
            </Menu>
          )}
          <Menu up variant="secondary" size="default" label="Number of images" trigger={<><Layers />{draft.count}</>}>{(close) => Array.from({ length: model.maxCount }, (_, i) => i + 1).map((count) => (
            <Choice key={count} on={count === draft.count} onPick={() => { editDraft({ count }); close(); }}>{count} {count === 1 ? "image" : "images"}</Choice>))}
          </Menu>
        </div>
        <Button size="lg" className="gap-2 px-3.5 font-semibold aria-disabled:opacity-45" aria-label="Generate" title={problem ?? `Generate (⌘ Enter): ${draft.count} at ${size.width} × ${size.height}`} aria-disabled={problem !== null} onClick={(e) => { if (e.detail < 2) submit(); }}>
          <ArrowUp />Generate<span className="font-medium tabular-nums opacity-65">{price === null ? "Price varies" : usd(price)}</span>
        </Button>
      </div>
    </section>
  );
}

function RefName({ name, onRename }: { name: string; onRename: (name: string) => void }) {
  const [value, setValue] = useState(name);
  return <input className="ref-name" aria-label={"Name of " + name} title="Rename" value={value} maxLength={24} onChange={(e) => setValue(e.target.value)} onFocus={(e) => e.target.select()}
    onBlur={() => { if (value !== name) { onRename(value); setValue(name); } }} onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); if (e.key === "Escape") { e.stopPropagation(); setValue(name); } }} />;
}

export function Shape({ ratio }: { ratio: string }) {
  const [w, h] = ratio.split(":").map(Number) as [number, number], k = 14 / Math.max(w, h);
  return <i className="shape"><i style={{ width: w * k, height: h * k }} /></i>;
}
