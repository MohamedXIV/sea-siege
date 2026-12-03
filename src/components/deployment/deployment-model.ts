export type DeploymentMode = "home" | "host" | "join" | "current";
export type MatchFilter = "lobby" | "active" | "finished";
export const LOBBY_CAPACITIES = [2, 4, 6, 8] as const;
export const MATCH_PAGE_SIZE = 12;
export function phaseLabel(phase: string): string {
  return phase === "lobby" ? "Lobby" : phase === "active" ? "In progress" : phase === "finished" ? "Finished" : "Unknown";
}
export function filterMatches<T extends { id: bigint; phase: string }>(matches: readonly T[], filter: MatchFilter, search: string): T[] {
  const query = search.trim().replace(/^#/, "");
  return matches.filter(match => match.phase === filter && (!query || match.id.toString().includes(query)))
    .sort((a,b) => a.id === b.id ? 0 : a.id > b.id ? -1 : 1);
}
export function pageMatches<T>(matches: readonly T[], requestedPage: number) {
  const pages = Math.max(1, Math.ceil(matches.length / MATCH_PAGE_SIZE));
  const page = Math.min(pages - 1, Math.max(0, Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 0));
  return { rows: matches.slice(page * MATCH_PAGE_SIZE, (page + 1) * MATCH_PAGE_SIZE), page, pages };
}
export function resumeLabel(phase: string, eliminated: boolean): string {
  return phase === "finished" ? "View results" : phase === "lobby" ? "Return to lobby" : eliminated ? "View elimination" : "Resume battle";
}
