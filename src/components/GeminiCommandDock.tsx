import { useEffect, useRef, useState } from "react";
import { Hammer, Crosshair, CircleStop, Pickaxe, X, Ship, Layers } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  GEMINI_BUILD_MODE_EVENT,
  GEMINI_BUILD_PREVIEW_EVENT,
} from "@/game/SeaScene";
import { hudSelectionKey, type HudSelection } from "@/components/hud/hud-selection";
import { buildingInfo } from "@/game/buildings/building-info";
import { EntityArt } from "@/ui-playground/PixelArt";
import { reportLiveUiOutcome } from "@/components/hud/live-ui-sound";
import { spacetimeClient, type SpacetimeClientState } from "@/network/spacetime-client";
import { CONSTRUCTION_RULES } from "../../spacetimedb/src/sim/construction";
import { ECONOMY_RULES } from "../../spacetimedb/src/sim/economy";
import { RESOURCE_TYPES, type ResourceKind } from "../../spacetimedb/src/sim/materials";
import { ShipRefitPanel } from "@/components/ShipRefitPanel";
import { BuildingInspector } from "@/components/BuildingInspector";

type BuildKind = "platform" | "shipyard" | "workshop" | "cannon" | "salvage_rig";
const BUILD_TYPES: { kind: BuildKind; label: string }[] = [
  { kind: "platform", label: "Floating Platform" },
  { kind: "shipyard", label: "Shipyard" },
  { kind: "workshop", label: "Workshop" },
  { kind: "cannon", label: "Defense Cannon" },
  { kind: "salvage_rig", label: "Salvage Rig" },
];

/**
 * Contextual construction and selection deck; all gameplay actions retain their
 * existing server-authoritative handlers.
 */
export function GeminiCommandDock({ state, selected, selectionLabel, canOrder, orderArmed, onOrder }: { state: SpacetimeClientState; selected: HudSelection; selectionLabel:string; canOrder:boolean; orderArmed:boolean; onOrder:()=>void }) {
  const [buildKind, setBuildKind] = useState<BuildKind | null>(null);
  const [pane, setPane] = useState<"build" | "selection" | null>(null);
  const buildOpener = useRef<HTMLButtonElement>(null);
  const selectionOpener = useRef<HTMLButtonElement>(null);
  const ready = state.status === "connected" && state.subscriptionStatus === "applied" && !!state.myMembership && state.activeMatch?.phase === "active";
  const selectionKey = ready ? hudSelectionKey(selected, state) : null;
  const previousSelection = useRef<string|null>(null);
  const [category,setCategory] = useState<"all"|"expand"|"fleet"|"defense">("all");
  useEffect(() => {
    const previous=previousSelection.current;
    previousSelection.current=selectionKey;
    // Selection never steals the battlefield on touch or short windows.
    // Desktop opens its inspector on a new selection; closing it stays closed.
    setPane(current=>!selectionKey?(current==="selection"?null:current):previous!==selectionKey&&!window.matchMedia("(pointer:coarse), (max-height:520px)").matches&&current!=="build"?"selection":current);
  }, [selectionKey]);
  const [pending, setPending] = useState(false);
  const pendingRef=useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    reason: string | null; count: number;
    x: number; y: number; endX: number; endY: number;
  } | null>(null);

  useEffect(() => {
    const placementPreview = (event: Event) =>
      setPreview((event as CustomEvent<{
        reason: string | null; count: number;
        x: number; y: number; endX: number; endY: number;
      }>).detail);
    const buildModeUpdate = (event: Event) => {
      const kind = (event as CustomEvent<{ kind: BuildKind | null }>).detail?.kind ?? null;
      setBuildKind(kind);
      if (kind === null) setPreview(null);
    };
    window.addEventListener(GEMINI_BUILD_MODE_EVENT, buildModeUpdate);
    window.addEventListener(GEMINI_BUILD_PREVIEW_EVENT, placementPreview);
    return () => {
      window.removeEventListener(GEMINI_BUILD_MODE_EVENT, buildModeUpdate);
      window.removeEventListener(GEMINI_BUILD_PREVIEW_EVENT, placementPreview);
    };
  }, []);

  useEffect(() => {
    setBuildKind(null);
    setPreview(null);
    window.dispatchEvent(new CustomEvent(GEMINI_BUILD_MODE_EVENT, { detail: { kind: null } }));
  }, [state.activeMatchId]);

  useEffect(() => { setError(null); }, [selectionKey]);
  useEffect(()=>{if(!error)return;const timer=window.setTimeout(()=>setError(null),4500);return()=>window.clearTimeout(timer)},[error]);

  const perform = async (job: () => Promise<void>) => {
    if (pendingRef.current || !ready) return;
    pendingRef.current=true;
    const matchId = state.activeMatchId;
    setPending(true);
    setError(null);
    try { await job(); reportLiveUiOutcome(matchId, true); }
    catch (reason: unknown) {
      reportLiveUiOutcome(matchId, false);
      setError(reason instanceof Error ? reason.message : "Command rejected by server");
    } finally { pendingRef.current=false;setPending(false); }
  };

  const beginBuild = (kind: BuildKind | null) => {
    if (kind && !ready) return;
    setBuildKind(kind);
    if (kind) { setPane(null); buildOpener.current?.focus(); }
    setPreview(null);
    setError(null);
    window.dispatchEvent(new CustomEvent(GEMINI_BUILD_MODE_EVENT, { detail: { kind } }));
  };

  const selectedShipIds = selected?.type === "ship"
    ? selected.shipIds ?? [selected.id] : [];
  const selectedShips = ready ? state.myShips.filter(ship => selectedShipIds.includes(ship.id)) : [];
  const selectedShip = selectedShips.length === 1 ? selectedShips[0] : undefined;
  const selectedBuilding = ready && selected?.type === "structure"
    ? state.battleStructures.find(st => st.id === selected.id)
    : undefined;
  const selectedAttackOrders = state.attackOrders.filter(order =>
    selectedShipIds.includes(order.shipId));
  const selectedAttack = selectedShip
    ? selectedAttackOrders.find(order => order.shipId === selectedShip.id)
    : undefined;
  const salvage = state.myFaction?.salvage ?? 0;
  const catalog=BUILD_TYPES.filter(({kind})=>category==="all"||(category==="expand"&&(kind==="platform"||kind==="salvage_rig"))||(category==="fleet"&&(kind==="shipyard"||kind==="workshop"))||(category==="defense"&&kind==="cannon"));

  const harvestNearest = (kind: ResourceKind) => {
    if (!selectedShip) return;
    const choices = kind === "iron"
      ? state.salvageNodes.filter(n => n.remaining > 0).map(n => ({
          id: n.id, gridX: n.gridX, gridY: n.gridY,
        }))
      : state.materialDeposits
          .filter(n => n.kind === kind && n.remaining > 0)
          .map(n => ({ id: n.id, gridX: n.gridX, gridY: n.gridY }));
    const node = choices.sort((a, b) =>
      Math.hypot(selectedShip.x - a.gridX - 0.5, selectedShip.y - a.gridY - 0.5) -
      Math.hypot(selectedShip.x - b.gridX - 0.5, selectedShip.y - b.gridY - 0.5))[0];
    if (!node) {
      reportLiveUiOutcome(state.activeMatchId, false);
      setError(`No ${RESOURCE_TYPES[kind].name} deposit available`);
      return;
    }
    const distance = Math.hypot(
      selectedShip.x - node.gridX - 0.5, selectedShip.y - node.gridY - 0.5);
    void perform(() => distance <= ECONOMY_RULES.harvestRangeCells
      ? kind === "iron"
        ? spacetimeClient.orderHarvest(selectedShip.id, node.id)
        : spacetimeClient.orderMaterialHarvest(selectedShip.id, node.id)
      : spacetimeClient.issueShipOrder(
        selectedShip.id, node.gridX + 0.5, node.gridY + 0.5));
  };

  return (
    <div className="sea-live-command-system">
      {error&&<div role="alert" className="sea-local-command-error pointer-events-auto">{error}<Button type="button" size="sm" variant="outline" aria-label="Dismiss command error" onClick={()=>setError(null)}><X size={15}/></Button></div>}
      {buildKind&&<div className="sea-hud-panel sea-placement-banner pointer-events-auto" role="status"><div><strong>Place {buildingInfo(buildKind).name}</strong><small>{preview?.reason??(preview?`${preview.count} valid structures`:"Choose a legal tile or drag to place a group.")}</small></div><Button type="button" variant="outline" size="sm" data-ui-sfx="cancel" onClick={()=>{beginBuild(null);buildOpener.current?.focus()}}><X aria-hidden="true"/> Cancel</Button></div>}
      <div className="sea-live-sheets">
      <section id="sea-build-sheet" hidden={pane !== "build" || !ready} className="sea-hud-panel sea-live-sheet sea-battle-sheet pointer-events-auto" aria-label="Construction catalog">
        <div className="sea-sheet-heading">
          <span className="flex items-center gap-1.5 font-bold text-sky-300 sea-printed-label">
            <Hammer className="size-4" /> BUILD CATALOG
          </span>
          <Button size="sm" variant="outline" data-ui-sfx="close" onClick={() => { setPane(null); buildOpener.current?.focus(); }} aria-label="Close construction catalog"><X aria-hidden="true"/></Button>
        </div>
        <div className="sea-catalog-filters" role="group" aria-label="Building category">{(["all","expand","fleet","defense"] as const).map(item=><Button key={item} type="button" size="sm" variant="outline" aria-pressed={category===item} onClick={()=>setCategory(item)}>{item==="all"?"All":item==="expand"?"Economy":item==="fleet"?"Fleet":"Defense"}</Button>)}</div>
        <div className="sea-live-catalog grid gap-1.5">
          {catalog.map(({ kind, label }) => {
            const cost = CONSTRUCTION_RULES.definitions[kind].cost;
            return (
              <Button
                key={kind} size="sm" data-command="build" aria-pressed={buildKind === kind}
                variant={buildKind === kind ? "default" : "outline"}
                disabled={!ready || pending || salvage < cost}
                onClick={() => beginBuild(buildKind === kind ? null : kind)}
                className="sea-live-entity h-auto min-h-11 flex-col items-center gap-1 border-slate-700 p-1.5 text-center text-[11px]"
              >
                <span className="sea-art-well"><EntityArt kind={kind}/></span><span className="sea-entity-name font-semibold">{label}</span>
                <span className="sea-card-cost">{cost} Iron</span><small className="sea-card-role">{buildingInfo(kind).role}</small>
              </Button>
            );
          })}
        </div>
        <p className="sea-battle-note">Choose a structure, then place it on connected legal tiles. Esc or Cancel exits placement.</p>
      </section>

      <section id="sea-selection-sheet" hidden={pane !== "selection" || !selectionKey} className="sea-hud-panel sea-live-sheet sea-battle-sheet pointer-events-auto" aria-label="Selected entity commands">
        <div className="sea-sheet-heading sea-printed-label">
          <span className="flex items-center gap-1"><Crosshair className="size-3.5" aria-hidden="true"/> {selectedBuilding?.kind === "shipyard" ? "SHIPYARD PRODUCTION" : selectedBuilding ? "STRUCTURE" : "FLEET COMMAND"}</span>
          <Button size="sm" variant="outline" data-ui-sfx="close" onClick={() => { setPane(null); selectionOpener.current?.focus(); }} aria-label="Close selection panel"><X aria-hidden="true"/></Button>
        </div>
        {selectedShips.length > 1 ? (
          <div className="space-y-1.5 text-xs">
            <div className="font-semibold text-sky-300">{selectedShips.length} SHIPS SELECTED</div>
            {selectedAttackOrders.length > 0 && (
              <div className="rounded border border-rose-900/60 bg-rose-950/30 px-2 py-1 text-[11px] text-rose-200">
                Attacking with {selectedAttackOrders.length} of {selectedShips.length} ships
              </div>
            )}
            <Button size="sm" variant="outline" disabled={pending}
              onClick={() => void perform(async () => {
                const results = await Promise.allSettled(
                  selectedShips.map(ship => spacetimeClient.stopShip(ship.id))
                );
                const failures = results.filter(result => result.status === "rejected");
                if (failures.length) throw new Error(`${failures.length} stop orders were rejected`);
              })}
              className="border-slate-700 text-xs text-rose-300">
              <CircleStop className="size-3 sea-stop-icon" aria-hidden="true" /> Stop selected fleet
            </Button>
            <p className="text-[10px] text-slate-400">
              Right-click an enemy ship or building to attack. Right-click water
              to move in a loose formation. Drag on empty water to deselect.
            </p>
          </div>
        ) : selectedShip ? (
          <div className="space-y-1.5 text-xs">
            <div className="sea-selected-portrait"><span className="sea-art-well">{(["scout","gunboat","siege"] as const).includes(selectedShip.kind as "scout"|"gunboat"|"siege")?<EntityArt kind={selectedShip.kind as "scout"|"gunboat"|"siege"}/>:<Ship aria-hidden="true"/>}</span><div><strong>{selectedShip.kind.toUpperCase()}</strong><small>Hull integrity · {selectedShip.hp} HP</small></div></div>
            {selectedAttack && (
              <div className="rounded border border-rose-900/60 bg-rose-950/30 px-2 py-1 text-[11px] text-rose-200">
                Attacking {selectedAttack.targetType} #{selectedAttack.targetId.toString()}
                <span className="ml-1 text-rose-300/70">· Stop cancels the order</span>
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {(["iron", "oil", "alloy", "isotope"] as const).map(kind => (
                <Button key={kind} size="sm" variant="outline" data-command="harvest"
                  disabled={pending || ECONOMY_RULES.ships[selectedShip.kind as keyof typeof ECONOMY_RULES.ships]?.harvestPerSecond === 0}
                  onClick={() => harvestNearest(kind)}
                  className="h-7 border-slate-700 px-2 text-[11px]"
                >
                  <Pickaxe className="size-3" />
                  <span style={{ color: RESOURCE_TYPES[kind].color }}>
                    {RESOURCE_TYPES[kind].name}
                  </span>
                </Button>
              ))}
              <Button size="sm" variant="outline" disabled={pending}
                onClick={() => void perform(() => spacetimeClient.stopShip(selectedShip.id))}
                className="border-slate-700 text-xs text-rose-300">
                <CircleStop className="size-3 sea-stop-icon" aria-hidden="true" /> Stop
              </Button>
            </div>
            <p className="text-[10px] text-slate-400">Right-click an enemy ship or building to attack. Pick a material to approach or gather; combat stays available.</p>
            <ShipRefitPanel key={selectedShip.id.toString()} state={state} ship={selectedShip} />
          </div>
        ) : selectedBuilding ? (
          <BuildingInspector
            state={state} building={selectedBuilding}
            pending={pending} perform={perform}
          />
        ) : (
          <p className="text-[11px] leading-5 text-slate-400">
            Click any building to inspect its purpose and status. Click an owned Shipyard to queue Scouts, Gunboats or Siege ships.
          </p>
        )}
      </section>
      </div>
      <div className="sea-hud-panel sea-command-rail pointer-events-auto">
        <div className="sea-command-selection" data-hud-selection="true" role="status"><Layers aria-hidden="true"/><span><strong>{selectionLabel}</strong><small>{orderArmed?"Tap a destination or enemy":buildKind?"Placement active":selectionKey?"Inspect or issue orders":"Choose a unit or build"}</small></span></div>
        <div className="sea-command-buttons" role="group" aria-label="Fleet and construction commands">
          <Button ref={buildOpener} type="button" variant="outline" data-command="build" data-ui-sfx={pane==="build"?"close":"open"} aria-expanded={pane==="build"&&ready} aria-pressed={pane==="build"&&ready} aria-controls="sea-build-sheet" disabled={!ready} onClick={()=>setPane(old=>old==="build"?null:"build")}><Hammer aria-hidden="true"/><span>Build</span></Button>
          <Button ref={selectionOpener} type="button" variant="outline" data-ui-sfx={pane==="selection"?"close":"open"} aria-expanded={pane==="selection"&&!!selectionKey} aria-pressed={pane==="selection"&&!!selectionKey} aria-controls="sea-selection-sheet" disabled={!selectionKey} onClick={()=>{if(buildKind)beginBuild(null);setPane(old=>old==="selection"?null:"selection")}}><Crosshair aria-hidden="true"/><span>{selectedBuilding?.kind==="shipyard"?"Production":"Inspect"}</span></Button>
          <Button type="button" variant="outline" className="sea-touch-order" data-command="move" data-ui-sfx="select" aria-pressed={orderArmed} disabled={!canOrder&&!orderArmed} aria-label={orderArmed?"Cancel target order":"Order selected ships: then tap a destination or enemy"} onClick={()=>{setPane(null);onOrder()}}><Crosshair aria-hidden="true"/><span>{orderArmed?"Cancel order":"Order"}</span></Button>
        </div>
      </div>
    </div>
  );
}
