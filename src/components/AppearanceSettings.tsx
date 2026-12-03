import { DEFAULT_APPEARANCE, MATERIAL_PRESETS, TYPE_PRESETS, ICON_TREATMENTS, normalizeWear, type AppearancePreferences } from "@/settings/appearance";
import { Button } from "@/components/ui/button";
import { Crosshair } from "lucide-react";

/** Device-local styling only. The caller owns persistence. */
export function AppearanceSettings({ value, onChange }: { value: AppearancePreferences; onChange: (value: AppearancePreferences) => void }) {
  const update = (patch: Partial<AppearancePreferences>) => onChange({ ...value, ...patch });
  return <section aria-label="Appearance" className="space-y-2">
    <h2 className="sea-printed-label text-sm font-semibold uppercase tracking-wide">Appearance</h2>
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="grid gap-1 text-xs">Metal surface
        <select value={value.material} onChange={e => update({ material: e.target.value as AppearancePreferences["material"] })}>
          {MATERIAL_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-xs">Icon finish
        <select value={value.iconTreatment} onChange={e => update({ iconTreatment: e.target.value as AppearancePreferences["iconTreatment"] })}>
          {ICON_TREATMENTS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-xs">Typeface
        <select value={value.typeface} onChange={e => update({ typeface: e.target.value as AppearancePreferences["typeface"] })}>
          {TYPE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-xs">Surface wear: {value.wear}%
        <input aria-label="Surface wear" type="range" min={0} max={100} step={5} value={value.wear} onChange={e => update({ wear: normalizeWear(Number(e.target.value)) })}/>
      </label>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <span className="sea-appearance-sample" aria-hidden="true"><Crosshair className="size-4" /> Preview</span>
      <Button type="button" variant="outline" onClick={() => onChange({ ...DEFAULT_APPEARANCE })}>Reset appearance</Button>
    </div>
  </section>;
}
