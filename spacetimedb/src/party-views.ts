import {t} from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import {PARTY_RULES as rules} from "./sim/party-policy.ts";
import {socialContactAllowed} from "./social-access.ts";
import {socialPairKey} from "./sim/social-policy.ts";
const memberRow=t.row("PartyRosterProjection",{accountId:t.u64().primaryKey(),handle:t.string(),partyId:t.u64(),leaderId:t.u64(),revision:t.u32(),ready:t.bool(),expiresAtUs:t.i64(),lastMatchId:t.u64()});
export const mySocialParty=spacetimedb.view({name:"my_social_party",public:true},t.array(memberRow),ctx=>{
  const a=ctx.db.playerAccount.identity.find(ctx.sender);
  const own=a&&ctx.db.partyMember.accountId.find(a.id),p=own&&ctx.db.socialParty.id.find(own.partyId);
  if(!a||!p)return [];
  const rows:{accountId:bigint;handle:string;partyId:bigint;leaderId:bigint;revision:number;ready:boolean;expiresAtUs:bigint;lastMatchId:bigint}[]=[];
  for(const m of ctx.db.partyMember.partyId.filter(p.id)){
    if(rows.length>=rules.maxMembers)throw Error("Party bound violated");
    if(!socialContactAllowed(ctx,a.id,m.accountId))continue;
    rows.push({accountId:m.accountId,handle:ctx.db.playerProfile.accountId.find(m.accountId)?.handle??"",partyId:p.id,leaderId:p.leaderId,
      revision:p.revision,ready:m.readyRevision===p.revision,expiresAtUs:p.expiresAtUs,lastMatchId:p.lastMatchId});
  }
  return rows;
});

const inviteRow=t.row("PartyInviteProjection",{inviteId:t.u64().primaryKey(),partyId:t.u64(),inviterId:t.u64(),handle:t.string(),revision:t.u32(),expiresAtUs:t.i64()});
/** Canonical recipient-only invitation list, independent of inbox retention.
 * Expiry reducer invalidates the view; acceptance also checks the real clock. */
export const myPartyInvites=spacetimedb.view({name:"my_party_invites",public:true},t.array(inviteRow),ctx=>{
  const a=ctx.db.playerAccount.identity.find(ctx.sender);
  if(!a||!ctx.db.playerProfile.accountId.find(a.id)||ctx.db.partyMember.accountId.find(a.id))return [];
  const rows:{inviteId:bigint;partyId:bigint;inviterId:bigint;handle:string;revision:number;expiresAtUs:bigint}[]=[];
  let seen=0;
  for(const i of ctx.db.partyInvite.recipientId.filter(a.id)){
    if(++seen>rules.maxInvitesPerRecipient)throw Error("Invite recipient bound violated");
    const p=ctx.db.socialParty.id.find(i.partyId),profile=ctx.db.playerProfile.accountId.find(i.inviterId);
    if(!p||!profile||p.leaderId!==i.inviterId||p.revision!==i.revision||!socialContactAllowed(ctx,a.id,i.inviterId)||
       ctx.db.socialRelationship.pairKey.find(socialPairKey(a.id,i.inviterId))?.state!=="friend")continue;
    let allowed=true,n=0;
    for(const m of ctx.db.partyMember.partyId.filter(p.id)){
      if(++n>rules.maxMembers)throw Error("Party bound violated");
      if(!socialContactAllowed(ctx,a.id,m.accountId))allowed=false;
    }
    if(!allowed||n>=rules.maxMembers)continue;
    rows.push({inviteId:i.id,partyId:p.id,inviterId:i.inviterId,handle:profile.handle,revision:i.revision,expiresAtUs:i.expiresAtUs});
  }
  return rows.sort((a,b)=>a.inviteId<b.inviteId?-1:a.inviteId>b.inviteId?1:0);
});
