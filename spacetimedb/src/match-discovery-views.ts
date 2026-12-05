import { t } from "spacetimedb/server";
import spacetimedb, { match } from "./schema.ts";

const discoverableLobby = t.row("DiscoverableLobby", {
  id: t.u64().primaryKey(),
  maxSlots: t.u32(),
  occupiedSlots: t.u32(),
});

/** Shared, minimal joinable catalogue. Existing lobbies are open by design;
 * a future private-lobby policy must be enforced here AND in joinMatch.
 * No host identities, finished matches or private result fields. */
export const publicLobbies = spacetimedb.anonymousView(
  { name: "public_lobbies", public: true },
  t.array(discoverableLobby),
  ctx => {
    const rows: Array<{ id: bigint; maxSlots: number; occupiedSlots: number }> = [];
    for (const lobby of ctx.db.match.phase.filter("lobby")) {
      if (ctx.db.matchOrigin.matchId.find(lobby.id)?.source === "ranked_matchmaking") continue;
      const occupiedSlots = Array.from(ctx.db.factionState.matchId.filter(lobby.id)).length;
      if (occupiedSlots < lobby.maxSlots)
        rows.push({ id: lobby.id, maxSlots: lobby.maxSlots, occupiedSlots });
    }
    return rows;
  },
);

/** Member-only metadata across the match lifecycle, including durable results. */
export const myMatches = spacetimedb.view(
  { name: "my_matches", public: true },
  t.array(match.rowType),
  ctx => ctx.from.matchMember
    .where(member => member.identity.eq(ctx.sender))
    .rightSemijoin(ctx.from.match, (member, row) => member.matchId.eq(row.id)),
);

const lobbySeat=t.row("LobbySeat",{
  seatKey:t.string().primaryKey(),matchId:t.u64(),slot:t.u32(),controller:t.string(),
  difficulty:t.string(),isHost:t.bool(),isYou:t.bool(),canManageBots:t.bool(),
});

/** Member-only, lobby-only roster. Full lobbies intentionally disappear from
 * public_lobbies, so their members need a separate authorized projection.
 * Scan the admission-bounded open lobby index, not historical memberships.
 * Never expose other member identities, handles, seeds or orders. */
export const myLobbyRoster=spacetimedb.view(
  {name:"my_lobby_roster",public:true},t.array(lobbySeat),ctx=>{
    const rows:Array<{seatKey:string;matchId:bigint;slot:number;controller:string;difficulty:string;isHost:boolean;isYou:boolean;canManageBots:boolean}>=[];
    for(const lobby of ctx.db.match.phase.filter("lobby")){
      const members=[...ctx.db.matchMember.matchId.filter(lobby.id)];
      const own=members.find(m=>m.identity.isEqual(ctx.sender));
      if(!own)continue;
      const manage=lobby.host.isEqual(ctx.sender)&&ctx.db.matchOrigin.matchId.find(lobby.id)?.source==="manual";
      const bots=[...ctx.db.botController.matchId.filter(lobby.id)];
      for(const m of members)rows.push({seatKey:lobby.id+":"+m.slot,matchId:lobby.id,slot:m.slot,controller:"human",difficulty:"",isHost:lobby.host.isEqual(m.identity),isYou:m.slot===own.slot,canManageBots:manage});
      for(const b of bots)rows.push({seatKey:lobby.id+":"+b.slot,matchId:lobby.id,slot:b.slot,controller:"bot",difficulty:b.difficulty,isHost:false,isYou:false,canManageBots:manage});
    }
    return rows;
  },
);
