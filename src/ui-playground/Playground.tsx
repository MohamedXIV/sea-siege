import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronUp, ChevronDown, Maximize2, Minimize2, Settings, X, Search, Anchor, Clock, Menu } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog";
import { GameButton, GamePanel, Meter, ResourceCounter, CommandButton, EntityCard, SectionTitle } from "./components";
import { Battlefield } from "./Battlefield";
import { usePreviewSheet } from "./usePreviewSheet";
import { MOTION_TOKENS, motionVariables } from "./motion-tokens";
import { UiSoundEngine, supportsUiAudio } from "./UiSoundEngine";
import { isUiSound, SOUND_LIMITS } from "./sound-recipes";
import { ComponentGallery, SoundLab } from "./ReviewGallery";
import { ReviewChecklist } from "./ReviewChecklist";
import { MATERIAL_PRESETS, TYPE_PRESETS, ICON_TREATMENTS, DEFAULT_APPEARANCE, appearanceVariables, normalizeWear, type MaterialPreset, type TypefacePreset, type IconTreatment } from "./appearance";
import { EntityArt } from "./PixelArt";
import { capabilities, categories, filterCatalog, makeCatalog, type Selection, type CatalogEntry, type Command } from "./catalog";

const viewports = [
  { id: "fit", label: "Fit window", width: undefined, height: undefined },
  { id: "desktop", label: "Desktop 1440 × 900", width: 1440, height: 900 },
  { id: "laptop", label: "Laptop 1280 × 720", width: 1280, height: 720 },
  { id: "tablet", label: "Tablet 1024 × 768", width: 1024, height: 768 },
  { id: "landscape", label: "Phone 844 × 390", width: 844, height: 390 },
  { id: "short", label: "Small phone 640 × 360", width: 640, height: 360 },
  { id: "portrait", label: "Portrait 390 × 844", width: 390, height: 844 },
  { id: "narrow", label: "Narrow 320 × 568", width: 320, height: 568 },
] as const;
const wallet = [{kind:"iron",value:420},{kind:"oil",value:120},{kind:"alloy",value:80},{kind:"isotope",value:12}];
const labels: Record<Selection,string> = { none:"No selection", scout:"Scout", shipyard:"Shipyard", fleet:"2 ships selected" };
type Pane = "build" | "production" | "details";
type QueueItem = { id: number; name: string; art: CatalogEntry["art"]; progress: number };

function Catalog({ entries, kind, onPick }: { entries: readonly CatalogEntry[]; kind: CatalogEntry["kind"]; onPick: (e: CatalogEntry) => void }) {
  const [category,setCategory] = useState("All");
  const [query,setQuery] = useState("");
  const available = categories(entries,kind);
  const visible = filterCatalog(entries,kind,category,query);
  return <div className="ss-catalog">
    <label className="ss-search"><Search size={16}/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder={"Search "+kind+"s"} aria-label={"Search "+kind+"s"}/></label>
    <div className="ss-categories" aria-label="Catalog categories">{available.map(c=><GameButton key={c} aria-pressed={category===c} onClick={()=>setCategory(c)}>{c}</GameButton>)}</div>
    <div className="ss-catalog-count"><span>{kind==="building"?"Construction catalog":"Production catalog"}</span><strong>{visible.length} items</strong></div>
    <div className="ss-catalog-grid">{visible.map(e=><EntityCard key={e.id} entry={e} onClick={()=>onPick(e)}/>)}</div>
    {!visible.length && <p>No matching items.</p>}
  </div>;
}

function Minimap({ expanded, setExpanded }: { expanded: boolean; setExpanded: (v: boolean) => void }) {
  return <GamePanel className={"ss-minimap"+(expanded?" ss-map-expanded":"")} aria-label="Illustrative tactical map">
    <svg viewBox="0 0 140 92" aria-hidden="true" shapeRendering="crispEdges">
      <rect width="140" height="92" fill="#092f52"/>
      <path d="M12 12h22v9h13v15H26V25H12zM85 14h20v9h16v15H96V27H85zM75 57h22v10h16v16H85V74H75z" fill="#66874a" stroke="#bbad72" strokeWidth="2"/>
      {[[21,41],[30,43],[34,35],[43,48],[50,37]].map(([x,y],i)=><rect key={i} x={x} y={y} width="4" height="4" fill="#64d9f2"/>)}
      {[[112,44],[120,49],[119,38]].map(([x,y],i)=><rect key={i} x={x} y={y} width="4" height="4" fill="#f17b75"/>)}
      <rect x="17" y="30" width="39" height="26" fill="none" stroke="#f1f6fa"/>
    </svg>
    <GameButton data-sfx={expanded?"close":"open"} className="ss-map-expand" aria-label={expanded?"Shrink minimap":"Expand minimap"} aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?<Minimize2/>:<Maximize2/>}</GameButton>
  </GamePanel>;
}

export function Playground() {
  const [view,setView]=useState<"hud"|"gallery"|"audio"|"review">("hud");
  const [material,setMaterial]=useState<MaterialPreset>(DEFAULT_APPEARANCE.material);
  const [typeface,setTypeface]=useState<TypefacePreset>(DEFAULT_APPEARANCE.typeface);
  const [wear,setWear]=useState<number>(DEFAULT_APPEARANCE.wear);
  const [iconTreatment,setIconTreatment]=useState<IconTreatment>(DEFAULT_APPEARANCE.iconTreatment);
  const [viewport,setViewport]=useState<string>("fit");
  const [selection,setSelection]=useState<Selection>("none");
  const [stress,setStress]=useState(false);
  const [dockOpen,setDockOpen]=useState(false);
  const [reduceMotion,setReduceMotion]=useState(false);
  const [audio] = useState(()=>new UiSoundEngine());
  const [soundEnabled,setSoundEnabled]=useState(false);
  const [soundVolume,setSoundVolume]=useState<number>(SOUND_LIMITS.defaultVolume);
  useEffect(()=>{
    const onVisibility=()=>{if(document.hidden)audio.silence();};
    document.addEventListener("visibilitychange",onVisibility);
    return ()=>{document.removeEventListener("visibilitychange",onVisibility);audio.dispose();};
  },[audio]);
  const { pane, displayedPane, setPane, sheetRef, fallbackRef } = usePreviewSheet<Pane>("build");
  const dockRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const [fitHeight,setFitHeight]=useState(500);
  useEffect(()=>{
    if(view!=="hud")return;
    const preview=previewRef.current;
    if(!preview)return;
    const resize=()=>{
      const footer=preview.parentElement?.querySelector("footer");
      const available=window.innerHeight-preview.getBoundingClientRect().top-(footer?.getBoundingClientRect().height??0)-12;
      setFitHeight(Math.max(320,Math.floor(available)));
    };
    resize();
    const observer=typeof ResizeObserver!=="undefined"?new ResizeObserver(resize):null;
    if(preview.parentElement){const header=preview.parentElement.querySelector("header");const nav=preview.parentElement.querySelector("nav");const appearance=preview.parentElement.querySelector(".ss-appearance-controls");if(header)observer?.observe(header);if(nav)observer?.observe(nav);if(appearance)observer?.observe(appearance);}
    window.addEventListener("resize",resize);
    return()=>{observer?.disconnect();window.removeEventListener("resize",resize);};
  },[view]);
  const [mode,setMode]=useState<string | null>(null);
  const [target,setTarget]=useState<{x:number;y:number}|null>(null);
  const [expanded,setExpanded]=useState(false);
  const [feedback,setFeedback]=useState("Select a ship or structure.");
  const [queue,setQueue]=useState<QueueItem[]>([{id:1,name:"Scout",art:"scout",progress:64}]);
  const [nextId,setNextId]=useState(2);
  const entries=useMemo(()=>makeCatalog(stress),[stress]);
  const frame=viewports.find(v=>v.id===viewport) ?? viewports[0]!;
  const select=(s:Selection)=>{
    setSelection(s);setMode(null);setTarget(null);
    setPane(s==="shipyard"?"production":null);setDockOpen(s!=="none");setExpanded(false);
    setFeedback(s==="none"?"Select a ship or structure.":labels[s]+" selected");
  };
  const cancel=()=>{setMode(null);setTarget(null);setFeedback("Preview command cancelled.");};
  useEffect(()=>{
    const listener=(e:KeyboardEvent)=>{
      if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector('[role="dialog"][data-state="open"]')) {
        setMode(null);setTarget(null);setPane(null);setExpanded(false);
      }
    };
    window.addEventListener("keydown",listener);
    return ()=>window.removeEventListener("keydown",listener);
  },[setPane]);
  const command=(c:Command)=>{
    if(c.id==="build" || c.id==="production" || c.id==="details"){setPane(c.id);setMode(null);setExpanded(false);return;}
    if(c.id==="cancel"){cancel();return;}
    if(c.mode){setMode(c.label);setPane(null);setTarget(null);setFeedback("Choose a target for "+c.label+".");}
  };
  const pick=(entry:CatalogEntry)=>{
    if(entry.demo)return;
    if(entry.kind==="building"){setMode("Place "+entry.name);setPane(null);setFeedback("Choose a preview placement.");}
    else{setQueue(q=>[...q,{id:nextId,name:entry.name,art:entry.art,progress:0}]);setNextId(i=>i+1);setFeedback(entry.name+" added to preview queue.");}
  };
  return <main className="ss-lab" data-motion={reduceMotion?"off":"auto"} data-material={material} data-typeface={typeface} data-icon-treatment={iconTreatment} style={{...motionVariables(MOTION_TOKENS),...appearanceVariables(wear)}} onClickCapture={event=>{
    const target=event.target;
    const button=target instanceof Element ? target.closest<HTMLButtonElement>("button") : null;
    if(!button || button.disabled)return;
    const cue=button.dataset.sfx;
    if(cue!=="silent")void audio.play(isUiSound(cue)?cue:"click");
  }}>
    <header className="ss-lab-toolbar">
      <div><strong>SEA SIEGE / UI LAB</strong><p>Offline concept • simulated data only</p></div>
      <label>Viewport<select value={viewport} onChange={e=>setViewport(e.target.value)}>{viewports.map(v=><option key={v.id} value={v.id}>{v.label}</option>)}</select></label>
      <label>Selection<select ref={fallbackRef} value={selection} onChange={e=>{void audio.play("select");select(e.target.value as Selection);}}>{Object.entries(labels).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
      <label className="ss-stress"><input type="checkbox" checked={stress} onChange={e=>setStress(e.target.checked)}/> Stress catalog (+70)</label>
      <label className="ss-stress"><input type="checkbox" checked={reduceMotion} onChange={e=>setReduceMotion(e.target.checked)}/> Reduce motion</label>
      <label className="ss-stress"><input type="checkbox" disabled={!supportsUiAudio()} checked={soundEnabled} onChange={e=>{
        const enabled=e.target.checked;setSoundEnabled(enabled);audio.setEnabled(enabled);
        if(enabled)void audio.play("click");
      }}/> UI sounds</label>
      <label className="ss-volume">Volume <input type="range" min={0} max={100} value={Math.round(soundVolume*100)} onChange={e=>{
        const value=Number(e.target.value)/100;setSoundVolume(value);audio.setVolume(value);
      }} aria-label="UI sound volume"/><output>{Math.round(soundVolume*100)}%</output></label>
      <GameButton data-sfx="silent" disabled={!soundEnabled||soundVolume===0} onClick={()=>void audio.play("order")}>Test sound</GameButton>
      <GameButton data-sfx="cancel" onClick={()=>{select("none");setStress(false);setExpanded(false);setQueue([{id:1,name:"Scout",art:"scout",progress:64}]);setNextId(2);}}>Reset</GameButton>
    </header>
    <nav className="ss-review-nav" aria-label="Playground views">
      {([["hud","HUD Preview"],["gallery","Component Gallery"],["audio","Sound Lab"],["review","Review checklist"]] as const).map(([id,label])=>
        <GameButton key={id} aria-pressed={view===id} onClick={()=>{setView(id);if(id!=="hud"){setPane(null);setMode(null);setExpanded(false);}}}>{label}</GameButton>)}
    </nav>
    <details className="ss-appearance-controls">
      <summary>Appearance · {MATERIAL_PRESETS.find(p=>p.id===material)?.label} · Wear {wear}%</summary>
      <div className="ss-appearance-row">
        <label>Material <select value={material} onChange={e=>setMaterial(e.target.value as MaterialPreset)}>{MATERIAL_PRESETS.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
        <label>Typeface <select value={typeface} onChange={e=>setTypeface(e.target.value as TypefacePreset)}>{TYPE_PRESETS.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
        <label>Icon finish <select value={iconTreatment} onChange={e=>setIconTreatment(e.target.value as IconTreatment)}>{ICON_TREATMENTS.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
        <label>Wear <input type="range" min={0} max={100} step={5} value={wear} onChange={e=>setWear(normalizeWear(Number(e.target.value)))}/><output>{wear}%</output></label>
        <GameButton onClick={()=>{setMaterial(DEFAULT_APPEARANCE.material);setTypeface(DEFAULT_APPEARANCE.typeface);setWear(DEFAULT_APPEARANCE.wear);setIconTreatment(DEFAULT_APPEARANCE.iconTreatment);}}>Reset appearance</GameButton>
      </div>
    </details>
    <div ref={previewRef} className="ss-preview-scroll" hidden={view!=="hud"}>
      <div className="ss-frame" style={{width:frame.width ?? "100%",height:frame.height ?? fitHeight}}>
        <div className="ss-hud" data-pane={pane ?? undefined}>
          <Battlefield selection={selection} onSelect={select} mode={mode} target={target} onTarget={(x,y)=>{setTarget({x,y});setFeedback("Simulated "+mode+" target selected.");setMode(null);}}/>
          <GamePanel className="ss-topbar" aria-label="Resource overview">
            <div className="ss-brand"><Anchor/><strong>SEA SIEGE</strong></div>
            <div className="ss-resources">{wallet.map(r=><ResourceCounter key={r.kind} {...r}/>)}</div>
            <div className="ss-top-actions"><span className="ss-preview-status">PREVIEW</span><span className="ss-clock"><Clock size={16}/>09:42</span>
              <Dialog><DialogTrigger asChild><GameButton data-sfx="open" aria-label="Preview menu"><Menu/><span className="ss-menu-label">Menu</span></GameButton></DialogTrigger>
                <DialogContent className={reduceMotion?"ss-preview-dialog ss-dialog-reduced":"ss-preview-dialog"} data-material={material} data-typeface={typeface} style={{...motionVariables(MOTION_TOKENS),...appearanceVariables(wear)}}><DialogTitle>UI preview menu</DialogTitle><DialogDescription>This playground has no live match or settings persistence. Layout and interactions are demonstration-only.</DialogDescription><Settings aria-hidden="true"/></DialogContent>
              </Dialog>
            </div>
          </GamePanel>
          <Minimap expanded={expanded} setExpanded={setExpanded}/>
          <div className="ss-mode" data-active={!!mode} role="status">{mode?<><strong>{mode}</strong><span>Tap or click the battlefield</span><GameButton data-sfx="cancel" onClick={cancel}>Cancel</GameButton></>:feedback}</div>
          <GamePanel className="ss-dock" aria-label="Contextual command dock">
            <div className="ss-selection" key={selection}>
              {selection!=="none" && <div className="ss-portrait"><EntityArt kind={selection==="shipyard"?"shipyard":selection==="fleet"?"gunboat":"scout"}/></div>}
              <div className="ss-selection-text"><span className="ss-selection-kicker">Selection / {selection==="none"?"Standby":"Active"}</span><strong>{labels[selection]}</strong>
                {selection==="scout"?<Meter label="HP 194 / 210" value={194} max={210}/>:selection==="shipyard"?<span className="ss-good">Operational</span>:<span className="ss-muted">{selection==="fleet"?"Common commands":"Tap a unit or structure"}</span>}
              </div>
            </div>
            <div ref={dockRef} className="ss-command-list" data-open={dockOpen} id="ss-preview-commands">
              {capabilities[selection].map(c=><CommandButton key={c.id} command={c} active={mode===c.label || pane===c.id} onClick={()=>command(c)}/>)}
              {selection!=="none" && <CommandButton command={capabilities.none[0]!} active={pane==="build"} onClick={()=>{setPane("build");setMode(null);setExpanded(false);}}/>}
            </div>
            <GameButton data-sfx={dockOpen?"close":"open"} className="ss-dock-toggle" aria-controls="ss-preview-commands" aria-expanded={dockOpen} onClick={event=>{
              if (dockOpen && dockRef.current?.contains(document.activeElement)) event.currentTarget.focus();
              setDockOpen(v=>!v);
            }}>Commands {dockOpen?<ChevronDown/>:<ChevronUp/>}</GameButton>
          </GamePanel>
          <GamePanel ref={sheetRef} className="ss-sheet" data-open={pane!==null} inert={pane===null} aria-hidden={pane===null} aria-label={displayedPane==="build"?"Construction catalog":"Selection panel"}>
            <SectionTitle action={<GameButton data-sfx="close" aria-label="Close panel" onClick={()=>setPane(null)}><X/></GameButton>}>{displayedPane==="build"?"Construction":labels[selection]}</SectionTitle>
            {selection==="shipyard" && <div className="ss-categories">{(["production","details","build"] as const).map(p=><GameButton key={p} aria-pressed={displayedPane===p} onClick={()=>setPane(p)}>{p}</GameButton>)}</div>}
            <div className="ss-sheet-scroll" key={displayedPane}>
              {displayedPane==="details"?<><Meter label="Hull 820 / 820" value={820} max={820}/><p>Operational • production facility</p><p className="ss-muted">Illustrative details, not a server snapshot.</p></>:<Catalog entries={entries} kind={displayedPane==="build"?"building":"ship"} onPick={pick}/>}
              {displayedPane==="production" && <div className="ss-queue"><h3>Production queue · {queue.length}</h3>{queue.length===0&&<p className="ss-muted">Queue empty</p>}{queue.map(q=><div className="ss-queue-row" data-active={q.progress>0} key={q.id}><EntityArt kind={q.art}/><div><strong>{q.name}</strong><Meter label={q.progress?`In progress · ${q.progress}%`:"Queued"} value={q.progress} max={100} tone="progress"/></div><GameButton data-sfx="cancel" aria-label={"Cancel "+q.name+" preview production"} onClick={()=>setQueue(items=>items.filter(item=>item.id!==q.id))}><X/></GameButton></div>)}</div>}
            </div>
          </GamePanel>
        </div>
      </div>
    </div>
    {view==="gallery" && <div className="ss-review-content"><ComponentGallery/></div>}
    {view==="audio" && <div className="ss-review-content"><SoundLab audio={audio} enabled={soundEnabled} volume={soundVolume}/></div>}
    <div className="ss-review-content" hidden={view!=="review"}><ReviewChecklist/></div>
    <footer className="ss-lab-footer">Layout study • no reducers, sockets, real orders, or production assets. Fixed viewport presets scroll horizontally if wider than your browser.</footer>
  </main>;
}
