/** The top bar: gigs, search, going back to a date, this month's spend, settings. And what peeks out under it. */
import { useEffect, useRef, useState } from "react";
import { ArrowUp, CalendarDays, ChevronsUpDown, LayoutGrid, Loader2, Plus, Search, Settings as Gear, Star, X } from "lucide-react";
import { set, useStudio } from "./core.ts";
import { BILLING } from "./Feed.tsx";
import { chooseFolder, localSettings, setSaveDir } from "./local.ts";
import { Choice, Menu } from "./Menu.tsx";
import { usd } from "./models.ts";
import { useMaking } from "./Panel.tsx";
import { monthSpend } from "./runs.ts";
import { createGig, editLook, editSettings, openGig, saveKey, setAutoEagle, setFilter } from "./store.ts";

export function TopBar() {
  const starredOnly = useStudio((s) => s.starredOnly);
  const [text, setText] = useState("");
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const timer = setTimeout(() => setFilter({ query: text.trim() }), 250);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <header className="top">
      <Gigs />
      <label className="search"><Search size={16} /><input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search prompts and models" aria-label="Search" /></label>
      <div className="top-right">
        <Spend />
        <ViewMenu />
        <DateJump />
        <button type="button" className="icon-button" aria-pressed={starredOnly} aria-label="Starred only" title="Starred only" onClick={() => setFilter({ starredOnly: !starredOnly })}><Star size={18} /></button>
        <SettingsMenu />
      </div>
    </header>
  );
}

/** The gigs opened last are tabs; the menu holds all of them. */
function Gigs() {
  const gigs = useStudio((s) => s.gigs), gigId = useStudio((s) => s.gigId), tabs = useStudio((s) => s.tabs);
  const [name, setName] = useState("");
  const shown = tabs.flatMap((id) => gigs.find((gig) => gig.id === id) ?? []);
  const tab = (id: string | null, label: string) => <button key={id ?? "all"} type="button" role="tab" aria-selected={id === gigId} className="tab" title={label} onClick={() => openGig(id)}>{label}</button>;
  return (
    <nav className="gigs" aria-label="Gigs">
      <div className="tabs" role="tablist" aria-label="Open gigs">{tab(null, "All images")}{shown.map((gig) => tab(gig.id, gig.name))}</div>
      <Menu label="Gig" className="icon-button" trigger={<ChevronsUpDown size={16} />}>{(close) => (
        <>
          <Choice on={gigId === null} onPick={() => { openGig(null); close(); }}>All images</Choice>
          {gigs.map((gig) => <Choice key={gig.id} on={gig.id === gigId} onPick={() => { openGig(gig.id); close(); }}>{gig.name}</Choice>)}
          <form className="menu-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void createGig(name); setName(""); close(); } }}>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New gig" aria-label="New gig name" maxLength={60} /><button type="submit" aria-label="Create gig" className="icon-button"><Plus size={16} /></button>
          </form>
        </>)}
      </Menu>
    </nav>
  );
}

const dateText = (date: Date): string => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
const back = (change: (date: Date) => void): string => { const date = new Date(); change(date); return dateText(date); };

function DateJump() {
  const until = useStudio((s) => s.until);
  const choices: [string, string | null][] = [["Newest", null], ["A week ago", back((d) => d.setDate(d.getDate() - 7))], ["A month ago", back((d) => d.setDate(d.getDate() - 30))], ["Three months ago", back((d) => d.setDate(d.getDate() - 91))]];
  return (
    <Menu label="Go to date" align="right" className={until ? "icon-button on" : "icon-button"} trigger={<CalendarDays size={18} />}>{(close) => (
      <>
        {choices.map(([label, day]) => <Choice key={label} on={day === until} onPick={() => { setFilter({ until: day }); close(); }}>{label}</Choice>)}
        <div className="menu-form"><input type="date" aria-label="Date" max={dateText(new Date())} defaultValue={until ?? ""} onChange={(e) => { if (e.target.value) setFilter({ until: e.target.value }); }} /></div>
      </>)}
    </Menu>
  );
}

const LAYOUTS = [["runs", "With prompts"], ["grid", "Images only"]] as const;
const SIZES = [[2, "Large"], [3, "Medium"], [4, "Small"], [6, "Tiny"]] as const;

function ViewMenu() {
  const look = useStudio((s) => s.look);
  return (
    <Menu label="View" align="right" className="icon-button" trigger={<LayoutGrid size={18} />}>{() => (
      <div role="group" aria-label="View options">
        <p className="menu-title">Show</p>
        {LAYOUTS.map(([layout, label]) => <Choice key={layout} on={look.layout === layout} onPick={() => editLook({ layout })}>{label}</Choice>)}
        <p className="menu-title">Image size</p>
        {SIZES.map(([columns, label]) => <Choice key={columns} on={look.columns === columns} onPick={() => editLook({ columns })}>{label}<small>{columns} across</small></Choice>)}
        <label className="menu-check">Crop to squares<input type="checkbox" checked={look.square} onChange={(e) => editLook({ square: e.target.checked })} /></label>
      </div>)}
    </Menu>
  );
}

function Spend() {
  const metas = useStudio((s) => s.metas), { usd: spent, unpriced } = monthSpend(metas);
  const rest = unpriced ? ` Not counted: ${unpriced} GPT Image ${unpriced === 1 ? "image" : "images"}, billed by usage.` : "";
  return <a className="spend" href={BILLING} target="_blank" rel="noreferrer" title={"Seedream runs made here this month." + rest + " Click for your fal balance."}>{usd(Math.round(spent * 100) / 100)}{unpriced > 0 && "+"} this month</a>;
}

function SettingsMenu() {
  const settings = useStudio((s) => s.settings), eagle = useStudio((s) => s.eagleSince !== null);
  return (
    <Menu label="Settings" align="right" wide className="icon-button" trigger={<Gear size={18} />}>{() => (
      <div className="settings">
        <label>Ask before runs above<span className="money">$<input type="number" min="0" step="0.5" value={settings.confirmAbove} onChange={(e) => editSettings({ confirmAbove: Math.max(0, Number(e.target.value) || 0) })} /></span></label>
        <label>Ask when the price is unknown<input type="checkbox" checked={!settings.skipUnknownPrice} onChange={(e) => editSettings({ skipUnknownPrice: !e.target.checked })} /></label>
        <label>Appearance<select value={settings.theme} onChange={(e) => editSettings({ theme: e.target.value as typeof settings.theme })}><option value="system">Match system</option><option value="light">Light</option><option value="dark">Dark</option></select></label>
        <label>Send every new image to Eagle<input type="checkbox" checked={eagle} onChange={(e) => setAutoEagle(e.target.checked)} /></label>
        <FolderForm />
        <KeyForm />
        <a href="/?ui=classic">Open the full ima2 interface</a>
      </div>)}
    </Menu>
  );
}

function FolderForm() {
  const [dir, setDir] = useState(""), [only, setOnly] = useState<string | null>(null), [saved, setSaved] = useState<string | null>(null), [problem, setProblem] = useState("");
  useEffect(() => { localSettings().then((s) => { setOnly(s.onlyDir); setDir((typed) => typed || (s.saveDir ?? "")); setSaved(s.saveDir); setProblem((now) => now || (s.saveError ?? "")); }, () => undefined); }, []);
  const keep = async (path: string | null) => {
    try { const { saveDir } = await setSaveDir(path); setSaved(saveDir); setDir(saveDir ?? ""); setProblem(""); } catch (error) { setProblem(error instanceof Error ? error.message : "Could not use that folder"); }
  };
  return (
    <form className="key-form" onSubmit={(e) => { e.preventDefault(); void keep(dir.trim() || null); }}>
      <label htmlFor="save-dir">Also save new images to</label>
      <div><input id="save-dir" value={dir} onChange={(e) => setDir(e.target.value)} readOnly={only !== null} placeholder={only ? "Off. Saves to Pictures / Image Studio" : "Off. Paste a folder, e.g. ~/Pictures"} spellCheck={false} />
        {dir.trim() !== (saved ?? "") ? <button type="submit" className="solid-button">Save</button>
          : saved ? <button type="button" className="text-button" onClick={() => void keep(null)}>Turn off</button>
          : only ? <button type="button" className="solid-button" onClick={() => void keep(only)}>Turn on</button>
          : chooseFolder && <button type="button" className="solid-button" onClick={() => void chooseFolder?.().then((path) => { if (path) void keep(path); })}>Choose</button>}
      </div>
      {problem && <p role="alert">{problem}</p>}
    </form>
  );
}

export function KeyForm() {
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

/** Under the top bar: no credit, the date being shown, and runs going on out of sight. */
export function Peeks() {
  const noCredit = useStudio((s) => s.noCredit), until = useStudio((s) => s.until), making = useMaking();
  const [away, setAway] = useState(false);
  useEffect(() => {
    const look = () => setAway(window.scrollY > 240);
    look();
    window.addEventListener("scroll", look, { passive: true });
    return () => window.removeEventListener("scroll", look);
  }, []);
  return (
    <div className="peeks">
      {noCredit && <div className="peek" role="status">Your fal balance is empty<a className="solid-button" href={BILLING} target="_blank" rel="noreferrer">Top up</a><button type="button" aria-label="Hide" onClick={() => set({ noCredit: false })}><X size={14} /></button></div>}
      {until && <button type="button" className="peek" onClick={() => setFilter({ until: null })}>{new Date(until + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })} and earlier<span className="peek-go"><ArrowUp size={14} />Newest</span></button>}
      {making > 0 && away && !until && <button type="button" className="peek" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><Loader2 size={14} className="spin" />{making} {making === 1 ? "generation" : "generations"} in progress<ArrowUp size={14} /></button>}
    </div>
  );
}
