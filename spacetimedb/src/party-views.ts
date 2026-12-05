import {t} from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import {PARTY_RULES as rules} from "./sim/party-policy.ts";
import {socialContactAllowed} from "./social-access.ts";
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
