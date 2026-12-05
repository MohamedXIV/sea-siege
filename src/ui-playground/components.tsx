import type { ComponentProps, ReactNode } from "react";
import { ArrowUpRight, Crosshair, Pickaxe, X, Hammer, Info } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Command, CatalogEntry } from "./catalog";
import { EntityArt, ResourceArt } from "./PixelArt";

export function GamePanel({ children, className = "", ...props }: ComponentProps<"section">) {
  return <section className={"ss-panel " + className} {...props}>{children}</section>;
}
export function GameButton({ className = "", children, ...props }: ComponentProps<"button">) {
  return <Button type="button" variant="outline" className={"ss-button " + className} {...props}>{children}</Button>;
}
export function Meter({ label, value, max, tone = "health" }: { label: string; value: number; max: number; tone?: "health" | "progress" }) {
  const percent = max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0;
  return <div className="ss-meter" data-tone={tone}><span>{label}</span><progress aria-label={label} max={100} value={percent}/></div>;
}
const commandIcons = { move: ArrowUpRight, attack: Crosshair, harvest: Pickaxe, cancel: X, build: Hammer, details: Info };
export function CommandButton({ command, active, disabled = false, onClick }: { command: Command; active?: boolean; disabled?: boolean; onClick: () => void }) {
  const Icon = commandIcons[command.icon];
  return <GameButton data-sfx={command.id==="cancel"?"cancel":command.mode?"click":"open"} className={"ss-command ss-command-" + command.icon} aria-pressed={active} disabled={disabled} onClick={onClick}><span className="ss-command-icon"><Icon aria-hidden="true"/></span><span className="ss-command-label">{command.label}</span></GameButton>;
}
export function EntityCard({ entry, onClick }: { entry: CatalogEntry; onClick: () => void }) {
  return <GameButton data-sfx={entry.kind==="ship"?"queue":"click"} className="ss-entity-card" onClick={onClick} disabled={entry.demo}>
    <span className="ss-art-well"><EntityArt kind={entry.art}/></span><strong>{entry.name}</strong>
    <span className="ss-cost ss-card-cost">{Object.entries(entry.cost).map(([kind, amount]) => <span key={kind}><ResourceArt kind={kind}/><span>{amount} <span className="ss-sr-only">{kind}</span></span></span>)}</span>
    {entry.demo && <small className="ss-fixture-label">Layout fixture</small>}
  </GameButton>;
}
export function ResourceCounter({ kind, value }: { kind: string; value: number }) {
  return <div className="ss-resource" title={kind}><ResourceArt kind={kind}/><div className="ss-resource-value"><span className="ss-resource-name" aria-hidden="true">{kind}</span><strong><span className="ss-sr-only">{kind}: </span>{value.toLocaleString("en-US")}</strong></div></div>;
}
export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="ss-section-title"><div><span className="ss-kicker">Tactical console</span><h2>{children}</h2></div>{action}</div>;
}
