import type {ReducerCtx} from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import {PARTY_RULES as rules} from "./sim/party-policy.ts";
import {endPartyBundle} from "./party-queue-bundle.ts";
type Ctx=ReducerCtx<typeof spacetimedb.schemaType>;
export function partyMembers(ctx:Ctx,partyId:bigint){
  const rows=[];
  for(const row of ctx.db.partyMember.partyId.filter(partyId)){
    if(rows.length>=rules.maxMembers)throw Error("Party member bound violated");
    rows.push(row);
  }
  return rows.sort((a,b)=>a.joinedAtUs<b.joinedAtUs?-1:a.joinedAtUs>b.joinedAtUs?1:a.accountId<b.accountId?-1:1);
}
export function partyInvites(ctx:Ctx,partyId:bigint){
  const rows=[];
  for(const row of ctx.db.partyInvite.partyId.filter(partyId)){
    if(rows.length>=rules.maxInvitesPerParty)throw Error("Party invite bound violated");
    rows.push(row);
  }
  return rows;
}
export function deletePartyInvite(ctx:Ctx,id:bigint){
  const timer=ctx.db.partyInviteExpiry.inviteId.find(id);
  if(timer)ctx.db.partyInviteExpiry.scheduledId.delete(timer.scheduledId);
  ctx.db.partyInvite.id.delete(id);
}
function clearInvites(ctx:Ctx,partyId:bigint){for(const i of partyInvites(ctx,partyId))deletePartyInvite(ctx,i.id);}
export function closeParty(ctx:Ctx,partyId:bigint){
  endPartyBundle(ctx,partyId,"cancelled");
  clearInvites(ctx,partyId);
  for(const m of partyMembers(ctx,partyId))ctx.db.partyMember.accountId.delete(m.accountId);
  const timer=ctx.db.partyExpiry.partyId.find(partyId);
  if(timer)ctx.db.partyExpiry.scheduledId.delete(timer.scheduledId);
  ctx.db.socialParty.id.delete(partyId);
}
export function bumpPartyRevision(ctx:Ctx,partyId:bigint,leaderId?:bigint){
  const party=ctx.db.socialParty.id.find(partyId);
  if(!party||party.revision>=rules.maxRevision)throw Error("Invalid party revision");
  endPartyBundle(ctx,partyId,"cancelled");
  clearInvites(ctx,partyId);
  ctx.db.socialParty.id.update({...party,leaderId:leaderId??party.leaderId,revision:party.revision+1});
}
/** Leaving never modifies match membership. The oldest remaining member
 * becomes leader, with a deterministic account ID tie break. */
export function removePartyMember(ctx:Ctx,partyId:bigint,accountId:bigint){
  const party=ctx.db.socialParty.id.find(partyId),member=ctx.db.partyMember.accountId.find(accountId);
  if(!party||member?.partyId!==partyId)return;
  ctx.db.partyMember.accountId.delete(accountId);
  const rest=partyMembers(ctx,partyId);
  if(!rest.length){closeParty(ctx,partyId);return;}
  bumpPartyRevision(ctx,partyId,party.leaderId===accountId?rest[0]!.accountId:party.leaderId);
}
/** Blocking a co-member atomically leaves the shared social party; no
 * involuntary kick of the blocked user and no change to active gameplay. */
export function leaveSharedPartyOnBlock(ctx:Ctx,actor:bigint,target:bigint){
  const a=ctx.db.partyMember.accountId.find(actor),b=ctx.db.partyMember.accountId.find(target);
  if(a&&b&&a.partyId===b.partyId)removePartyMember(ctx,a.partyId,actor);
}

/** Revoke pending invitations between either account and the other's
 * current party. Direct pair-key lookups, independent of inbox retention.
 * A later unblock/re-friend must require a fresh invite generation. */
export function revokeContactPartyInvites(ctx:Ctx,a:bigint,b:bigint){
  for(const [owner,recipient] of [[a,b],[b,a]] as const){
    const member=ctx.db.partyMember.accountId.find(owner);
    if(!member)continue;
    const invite=ctx.db.partyInvite.pairKey.find(member.partyId+":"+recipient);
    if(invite)deletePartyInvite(ctx,invite.id);
  }
}
