import { publicSlotOptions } from "../../../spacetimedb/src/sim/capacity-policy";
export type DeploymentMode = "home" | "host" | "join" | "current";
export type MatchFilter = "lobby" | "active" | "finished";
export const LOBBY_CAPACITIES = publicSlotOptions;
export const MATCH_PAGE_SIZE = 12;
export function phaseLabel(phase: string): string {
  return phase === "lobby" ? "Lobby" : phase === "active" ? "In progress" : phase === "finished" ? "Finished" : phase === "cancelled" ? "Cancelled" : phase === "expired" ? "Expired" : "Unknown";
}
export function filterMatches<T extends { id: bigint; phase: string }>(matches: readonly T[], filter: MatchFilter, search: string): T[] {
  const query = search.trim().replace(/^#/, "");
  return matches.filter(match => (match.phase === filter || (filter === "finished" && (match.phase === "cancelled" || match.phase === "expired"))) && (!query || match.id.toString().includes(query)))
    .sort((a,b) => a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
}
export function pageMatches<T>(matches: readonly T[], requestedPage: number) {
  const pages = Math.max(1, Math.ceil(matches.length / MATCH_PAGE_SIZE));
  const page = Math.min(pages - 1, Math.max(0, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0));
  return { rows: matches.slice(page * MATCH_PAGE_SIZE, (page + 1) * MATCH_PAGE_SIZE), page, pages };
}
export function resumeLabel(phase: string, eliminated: boolean): string {
  return phase === "cancelled" || phase === "expired" ? "View closed lobby" : phase === "finished" ? "View results" : phase === "lobby" ? "Return to lobby" : eliminated ? "View elimination" : "Resume battle";
}

/** The public catalogue carries no private phase/host/results. Personal
 * history is already authorized by the server. Never query the raw match table. */
export type BrowserMatch = {id:bigint;phase:string;maxSlots:number;occupiedSlots?:number;mine:boolean};
export function browserMatches(lobbies:readonly {id:bigint;maxSlots:number;occupiedSlots:number}[], own:readonly {id:bigint;maxSlots:number;phase:string}[]):BrowserMatch[]{
  const rows=new Map<bigint,BrowserMatch>();
  for(const l of lobbies)rows.set(l.id,{id:l.id,maxSlots:l.maxSlots,occupiedSlots:l.occupiedSlots,phase:"lobby",mine:false});
  for(const m of own)rows.set(m.id,{...rows.get(m.id),id:m.id,maxSlots:m.maxSlots,phase:m.phase,mine:true});
  return [...rows.values()];
}

export function matchCountLabel(count:number,filter:MatchFilter):string{
  return count+" "+(filter==="lobby"?(count===1?"lobby":"lobbies"):(count===1?"match":"matches"));
}
