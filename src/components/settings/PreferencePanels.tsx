import { Button } from "@/components/ui/button";
import { Volume2 } from "lucide-react";
import type { GameSettingsV1 } from "@/settings/game-settings";
import type { UiAudioPreferences } from "@/settings/ui-audio";

type Accessibility = GameSettingsV1["accessibility"];
export function AccessibilitySettings({value,onChange}:{value:Accessibility;onChange:(value:Accessibility)=>void}) {
  return <section className="sea-settings-section" aria-label="Accessibility">
    <h2>Visual comfort</h2>
    <p className="sea-settings-note">Adjust the interface without changing battlefield rules or the appearance of other players.</p>
    <label className="sea-setting-row"><span><strong>High contrast</strong><small>Stronger borders, clear markings and darker reading surfaces.</small></span><input type="checkbox" checked={value.highContrast} onChange={e=>onChange({...value,highContrast:e.target.checked})}/></label>
    <label className="sea-setting-row"><span><strong>Reduce motion</strong><small>Follow your device or disable decorative UI motion. System accessibility requests are always respected.</small></span><select value={value.reducedMotion} onChange={e=>onChange({...value,reducedMotion:e.target.value as Accessibility["reducedMotion"]})}><option value="system">Follow device</option><option value="on">Reduce motion</option><option value="off">Standard (device permitting)</option></select></label>
  </section>;
}
export function AudioSettings({value,onChange}:{value:UiAudioPreferences;onChange:(value:UiAudioPreferences)=>void}) {
  return <section className="sea-settings-section" aria-label="UI sound">
    <h2>Interface audio</h2>
    <p className="sea-settings-note">Short mechanical clicks and command feedback. No music or battlefield audio settings are offered here.</p>
    <label className="sea-setting-row"><span><strong>Enable UI sound effects</strong><small>Off by default.</small></span><input type="checkbox" checked={value.enabled} onChange={e=>onChange({...value,enabled:e.target.checked})}/></label>
    <label className="sea-setting-range"><span>UI volume <output>{Math.round(value.volume*100)}%</output></span><input aria-label="UI volume" type="range" min={0} max={100} step={5} disabled={!value.enabled} value={Math.round(value.volume*100)} onChange={e=>onChange({...value,volume:Number(e.target.value)/100})}/></label>
    <Button type="button" variant="outline" data-ui-sfx="order" disabled={!value.enabled||value.volume===0}><Volume2 aria-hidden="true"/> Test sound</Button>
  </section>;
}
