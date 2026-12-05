import { SenderError,type ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { MATCH_CAPACITY } from "./sim/capacity-policy.ts";
import { socialContactAllowed } from "./social-access.ts";
import { socialDirectionKey } from "./sim/social-policy.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
export function chatAccount(ctx:Ctx){
  if(ctx.senderAuth.isInternal)throw new SenderError("Player identity required");
  const account=ctx.db.playerAccount.identity.find(ctx.sender);
  const profile=account&&ctx.db.playerProfile.accountId.find(account.id);
  if(!account||!profile)throw new SenderError("Registered profile required");
  return {id:account.id,handle:profile.handle};
}
export function requireChatEnabled(ctx:Ctx){
  if(!ctx.db.chatControl.id.find(0)?.enabled)throw new SenderError("Chat unavailable");
}
/** Current member, never arbitrary match ID access. Historical member may
 * report/read retained history; only lobby/active can send. */
export function chatMatch(ctx:Ctx,matchId:bigint){
  const match=ctx.db.match.id.find(matchId);
  if(!match)return null;
  let seen=0,member=false;
  for(const row of ctx.db.matchMember.matchId.filter(matchId)){
    if(++seen>MATCH_CAPACITY.engineMaxSlots)throw Error("Invalid match membership bound");
    if(row.identity.isEqual(ctx.sender))member=true;
  }
  return member?match:null;
}
export function chatVisible(ctx:Ctx,viewer:bigint,author:bigint){
  return viewer===author||(socialContactAllowed(ctx,viewer,author)&&
    !ctx.db.chatMute.directionKey.find(socialDirectionKey(viewer,author)));
}
