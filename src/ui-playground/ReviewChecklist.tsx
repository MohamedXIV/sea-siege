import { useState } from "react";
import { GameButton, GamePanel, SectionTitle } from "./components";

const checks = [
  ["desktop","Desktop / laptop","1440×900, 1280×720: idle, scout, fleet and shipyard; no overlap."],
  ["tablet","Tablet","1024×768 and actual tablet orientation changes."],
  ["landscape","Mobile landscape","844×390 and 640×360: dock, side sheet, touch targets."],
  ["portrait","Mobile portrait","390×844 and 320×568: resources, scroll, accessible close controls."],
  ["appearance","Materials & typography","Compare all 4 materials, wear at 0/35/80/100%, font presets and mobile legibility."],
  ["controls","Command plate finishes","Compare engraved, painted and hybrid. Check muted icon contrast, selected/pressed/disabled states, focus, and small mobile layout."],
  ["catalog","Expanded catalog","Stress +70: filters, long names, scroll, disabled fixtures."],
  ["motion","Motion and rapid input","Open/close/reopen, selection changes, Escape, reduced motion."],
  ["focus","Keyboard & accessibility","Tab order, visible focus, 200% zoom, no focus in hidden panels."],
  ["audio","Audio audition","All 12 cues, volume zero, mute, rapid clicks, tab backgrounding."],
  ["device","Physical mobile","Touch, real safe areas, audio unlock and performance on device."],
] as const;
type Outcome = "NOT RUN" | "PASS" | "FAIL";
export function ReviewChecklist(){
  const [outcomes,setOutcomes]=useState<Record<string,Outcome>>({});
  const [note,setNote]=useState("");
  const [copy,setCopy]=useState("");
  const report=["Sea Siege UI Lab — manual review",...checks.map(([id,label])=>label+": "+(outcomes[id]??"NOT RUN")),"Notes: "+(note.trim()||"None")].join("\n");
  return <GamePanel className="ss-lab-section">
    <SectionTitle>Review checklist</SectionTitle>
    <p className="ss-muted">Manual observations only. Nothing is automatically marked PASS. Results remain in this page session.</p>
    <div className="ss-review-list">{checks.map(([id,label,description])=><label className="ss-review-item" key={id}>
      <span><strong>{label}</strong><p className="ss-muted">{description}</p></span>
      <select aria-label={label+" result"} value={outcomes[id]??"NOT RUN"} onChange={e=>setOutcomes(v=>({...v,[id]:e.target.value as Outcome}))}>{(["NOT RUN","PASS","FAIL"] as const).map(o=><option key={o}>{o}</option>)}</select>
    </label>)}</div>
    <label>Feedback<textarea className="ss-review-note" value={note} onChange={e=>setNote(e.target.value)} placeholder="Browser/device, viewport, screenshots, visual/audio suggestions..."/></label>
    <div className="ss-gallery-row">
      <GameButton onClick={async()=>{try{await navigator.clipboard.writeText(report);setCopy("Copied.");}catch{setCopy("Clipboard unavailable; select and copy the report below.");}}}>Copy report</GameButton>
      <GameButton onClick={()=>{setOutcomes({});setNote("");setCopy("");}}>Clear review</GameButton>
      <span role="status">{copy}</span>
    </div>
    <pre className="ss-review-report">{report}</pre>
  </GamePanel>;
}
