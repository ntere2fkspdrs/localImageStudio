/** The top bar: gigs, search, going back to a date, this month's spend, settings. And what peeks out under it. */
import { useEffect, useRef, useState } from "react";
import { ArrowUp, CalendarDays, ChevronsUpDown, LayoutGrid, Loader2, Plus, Search, Settings as Gear, Star, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { set, useStudio } from "./core.ts";
import { BILLING } from "./Feed.tsx";
import { chooseFolder, localSettings, setSaveDir } from "./local.ts";
import { Choice, IconButton, Menu } from "./Menu.tsx";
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
      <label className="search"><Search size={16} /><Input type="search" className="pl-8.5" value={text} onChange={(e) => setText(e.target.value)} placeholder="Search prompts and models" aria-label="Search" /></label>
      <div className="top-right">
        <Spend />
        <ViewMenu />
        <DateJump />
        <IconButton label="Starred only" pressed={starredOnly} className={starredOnly ? "bg-secondary" : ""} onClick={() => setFilter({ starredOnly: !starredOnly })}><Star /></IconButton>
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
      <Menu label="Gig" trigger={<ChevronsUpDown />}>{(close) => (
        <>
          <Choice on={gigId === null} onPick={() => { openGig(null); close(); }}>All images</Choice>
          {gigs.map((gig) => <Choice key={gig.id} on={gig.id === gigId} onPick={() => { openGig(gig.id); close(); }}>{gig.name}</Choice>)}
          <form className="menu-form" onSubmit={(e) => { e.preventDefault(); if (name.trim()) { void createGig(name); setName(""); close(); } }}>
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New gig" aria-label="New gig name" maxLength={60} /><Button type="submit" variant="secondary" size="icon" aria-label="Create gig"><Plus /></Button>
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
    <Menu label="Go to date" align="end" on={until !== null} trigger={<CalendarDays />}>{(close) => (
      <>
        {choices.map(([label, day]) => <Choice key={label} on={day === until} onPick={() => { setFilter({ until: day }); close(); }}>{label}</Choice>)}
        <div className="menu-form"><Input type="date" aria-label="Date" max={dateText(new Date())} defaultValue={until ?? ""} onChange={(e) => { if (e.target.value) setFilter({ until: e.target.value }); }} /></div>
      </>)}
    </Menu>
  );
}

const LAYOUTS = [["runs", "With prompts"], ["grid", "Images only"]] as const;
const SIZES = [[2, "Large"], [3, "Medium"], [4, "Small"], [6, "Tiny"]] as const;

function ViewMenu() {
  const look = useStudio((s) => s.look);
  return (
    <Menu label="View" align="end" trigger={<LayoutGrid />}>{() => (
      <div role="group" aria-label="View options">
        <p className="menu-title">Show</p>
        {LAYOUTS.map(([layout, label]) => <Choice key={layout} on={look.layout === layout} onPick={() => editLook({ layout })}>{label}</Choice>)}
        <p className="menu-title">Image size</p>
        {SIZES.map(([columns, label]) => <Choice key={columns} on={look.columns === columns} onPick={() => editLook({ columns })}>{label}<small>{columns} across</small></Choice>)}
        <label className="menu-check">Crop to squares<Switch size="sm" checked={look.square} onCheckedChange={(square) => editLook({ square })} /></label>
      </div>)}
    </Menu>
  );
}

function Spend() {
  const metas = useStudio((s) => s.metas), { usd: spent, unpriced } = monthSpend(metas);
  const rest = unpriced ? ` Not counted: ${unpriced} GPT Image ${unpriced === 1 ? "image" : "images"}, billed by usage.` : "";
  return <a className="spend" href={BILLING} target="_blank" rel="noreferrer" title={"Seedream runs made here this month." + rest + " Click for your fal balance."}>{usd(Math.round(spent * 100) / 100)}{unpriced > 0 && "+"} this month</a>;
}

const THEMES = [{ value: "system", label: "Match system" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }] as const;

function SettingsMenu() {
  const settings = useStudio((s) => s.settings), eagle = useStudio((s) => s.eagleSince !== null);
  return (
    <Menu label="Settings" align="end" wide trigger={<Gear />}>{() => (
      <div className="settings">
        <label className="row">Ask before runs above<span className="money"><Input type="number" className="w-20 pl-6" min="0" step="0.5" value={settings.confirmAbove} onChange={(e) => editSettings({ confirmAbove: Math.max(0, Number(e.target.value) || 0) })} /></span></label>
        <label className="row">Ask when the price is unknown<Switch checked={!settings.skipUnknownPrice} onCheckedChange={(ask) => editSettings({ skipUnknownPrice: !ask })} /></label>
        <label className="row">Send every new image to Eagle<Switch checked={eagle} onCheckedChange={setAutoEagle} /></label>
        <div className="row">Appearance<Select items={THEMES} value={settings.theme} onValueChange={(theme) => { if (theme) editSettings({ theme }); }}>
          <SelectTrigger aria-label="Appearance"><SelectValue /></SelectTrigger>
          <SelectContent>{THEMES.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
        </Select></div>
        <hr />
        <FolderForm />
        <KeyForm />
        <a className="quiet-link" href="/?ui=classic">Open the full ima2 interface</a>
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
      <div><Input id="save-dir" value={dir} onChange={(e) => setDir(e.target.value)} readOnly={only !== null} placeholder={only ? "Off. Saves to Pictures / Image Studio" : "Off. Paste a folder, e.g. ~/Pictures"} spellCheck={false} />
        {dir.trim() !== (saved ?? "") ? <Button type="submit">Save</Button>
          : saved ? <Button type="button" variant="secondary" onClick={() => void keep(null)}>Turn off</Button>
          : only ? <Button type="button" onClick={() => void keep(only)}>Turn on</Button>
          : chooseFolder && <Button type="button" onClick={() => void chooseFolder?.().then((path) => { if (path) void keep(path); })}>Choose</Button>}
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
      <div><Input id="fal-key" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder={ready ? "Replace the saved key" : "Paste your key"} /><Button type="submit" disabled={state === "saving"}>{state === "saving" ? "Checking" : "Save"}</Button></div>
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
      {noCredit && <div className="peek" role="status">Your fal balance is empty<a className={buttonVariants({ size: "sm" }) + " rounded-full"} href={BILLING} target="_blank" rel="noreferrer">Top up</a><Button variant="ghost" size="icon-sm" className="-ml-1.5 rounded-full" aria-label="Hide" onClick={() => set({ noCredit: false })}><X /></Button></div>}
      {until && <button type="button" className="peek" onClick={() => setFilter({ until: null })}>{new Date(until + "T12:00:00").toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })} and earlier<span className="peek-go"><ArrowUp size={14} />Newest</span></button>}
      {making > 0 && away && !until && <button type="button" className="peek" onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}><Loader2 size={14} className="animate-spin" />{making} {making === 1 ? "generation" : "generations"} in progress<ArrowUp size={14} /></button>}
    </div>
  );
}
