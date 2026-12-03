import { DEFAULT_APPEARANCE, MATERIAL_PRESETS, TYPE_PRESETS, ICON_TREATMENTS, normalizeWear, type AppearancePreferences } from "@/settings/appearance";
import { Button } from "@/components/ui/button";
import { Crosshair, Hammer } from "lucide-react";

/** Live preview uses the exact production plate/finish selectors. */
export function AppearanceSettings({value,onChange}:{value:AppearancePreferences;onChange:(value:AppearancePreferences)=>void}) {
  const update=(patch:Partial<AppearancePreferences>)=>onChange({...value,...patch});
  return <section aria-label="Appearance" className="sea-settings-section">
    <h2>Appearance</h2>
    <div className="sea-settings-field"><span className="sea-settings-label" id="sea-material-label">Metal surface</span>
      <div className="sea-material-choices" role="group" aria-labelledby="sea-material-label">{MATERIAL_PRESETS.map(p=><Button key={p.id} type="button" variant="outline" data-material={p.id} className="sea-material-choice" aria-pressed={value.material===p.id} title={p.description} onClick={()=>update({material:p.id})}><span className="sea-material-chip" aria-hidden="true"/><span>{p.label}</span></Button>)}</div>
      <p className="sea-settings-note">{MATERIAL_PRESETS.find(p=>p.id===value.material)?.description}</p>
    </div>
    <div className="sea-settings-field"><span className="sea-settings-label" id="sea-icon-label">Icon finish</span>
      <div className="sea-icon-choices" role="group" aria-labelledby="sea-icon-label">{ICON_TREATMENTS.map(p=><Button key={p.id} type="button" variant="outline" data-icon-treatment={p.id} className="sea-icon-choice" aria-pressed={value.iconTreatment===p.id} title={p.description} onClick={()=>update({iconTreatment:p.id})}><Crosshair aria-hidden="true"/>{p.label}</Button>)}</div>
      <p className="sea-settings-note">{ICON_TREATMENTS.find(p=>p.id===value.iconTreatment)?.description}</p>
    </div>
    <label className="sea-setting-row"><strong>Typeface</strong><select value={value.typeface} onChange={e=>update({typeface:e.target.value as AppearancePreferences["typeface"]})}>{TYPE_PRESETS.map(p=><option key={p.id} value={p.id}>{p.label}</option>)}</select></label>
    <label className="sea-setting-range"><span>Surface wear <output>{value.wear}%</output></span><input aria-label="Surface wear" type="range" min={0} max={100} step={5} value={value.wear} onChange={e=>update({wear:normalizeWear(Number(e.target.value))})}/></label>
    <div className="sea-hud-panel sea-appearance-preview"><div><strong>Fleet command</strong><small>PREVIEW · 1,240 IRON</small></div><span className="sea-appearance-sample" aria-hidden="true"><span className="sea-command-icon"><Hammer size={16}/></span> Build</span></div>
    <Button type="button" variant="outline" onClick={()=>onChange({...DEFAULT_APPEARANCE})}>Reset appearance</Button>
  </section>;
}
