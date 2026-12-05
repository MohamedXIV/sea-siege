import { useRef, useState } from "react";
import { Play, Square, Check, AlertTriangle } from "lucide-react";
import { GameButton, GamePanel, Meter, ResourceCounter, CommandButton, EntityCard, SectionTitle } from "./components";
import { catalog, capabilities } from "./catalog";
import { UI_SOUNDS, type UiSound } from "./sound-recipes";
import type { UiSoundEngine } from "./UiSoundEngine";
import { MATERIAL_PRESETS, ICON_TREATMENTS } from "./appearance";

const SOUND_LABELS: Record<UiSound, readonly [string,string]> = {
  click:["Button click","Mechanical tick"], select:["Unit selection","Tactical chirp"],
  open:["Panel open","Rising servo"], close:["Panel close","Descending servo"],
  order:["Order accepted","Radio acknowledgement"], error:["Order rejected","Muted warning"],
  queue:["Production queued","Industrial confirmation"], complete:["Production complete","Completion signal"],
  build:["Build placement","Metallic lock"], cancel:["Cancel","Descending tick"],
  resource:["Resource acquired","Metallic ping"], alert:["Battle alert","Double pulse"],
};
export function SoundLab({ audio, enabled, volume }: { audio: UiSoundEngine; enabled: boolean; volume: number }) {
  const [status,setStatus]=useState("Enable UI sounds in the toolbar, then audition a cue.");
  const request=useRef(0);
  const audition=async(cue:UiSound)=>{
    const id=++request.current;
    const played=await audio.play(cue);
    if(request.current===id)setStatus(played?"Scheduled: "+SOUND_LABELS[cue][0]:"Not played — muted, cooling down, or audio unavailable.");
  };
  return <GamePanel className="ss-lab-section" aria-label="Sound lab">
    <SectionTitle action={<GameButton data-sfx="silent" onClick={()=>{request.current++;audio.silence();setStatus("All cues stopped.");}}><Square size={16}/> Stop</GameButton>}>Sound lab</SectionTitle>
    <p className="ss-muted">Twelve original procedural cues. No audio files. Preview only, not real game outcomes.</p>
    <div className="ss-sound-grid">{(Object.keys(UI_SOUNDS) as UiSound[]).map(cue=>{
      const parts=UI_SOUNDS[cue];
      const duration=Math.round(Math.max(...parts.map(p=>p.offset+p.duration))*1000);
      return <GameButton className="ss-sound-card" data-sfx="silent" key={cue} disabled={!enabled||volume===0} onClick={()=>void audition(cue)}>
        <Play aria-hidden="true"/><span><strong>{SOUND_LABELS[cue][0]}</strong><small>{SOUND_LABELS[cue][1]} · {duration} ms</small></span>
      </GameButton>;
    })}</div>
    <p role="status" className="ss-lab-result">{!enabled?"Sound is off. Enable UI sounds above.":volume===0?"Volume is zero. Raise it to audition.":status}</p>
  </GamePanel>;
}
export function ComponentGallery() {
  const [active,setActive]=useState(false);
  const [command,setCommand]=useState("move");
  const [comparisonCommand,setComparisonCommand]=useState("attack");
  const [progress,setProgress]=useState(64);
  const [feedback,setFeedback]=useState<"idle"|"ok"|"error">("idle");
  const [amount,setAmount]=useState(420);
  const [sample,setSample]=useState(0);
  return <div className="ss-gallery">
    <GamePanel className="ss-lab-section ss-material-gallery">
      <SectionTitle>Material & typography samples</SectionTitle>
      <p className="ss-muted">Compare real-size material surfaces at the same wear level. Change Appearance above to apply a preset to the entire lab.</p>
      <div className="ss-material-samples">{MATERIAL_PRESETS.map(p=><GamePanel key={p.id} data-material={p.id} className="ss-material-sample"><strong className="ss-specimen-heading">{p.label}</strong><p className="ss-muted">{p.description}</p><GameButton onClick={()=>setFeedback("ok")}>ENGAGE</GameButton><Meter label="Hull 194 / 210" value={194} max={210}/></GamePanel>)}</div>
      <div className="ss-type-specimen"><strong className="ss-specimen-heading">SEA SIEGE / COMMAND DECK</strong><p>Salvage recovered. Shipyard operational.</p><span className="ss-specimen-numbers">IRON 420 · 09:42 · 194 / 210</span></div>
    </GamePanel>
    <GamePanel className="ss-lab-section">
      <SectionTitle>Controls & states</SectionTitle>
      <p className="ss-muted">Hover, press, keyboard focus, selected and disabled.</p>
      <div className="ss-gallery-row">
        <GameButton onClick={()=>setFeedback("idle")}>Normal</GameButton>
        <GameButton aria-pressed={active} onClick={()=>setActive(v=>!v)}>{active?"Selected":"Select me"}</GameButton>
        <GameButton disabled>Unavailable</GameButton>
      </div>
      <div className="ss-gallery-commands">{capabilities.scout.map(c=><CommandButton key={c.id} command={c} active={command===c.id} onClick={()=>setCommand(c.id)}/>)}</div>
      <p className="ss-muted">Selected command: {command}</p>
    </GamePanel>
    <GamePanel className="ss-lab-section ss-material-gallery">
      <SectionTitle>Machined command plates</SectionTitle>
      <p className="ss-muted">Select the same command in all three finishes. Build is a disabled review fixture. Material and wear follow Appearance; icon finishes below are independent.</p>
      <div className="ss-finish-comparison">{ICON_TREATMENTS.map(finish=><div key={finish.id} className="ss-finish-row" data-icon-treatment={finish.id}>
        <div><strong className="ss-specimen-heading">{finish.label}</strong><p className="ss-muted">{finish.description}</p></div>
        <div className="ss-gallery-commands">{capabilities.scout.map(c=><CommandButton key={c.id} command={c} active={comparisonCommand===c.id} onClick={()=>setComparisonCommand(c.id)}/>)}<CommandButton command={capabilities.none[0]!} disabled onClick={()=>undefined}/></div>
      </div>)}</div>
    </GamePanel>
    <GamePanel className="ss-lab-section">
      <SectionTitle>Resources & meters</SectionTitle>
      <div className="ss-gallery-row">{[{kind:"iron",value:amount},{kind:"oil",value:120},{kind:"alloy",value:80},{kind:"isotope",value:12}].map(r=><ResourceCounter key={r.kind} {...r}/>)}</div>
      <div className="ss-gallery-row"><GameButton onClick={()=>setAmount(v=>Math.min(99999,v+25))}>+25 Iron</GameButton><GameButton onClick={()=>setAmount(v=>Math.max(0,v-25))}>−25 Iron</GameButton></div>
      <Meter label="Hull 194 / 210" value={194} max={210}/>
      <Meter label="Damaged hull 32 / 210" value={32} max={210}/>
      <Meter label={"Production "+progress+"%"} value={progress} max={100} tone="progress"/>
      <label className="ss-gallery-slider">Production progress <input aria-label="Sample production progress" type="range" min={0} max={100} value={progress} onChange={e=>setProgress(Number(e.target.value))}/></label>
    </GamePanel>
    <GamePanel className="ss-lab-section">
      <SectionTitle>Entity cards</SectionTitle>
      <div className="ss-catalog-grid">{catalog.map(entry=><EntityCard key={entry.id} entry={entry} onClick={()=>setFeedback("ok")}/>)}<EntityCard entry={{...catalog[0]!,id:"fixture",name:"Future building with a very long title",demo:true}} onClick={()=>undefined}/></div>
    </GamePanel>
    <GamePanel className="ss-lab-section">
      <SectionTitle>Feedback & motion</SectionTitle>
      <div className="ss-gallery-row"><GameButton data-sfx="order" onClick={()=>setFeedback("ok")}>Accepted sample</GameButton><GameButton data-sfx="error" onClick={()=>setFeedback("error")}>Rejected sample</GameButton><GameButton onClick={()=>setSample(v=>v+1)}>Replay motion</GameButton></div>
      <div role="status" className="ss-gallery-feedback" data-tone={feedback}>
        {feedback==="ok"?<><Check/> Preview accepted</>:feedback==="error"?<><AlertTriangle/> Preview rejected: insufficient Iron</>:"No command pending"}
      </div>
      <div className="ss-queue-row" key={sample} data-active="true"><span className="ss-kicker">DEMO</span><div><strong>Queue entrance</strong><Meter label="In progress" value={64} max={100} tone="progress"/></div></div>
      <p className="ss-muted">Use Reduce motion in the toolbar, then replay. These are visual fixtures.</p>
    </GamePanel>
  </div>;
}
