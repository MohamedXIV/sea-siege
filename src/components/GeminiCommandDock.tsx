import { useEffect, useRef, useState } from "react";
import { Hammer, Crosshair, CircleStop, Pickaxe } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  GEMINI_BUILD_MODE_EVENT, GEMINI_FEEDBACK_EVENT,
  GEMINI_BUILD_PREVIEW_EVENT,
} from "@/game/SeaScene";
import { hudSelectionKey, type HudSelection } from "@/components/hud/hud-selection";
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
 * Minimal functional version of Gemini's Construction Dock + Selection Panel.
 * The server remains authoritative; all buttons invoke real reducers.
 */
export function GeminiCommandDock({ state, selected }: { state: SpacetimeClientState; selected: HudSelection }) {
  const [buildKind, setBuildKind] = useState<BuildKind | null>(null);
  const [pane, setPane] = useState<"build" | "selection" | null>(null);
  const buildOpener = useRef<HTMLButtonElement>(null);
  const selectionOpener = useRef<HTMLButtonElement>(null);
  const selectionKey = hudSelectionKey(selected, state);
  const ready = state.status === "connected" && state.subscriptionStatus === "applied" && !!state.myMembership && state.activeMatch?.phase === "active";
  useEffect(() => { setPane(selectionKey ? "selection" : null); }, [selectionKey]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    reason: string | null; count: number;
    x: number; y: number; endX: number; endY: number;
  } | null>(null);

  useEffect(() => {
    const feedback = (event: Event) => {
      const detail = (event as CustomEvent<{ message: string; success?: boolean }>).detail;
      if (detail?.success) {
        setConfirmation(detail.message);
        setError(null);
      } else {
        setError(detail?.message || "Command rejected");
        setConfirmation(null);
      }
    };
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
    window.addEventListener(GEMINI_FEEDBACK_EVENT, feedback);
    window.addEventListener(GEMINI_BUILD_PREVIEW_EVENT, placementPreview);
    return () => {
      window.removeEventListener(GEMINI_BUILD_MODE_EVENT, buildModeUpdate);
      window.removeEventListener(GEMINI_FEEDBACK_EVENT, feedback);
      window.removeEventListener(GEMINI_BUILD_PREVIEW_EVENT, placementPreview);
    };
  }, []);

  useEffect(() => {
    setBuildKind(null);
    setPreview(null);
    window.dispatchEvent(new CustomEvent(GEMINI_BUILD_MODE_EVENT, { detail: { kind: null } }));
  }, [state.activeMatchId]);

  useEffect(() => { setError(null); }, [selected]);

  const perform = async (job: () => Promise<void>) => {
    if (pending || !ready) return;
    const matchId = state.activeMatchId;
    setPending(true);
    setError(null);
    setConfirmation(null);
    try { await job(); reportLiveUiOutcome(matchId, true); }
    catch (reason: unknown) {
      reportLiveUiOutcome(matchId, false);
      setError(reason instanceof Error ? reason.message : "Command rejected by server");
    } finally { setPending(false); }
  };

  const beginBuild = (kind: BuildKind | null) => {
    if (kind && !ready) return;
    setBuildKind(kind);
    if (kind) { setPane(null); buildOpener.current?.focus(); }
    setPreview(null);
    setError(null);
    setConfirmation(null);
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
    <div className="sea-context-deck mt-2 grid gap-2">
      <div className="sea-context-actions flex flex-wrap gap-1.5">
        <Button ref={buildOpener} size="sm" variant="outline" data-command="build" data-ui-sfx="open" aria-expanded={pane === "build"} aria-pressed={pane === "build"} aria-controls="sea-build-sheet" disabled={!ready} onClick={() => setPane(old => old === "build" ? null : "build")}><Hammer className="size-4" aria-hidden="true"/> Build</Button>
        <Button ref={selectionOpener} size="sm" variant="outline" data-ui-sfx="open" aria-expanded={pane === "selection" && !!selectionKey} aria-pressed={pane === "selection" && !!selectionKey} aria-controls="sea-selection-sheet" disabled={!selectionKey} onClick={() => { if (buildKind) beginBuild(null); setPane(old => old === "selection" ? null : "selection"); }}><Crosshair className="size-4" aria-hidden="true"/> {selectedBuilding?.kind === "shipyard" ? "Production" : "Selection"}</Button>
        {buildKind && <Button size="sm" variant="outline" data-ui-sfx="cancel" onClick={() => { beginBuild(null); buildOpener.current?.focus(); }}>Cancel placement</Button>}
      </div>
      {buildKind && <p role="status" className="sea-placement-status text-[11px]">Placing {buildKind.replace(/_/g," ")} · choose a legal location or cancel.{preview && <> {preview.reason ?? `${preview.count} valid structures`}</>}</p>}
      <section id="sea-build-sheet" hidden={pane !== "build"} className="sea-live-sheet" aria-label="Construction catalog">
        <div className="mb-2 flex items-center justify-between text-xs">
          <span className="flex items-center gap-1.5 font-bold text-sky-300 sea-printed-label">
            <Hammer className="size-3.5" /> CONSTRUCTION DOCK
          </span>
          <Button size="sm" variant="outline" data-ui-sfx="close" onClick={() => { setPane(null); buildOpener.current?.focus(); }}>Close</Button>
        </div>
        <div className="sea-live-catalog grid gap-1.5">
          {BUILD_TYPES.map(({ kind, label }) => {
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
                <span className="font-mono text-amber-300">{cost} Iron</span>
              </Button>
            );
          })}
        </div>
        <div className="mt-1 text-[10px] leading-relaxed text-slate-400">
          {buildKind
            ? "Drag to build a rectangular group (up to 64). Start/end must be legal; 2×2 buildings need aligned endpoints. Esc / right-click cancels. Green = valid, red = blocked."
            : "Build in the map, starting with connected floating platforms. Right-click issues ship movement."}
        </div>
        {buildKind && preview && (
          <p role="status" className={`mt-1 text-[10px] ${preview.reason ? "text-rose-300" : "text-emerald-300"}`}>
            {preview.reason ?? `${preview.count} valid structures`} · ({preview.x}, {preview.y}) → ({preview.endX}, {preview.endY})
          </p>
        )}
      </section>

      <section id="sea-selection-sheet" hidden={pane !== "selection" || !selectionKey} className="sea-live-sheet min-w-0" aria-label="Selected entity commands">
        <div className="mb-2 flex items-center justify-between gap-1.5 text-xs font-bold text-sky-300 sea-printed-label">
          <span className="flex items-center gap-1"><Crosshair className="size-3.5" aria-hidden="true"/> {selectedBuilding?.kind === "shipyard" ? "SHIPYARD PRODUCTION" : "TACTICAL COMMAND"}</span>
          <Button size="sm" variant="outline" data-ui-sfx="close" onClick={() => { setPane(null); selectionOpener.current?.focus(); }}>Close</Button>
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
            <div className="font-semibold text-white">{selectedShip.kind.toUpperCase()} · HP {selectedShip.hp}</div>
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
      {error && <p role="alert" className="mt-1 text-[11px] text-rose-300">{error}</p>}
      {confirmation && <p role="status" className="mt-1 text-[11px] text-emerald-300">{confirmation}</p>}
    </div>
  );
}
