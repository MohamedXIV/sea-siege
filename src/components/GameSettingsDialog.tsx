import { useCallback, useState } from "react";
import { Keyboard, Palette, Eye, Volume2 } from "lucide-react";
import { AccessibilitySettings, AudioSettings } from "@/components/settings/PreferencePanels";
import { Button } from "@/components/ui/button";
import { KeybindingEditor } from "@/components/KeybindingEditor";
import { Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DEFAULT_KEYBINDINGS, type GameActionId, type KeyBinding } from "@/settings/input-actions";
import { rebindAction, type RebindResult } from "@/settings/keybindings";
import { gameSettingsStore } from "@/settings/settings-store";
import { useGameSettings } from "@/settings/use-game-settings";
import { appearanceAttributes } from "@/settings/appearance";
import { AppearanceSettings } from "@/components/AppearanceSettings";

const SECTIONS = [{id:"appearance",label:"Appearance",icon:Palette},{id:"controls",label:"Controls",icon:Keyboard},{id:"accessibility",label:"Accessibility",icon:Eye},{id:"audio",label:"UI sound",icon:Volume2}] as const;
type SettingsSection = typeof SECTIONS[number]["id"];

interface GameSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  returnFocusTo: HTMLElement | null;
}

/** Controlled dialogs without DialogTrigger need explicit keyboard-focus restoration. */
export function restoreSettingsOpenerFocus(opener: HTMLElement | null, fallback: HTMLElement | null,
  resultsDialog: HTMLElement | null = null): void {
  if (opener?.isConnected) opener.focus();
  else if (fallback?.isConnected) fallback.focus();
  else if (resultsDialog?.isConnected) resultsDialog.focus();
}

export function GameSettingsDialog({ open, onOpenChange, returnFocusTo }: GameSettingsDialogProps) {
  const settings = useGameSettings();
  const [notice, setNotice] = useState<string | null>(null);
  const [section,setSection] = useState<SettingsSection>("appearance");
  const [confirmReset,setConfirmReset] = useState(false);
  const close=()=>{setNotice(null);setConfirmReset(false);onOpenChange(false)};
  const onRebind = useCallback((action: GameActionId, requested: KeyBinding): RebindResult => {
    const result = rebindAction(gameSettingsStore.getSnapshot(), action, requested);
    if (result.ok) gameSettingsStore.update(result.settings);
    return result;
  }, []);
  const onResetAction = useCallback((action: GameActionId) => {
    const result = rebindAction(gameSettingsStore.getSnapshot(), action, DEFAULT_KEYBINDINGS[action]);
    if (result.ok) gameSettingsStore.update(result.settings);
    setNotice(result.ok ? null : "Another action uses this default. Restore all defaults to reset the layout.");
  }, []);

  return <Dialog open={open} onOpenChange={next => { if (!next) close(); else onOpenChange(true); }}>
    <DialogContent className="sea-industrial sea-settings-console" showCloseButton={false} {...appearanceAttributes(settings.appearance)} data-high-contrast={settings.accessibility.highContrast} data-reduced-motion={settings.accessibility.reducedMotion} data-game-ui="true" data-game-settings-dialog="true" aria-label="Game settings"
      onCloseAutoFocus={event => {
        event.preventDefault();
        restoreSettingsOpenerFocus(returnFocusTo,
          document.querySelector<HTMLElement>('[data-game-settings-trigger="true"]'),
          document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="match-result-heading"]'));
      }}>
      <DialogHeader className="sea-settings-header">
        <span className="sea-eyebrow">FLEET COMMAND / PREFERENCES</span>
        <DialogTitle>Game Settings</DialogTitle>
        <DialogDescription>Device-local preferences. Changes take effect immediately.</DialogDescription>
      </DialogHeader>
      <div className="sea-settings-body">
        <nav className="sea-settings-nav" aria-label="Settings categories">
          {SECTIONS.map(({id,label,icon:Icon})=><Button type="button" key={id} variant="outline" aria-pressed={section===id} aria-controls="sea-settings-panel" data-ui-sfx="select" onClick={()=>{setSection(id);setNotice(null);setConfirmReset(false)}}><Icon aria-hidden="true"/><span>{label}</span></Button>)}
        </nav>
        <div key={section} id="sea-settings-panel" className="sea-settings-panel" role="region" aria-label={SECTIONS.find(item=>item.id===section)?.label}>
          {section==="controls"&&<section aria-label="Controls" className="sea-settings-section">
            <h2>Desktop controls</h2>
            <KeybindingEditor settings={settings} onRebind={onRebind} onResetAction={onResetAction}/>
          </section>}
          {section==="appearance"&&<AppearanceSettings value={settings.appearance} onChange={appearance=>gameSettingsStore.update({...gameSettingsStore.getSnapshot(),appearance})}/>}
          {section==="accessibility"&&<AccessibilitySettings value={settings.accessibility} onChange={accessibility=>gameSettingsStore.update({...gameSettingsStore.getSnapshot(),accessibility})}/>}
          {section==="audio"&&<AudioSettings value={settings.uiAudio} onChange={uiAudio=>gameSettingsStore.update({...gameSettingsStore.getSnapshot(),uiAudio})}/>}
          {notice&&<p role="alert" className="sea-inline-error">{notice}</p>}
        </div>
      </div>
      <DialogFooter className="sea-settings-footer">
        {confirmReset?<div className="sea-reset-confirm"><span>Restore all settings, including shortcuts?</span><Button type="button" variant="outline" onClick={()=>{gameSettingsStore.reset();setConfirmReset(false);setNotice(null)}}>Restore</Button><Button type="button" variant="outline" onClick={()=>setConfirmReset(false)}>Cancel</Button></div>:<Button type="button" variant="outline" onClick={()=>setConfirmReset(true)}>Restore all defaults</Button>}
        <Button type="button" data-deploy-primary="true" onClick={close}>Done</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}
