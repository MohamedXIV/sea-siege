import { useEffect, useState } from "react";
import { Anchor, Compass, Menu, LocateFixed, Crosshair, Plus, Minus, Settings2, Map as MapIcon, Radio } from "lucide-react";
import { FOCUS_ENEMY_EVENT, FOCUS_HOME_EVENT, GEMINI_SELECTION_EVENT, GEMINI_BUILD_MODE_EVENT,
  HUD_RESET_INTERACTION_EVENT, MOBILE_ORDER_MODE_EVENT, MOBILE_ORDER_MODE_CHANGED_EVENT, MOBILE_ZOOM_EVENT } from "@/game/SeaScene";
import { Button } from "@/components/ui/button";
import { TacticalOverview } from "@/components/TacticalOverview";
import { GeminiCommandDock } from "@/components/GeminiCommandDock";
import { HudOverview } from "@/components/hud/HudOverview";
import { getHudSummary } from "@/components/hud/hud-view-model";
import { getHudSelectionLabel, type HudSelection } from "@/components/hud/hud-selection";
import { canArmMobileOrder } from "@/game/input/mobile-order-eligibility";
import { MatchClock } from "@/components/MatchClock";
import { CommandFeedback } from "@/components/CommandFeedback";
import type { SpacetimeClientState } from "@/network/spacetime-client";
import { useGameSettings } from "@/settings/use-game-settings";
import { appearanceAttributes } from "@/settings/appearance";
import { formatKeyBinding } from "@/settings/keybindings";

interface MatchHudProps {
  state: SpacetimeClientState;
  onMenu: () => void;
  onSettings: (opener: HTMLElement) => void;
}

/** The canvas owns the battle. Only the actual instruments intercept world input. */
export function MatchHud({ state, onMenu, onSettings }: MatchHudProps) {
  const settings = useGameSettings();
  const [mobileOrderArmed, setMobileOrderArmed] = useState(false);
  const [buildKindActive, setBuildKindActive] = useState(false);
  const [selected, setSelected] = useState<HudSelection>(null);
  const [mapOpen, setMapOpen] = useState(() => typeof window === "undefined" || !window.matchMedia("(max-height:520px)").matches);
  const [helpOpen, setHelpOpen] = useState(false);
  useEffect(() => {
    const onSelection = (event: Event) => setSelected((event as CustomEvent<HudSelection>).detail ?? null);
    const onBuild = (event: Event) => setBuildKindActive((event as CustomEvent<{kind?:string|null}>).detail?.kind != null);
    const onOrder = (event: Event) => setMobileOrderArmed((event as CustomEvent<{armed?:boolean}>).detail?.armed === true);
    window.addEventListener(GEMINI_SELECTION_EVENT,onSelection);
    window.addEventListener(GEMINI_BUILD_MODE_EVENT,onBuild);
    window.addEventListener(MOBILE_ORDER_MODE_CHANGED_EVENT,onOrder);
    const portrait=window.matchMedia("(orientation:portrait) and (pointer:coarse)");
    const reset=()=>{if(portrait.matches)window.dispatchEvent(new Event(HUD_RESET_INTERACTION_EVENT))};
    reset();portrait.addEventListener("change",reset);
    return ()=>{
      window.removeEventListener(GEMINI_SELECTION_EVENT,onSelection);
      window.removeEventListener(GEMINI_BUILD_MODE_EVENT,onBuild);
      window.removeEventListener(MOBILE_ORDER_MODE_CHANGED_EVENT,onOrder);
      portrait.removeEventListener("change",reset);
    };
  },[]);
  useEffect(()=>{setSelected(null);setMobileOrderArmed(false);setBuildKindActive(false);setHelpOpen(false)},[state.activeMatchId]);
  const match=state.activeMatch;
  if(!match)return null;
  const summary=getHudSummary(state);
  const selectionLabel=getHudSelectionLabel(selected,state);
  const selectedIds=selected?.type==="ship"?selected.shipIds??[selected.id]:[];
  const canOrder=canArmMobileOrder(selectedIds,state,buildKindActive);
  const connected=summary.connected;
  const connectionLabel=connected?"Live":state.status==="error"||state.subscriptionStatus==="error"?"Connection error":state.status==="disconnected"?"Offline":"Reconnecting";
  return <div data-game-ui="true" data-game-hud="true" {...appearanceAttributes(settings.appearance)} data-high-contrast={settings.accessibility.highContrast} data-reduced-motion={settings.accessibility.reducedMotion} className="sea-industrial sea-hud-root sea-battle-hud pointer-events-none absolute inset-0 z-10">
    <header className="sea-battle-top">
      <div className="sea-hud-panel sea-battle-identity pointer-events-auto">
        <Anchor aria-hidden="true"/><div><strong>SEA SIEGE</strong><small>Match #{match.id.toString()} · Faction {state.myMembership?state.myMembership.slot+1:"—"}</small></div>
      </div>
      <div className="sea-battle-resources"><HudOverview summary={summary}/></div>
      <div className="sea-hud-panel sea-battle-status pointer-events-auto">
        <MatchClock match={match}/>
        <span className="sea-battle-link" data-ready={connected} role="status"><Radio aria-hidden="true"/><span>{connectionLabel}</span></span>
        <Button type="button" size="sm" variant="outline" data-game-settings-trigger="true" aria-label="Game settings" onClick={e=>onSettings(e.currentTarget)}><Settings2 aria-hidden="true"/></Button>
        <Button type="button" size="sm" variant="outline" aria-label="Game menu" onClick={()=>{window.dispatchEvent(new Event(HUD_RESET_INTERACTION_EVENT));onMenu()}}><Menu aria-hidden="true"/></Button>
      </div>
    </header>
    <div className="sea-rotate-notice pointer-events-auto" role="status">Rotate your device to landscape to play Sea Siege. Settings and menu remain available.</div>
    <div className="sea-battle-field sea-hud-field">
      <CommandFeedback/>
      {state.error&&<div className="sea-battle-connection-error pointer-events-auto" role="alert">{state.error}</div>}
      <div className="sea-battle-camera">
        <div className="sea-hud-panel sea-camera-tools pointer-events-auto" role="group" aria-label="Battlefield navigation">
          <Button type="button" variant="outline" size="sm" aria-label="Focus home base" title="Home base" onClick={()=>window.dispatchEvent(new Event(FOCUS_HOME_EVENT))}><LocateFixed aria-hidden="true"/></Button>
          <Button type="button" variant="outline" size="sm" aria-label="Find enemy" title="Find enemy" disabled={!connected||!state.visibleEnemies.length} onClick={()=>window.dispatchEvent(new Event(FOCUS_ENEMY_EVENT))}><Crosshair aria-hidden="true"/></Button>
          <Button type="button" variant="outline" size="sm" aria-label="Zoom out" onClick={()=>window.dispatchEvent(new CustomEvent(MOBILE_ZOOM_EVENT,{detail:{direction:"out"}}))}><Minus aria-hidden="true"/></Button>
          <Button type="button" variant="outline" size="sm" aria-label="Zoom in" onClick={()=>window.dispatchEvent(new CustomEvent(MOBILE_ZOOM_EVENT,{detail:{direction:"in"}}))}><Plus aria-hidden="true"/></Button>
          <Button type="button" variant="outline" size="sm" aria-label="Tactical minimap" aria-expanded={mapOpen} aria-controls="sea-live-minimap" aria-pressed={mapOpen} onClick={()=>{setMapOpen(v=>!v);setHelpOpen(false)}}><MapIcon aria-hidden="true"/></Button>
          <Button type="button" variant="outline" size="sm" aria-label="Controls help" aria-expanded={helpOpen} aria-controls="sea-controls-help" aria-pressed={helpOpen} onClick={()=>{setHelpOpen(v=>!v);setMapOpen(false)}}><Compass aria-hidden="true"/></Button>
        </div>
        <div id="sea-live-minimap" hidden={!mapOpen}>{mapOpen&&<TacticalOverview key={match.id.toString()} state={state}/>}</div>
        <section id="sea-controls-help" hidden={!helpOpen} className="sea-hud-panel sea-battle-help pointer-events-auto" aria-label="Controls help">
          <strong>Field controls</strong><p>Mouse: click to select, drag to select a fleet, right-click water or enemies to issue orders.</p>
          <p>Touch: select a ship, arm Order, then tap a target. Drag water to pan.</p>
          <p>{formatKeyBinding(settings.controls.keybindings.focusHome)} — home · {formatKeyBinding(settings.controls.keybindings.focusEnemy)} — enemy · Esc / {formatKeyBinding(settings.controls.keybindings.cancelWorldAction)} — cancel.</p>
        </section>
      </div>
      <div className="sea-battle-deck">
        <GeminiCommandDock key={match.id.toString()} state={state} selected={selected} selectionLabel={selectionLabel}
          canOrder={canOrder} orderArmed={mobileOrderArmed} onOrder={()=>window.dispatchEvent(new CustomEvent(MOBILE_ORDER_MODE_EVENT,{detail:{armed:!mobileOrderArmed&&canOrder}}))}/>
      </div>
    </div>
  </div>;
}
