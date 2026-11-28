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
export function Meter({ label, value, max }: { label: string; value: number; max: number }) {
  const percent = max > 0 ? Math.max(0, Math.min(100, value / max * 100)) : 0;
  return <div className="ss-meter"><span>{label}</span><progress aria-label={label} max={100} value={percent}/></div>;
}
const commandIcons = { move: ArrowUpRight, attack: Crosshair, harvest: Pickaxe, cancel: X, build: Hammer, details: Info };
export function CommandButton({ command, active, onClick }: { command: Command; active?: boolean; onClick: () => void }) {
  const Icon = commandIcons[command.icon];
  return <GameButton className={"ss-command ss-command-" + command.icon} aria-pressed={active} onClick={onClick}><Icon aria-hidden="true"/><span>{command.label}</span></GameButton>;
}
export function EntityCard({ entry, onClick }: { entry: CatalogEntry; onClick: () => void }) {
  return <GameButton className="ss-entity-card" onClick={onClick} disabled={entry.demo}>
    <EntityArt kind={entry.art}/><strong>{entry.name}</strong>
    <span className="ss-cost">{Object.entries(entry.cost).map(([kind, amount]) => <span key={kind}><ResourceArt kind={kind}/><span>{amount} <span className="ss-sr-only">{kind}</span></span></span>)}</span>
    {entry.demo && <small>Layout fixture</small>}
  </GameButton>;
}
export function ResourceCounter({ kind, value }: { kind: string; value: number }) {
  return <div className="ss-resource" title={kind}><ResourceArt kind={kind}/><span className="ss-resource-name">{kind}</span><strong>{value.toLocaleString("en-US")}</strong><span className="ss-sr-only">{kind}</span></div>;
}
export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="ss-section-title"><h2>{children}</h2>{action}</div>;
}
