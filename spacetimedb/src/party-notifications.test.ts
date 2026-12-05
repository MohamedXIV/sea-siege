import {expect,it} from "vitest";
import {ConnectionId,TimeDuration} from "spacetimedb";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import {PARTY_RULES as rules,NOTIFICATION_RULES} from "./sim/party-policy.ts";
import {notifySocial} from "./social-notifications.ts";
function setup(){
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const players=Array.from({length:5},(_,i)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://party-fixture.test.invalid",sub:"p"+i}),new ConnectionId(7000n+BigInt(i))));
  for(let i=0;i<4;i++)test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"party_p"+i}));
  const ids=players.slice(0,4).map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  test.clock.advance(TimeDuration.fromMillis(1000));
  const inbox=(i:number)=>mod.mySocialNotifications(test.viewContext(players[i]!));
  const roster=(i:number)=>mod.mySocialParty(test.viewContext(players[i]!));
  const enable=()=>test.withReducerTx(internal,ctx=>ctx.db.partyControl.insert({id:0,enabled:true}));
  const request=(i:number,j:number)=>test.withReducerTx(players[i]!,ctx=>mod.requestFriend(ctx,{targetId:ids[j]!}));
  const friend=(i:number,j:number)=>{
    request(i,j);
    const id=mod.mySocialRelationships(test.viewContext(players[j]!)).find(r=>r.accountId===ids[i])!.relationshipId;
    test.withReducerTx(players[j]!,ctx=>mod.acceptFriend(ctx,{relationshipId:id}));
  };
  const create=(i:number)=>test.withReducerTx(players[i]!,ctx=>mod.createSocialParty(ctx,{}));
  const invite=(i:number,j:number,partyId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.invitePartyFriend(ctx,{partyId,targetId:ids[j]!}));
  const accept=(i:number,inviteId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.acceptPartyInvite(ctx,{inviteId}));
  const join=(i:number,j:number,partyId:bigint)=>{invite(i,j,partyId);accept(j,inbox(j).find(n=>n.kind==="party-invite")!.sourceId);};
  const ready=(i:number,partyId:bigint,revision:number)=>test.withReducerTx(players[i]!,ctx=>mod.setPartyReady(ctx,{partyId,revision,ready:true}));
  const launch=(i:number,partyId:bigint,revision:number)=>test.withReducerTx(players[i]!,ctx=>mod.launchReadyParty(ctx,{partyId,revision}));
  return {test,internal,players,ids,inbox,roster,enable,request,friend,create,invite,accept,join,ready,launch};
}
it("recipient-only inbox, idempotent friend notifications and stale action suppression",()=>{
  const {test,players,ids,inbox,request}=setup();
  request(0,1);request(0,1);
  expect(inbox(0)).toEqual([]);expect(inbox(2)).toEqual([]);expect(inbox(4)).toEqual([]);
  const n=inbox(1)[0]!;expect(n).toMatchObject({actorId:ids[0],kind:"friend-request",read:false});
  test.withReducerTx(players[0]!,ctx=>mod.markNotificationRead(ctx,{notificationId:n.notificationId}));
  expect(inbox(1)[0]!.read).toBe(false);
  test.withReducerTx(players[1]!,ctx=>mod.markNotificationRead(ctx,{notificationId:n.notificationId}));
  expect(inbox(1)[0]!.read).toBe(true);
  test.withReducerTx(players[1]!,ctx=>mod.acceptFriend(ctx,{relationshipId:n.sourceId}));
  expect(inbox(1)).toEqual([]);expect(inbox(0)[0]!.kind).toBe("friend-accepted");
  const acceptedNotificationId=inbox(0)[0]!.notificationId;
  test.withReducerTx(players[2]!,ctx=>mod.dismissNotification(ctx,{notificationId:acceptedNotificationId}));
  expect(inbox(0)).toHaveLength(1);
  test.withReducerTx(players[0]!,ctx=>mod.dismissNotification(ctx,{notificationId:acceptedNotificationId}));
  expect(inbox(0)).toEqual([]);expect(test.db.socialRelationship.count()).toBe(1n);
});
it("bounded inbox evicts read first, never removes source state",()=>{
  const {test,internal,ids,friend}=setup();friend(0,1);
  test.withReducerTx(internal,ctx=>{
    for(let i=0;i<NOTIFICATION_RULES.maxInbox;i++)notifySocial(ctx,ids[0]!,ids[1]!,"friend-accepted",1000n+BigInt(i));
    const rows=[...ctx.db.socialNotification.recipientId.filter(ids[0]!)];
    expect(rows).toHaveLength(NOTIFICATION_RULES.maxInbox);
    const last=rows.at(-1)!;ctx.db.socialNotification.id.update({...last,read:true});
    notifySocial(ctx,ids[0]!,ids[1]!,"friend-accepted",9999n);
    expect(ctx.db.socialNotification.id.find(last.id)).toBeNull();
  });
  expect(test.db.socialRelationship.count()).toBe(1n);
});
it("default off, invite-only friends, generation-bound consent, private roster",()=>{
  const {test,ids,enable,friend,create,invite,accept,roster,inbox}=setup();
  expect(()=>create(0)).toThrow("Party unavailable");enable();create(0);create(0);
  const p=roster(0)[0]!;expect(roster(2)).toEqual([]);
  expect(()=>invite(0,1,p.partyId)).toThrow("Party unavailable");
  friend(0,1);friend(0,2);invite(0,1,p.partyId);invite(0,1,p.partyId);invite(0,2,p.partyId);
  const first=inbox(1).find(n=>n.kind==="party-invite")!,second=inbox(2).find(n=>n.kind==="party-invite")!;
  expect(test.db.partyInvite.count()).toBe(2n);
  expect(()=>accept(2,first.sourceId)).toThrow("Party unavailable");
  accept(1,first.sourceId);
  expect(roster(1).map(r=>r.accountId)).toEqual(ids.slice(0,2));
  expect(roster(0)[0]!.revision).toBe(p.revision+1);
  expect(()=>accept(2,second.sourceId)).toThrow("Party unavailable");
  expect(test.db.partyInvite.count()).toBe(0n);expect(test.db.partyInviteExpiry.count()).toBe(0n);
  expect(roster(2)).toEqual([]);
  expect(()=>invite(1,2,p.partyId)).toThrow("Party unavailable");
});
it("block in same party leaves blocker, deterministic leader transfer and stale readiness reset",()=>{
  const {test,players,ids,enable,friend,create,join,roster,ready}=setup();enable();friend(0,1);create(0);
  const id=roster(0)[0]!.partyId;join(0,1,id);
  const revision=roster(0)[0]!.revision;ready(0,id,revision);ready(1,id,revision);
  test.withReducerTx(players[0]!,ctx=>mod.blockPlayer(ctx,{targetId:ids[1]!}));
  expect(roster(0)).toEqual([]);expect(roster(1)[0]).toMatchObject({leaderId:ids[1],ready:false,revision:revision+1});
  expect(()=>ready(1,id,revision)).toThrow("Party unavailable");
  expect(test.db.match.count()).toBe(0n);
  test.withReducerTx(players[1]!,ctx=>mod.leaveSocialParty(ctx,{partyId:id}));
  expect(test.db.socialParty.count()).toBe(0n);expect(test.db.partyExpiry.count()).toBe(0n);
});
it("invite and party one-shot expiry, stale and external callbacks cannot affect new rows",()=>{
  const {test,internal,players,enable,friend,create,invite,accept,roster,inbox}=setup();enable();friend(0,1);create(0);
  const id=roster(0)[0]!.partyId;invite(0,1,id);
  const timer=[...test.db.partyInviteExpiry.iter()][0]!,pTimer=[...test.db.partyExpiry.iter()][0]!;
  expect(()=>test.withReducerTx(players[1]!,ctx=>mod.expirePartyInvite(ctx,{arg:timer}))).toThrow("internal-only");
  expect(()=>test.withReducerTx(internal,ctx=>mod.expirePartyInvite(ctx,{arg:timer}))).toThrow("not due");
  test.clock.advance(TimeDuration.fromMillis(Number(rules.inviteTtlUs/1000n)));
  expect(()=>accept(1,timer.inviteId)).toThrow("Party unavailable");
  test.withReducerTx(internal,ctx=>mod.expirePartyInvite(ctx,{arg:timer}));
  expect(inbox(1).some(n=>n.kind==="party-invite")).toBe(false);
  invite(0,1,id);test.withReducerTx(internal,ctx=>mod.expirePartyInvite(ctx,{arg:timer}));
  expect(test.db.partyInvite.count()).toBe(1n);
  test.clock.advance(TimeDuration.fromMillis(Number(rules.partyTtlUs/1000n)));
  test.withReducerTx(internal,ctx=>mod.expireSocialParty(ctx,{arg:pTimer}));
  expect(roster(0)).toEqual([]);expect(test.db.partyInvite.count()).toBe(0n);expect(test.db.partyInviteExpiry.count()).toBe(0n);
  create(0);expect(roster(0)[0]!.partyId).not.toBe(id);
  test.withReducerTx(internal,ctx=>mod.expireSocialParty(ctx,{arg:pTimer}));
  expect(roster(0)).toHaveLength(1);
});
it.each([2,3,4])("atomic ready party launch with %i humans and shared matchmaking assignment",size=>{
  const {test,players,ids,enable,friend,create,join,roster,ready,launch}=setup();enable();create(0);
  const id=roster(0)[0]!.partyId;
  for(let i=1;i<size;i++){friend(0,i);join(0,i,id);}
  const revision=roster(0)[0]!.revision;
  expect(()=>launch(0,id,revision)).toThrow("not ready");
  for(let i=0;i<size;i++)ready(i,id,revision);
  expect(()=>launch(1,id,revision)).toThrow("Party unavailable");
  launch(0,id,revision);launch(0,id,revision);
  const matchId=roster(0)[0]!.lastMatchId;
  expect(test.db.match.count()).toBe(1n);
  expect([...test.db.matchMember.matchId.filter(matchId)]).toHaveLength(size);
  expect([...test.db.ship.matchId.filter(matchId)]).toHaveLength(size);
  expect(test.db.matchmakingTicket.count()).toBe(BigInt(size));
  for(let i=0;i<size;i++){
    expect(mod.myMatchmakingTickets(test.viewContext(players[i]!))[0]).toMatchObject({status:"matched",matchedMatchId:matchId});
    expect(roster(i).every(r=>!r.ready)).toBe(true);
  }
  expect(test.db.matchmakingTicketExpiry.count()).toBe(0n);
});
it("solo queue conflict and allocation rollback preserve party consent and no partial assignment",()=>{
  const {test,internal,players,enable,friend,create,join,roster,ready,launch}=setup();enable();friend(0,1);create(0);
  const id=roster(0)[0]!.partyId;join(0,1,id);const rev=roster(0)[0]!.revision;ready(0,id,rev);ready(1,id,rev);
  test.withReducerTx(players[1]!,ctx=>mod.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots:2,maxSlots:2}));
  expect(()=>launch(0,id,rev)).toThrow("already matchmaking");
  const ticket=mod.myMatchmakingTickets(test.viewContext(players[1]!))[0]!;
  test.withReducerTx(players[1]!,ctx=>mod.cancelMatchmakingTicket(ctx,{ticketId:ticket.id}));
  expect(()=>test.withReducerTx(players[0]!,ctx=>{mod.launchReadyParty(ctx,{partyId:id,revision:rev});throw Error("forced rollback");})).toThrow("forced rollback");
  expect(test.db.match.count()).toBe(0n);expect(test.db.matchmakingTicket.count()).toBe(1n);
  expect(roster(0).every(r=>r.ready)).toBe(true);
  launch(0,id,rev);expect(test.db.match.count()).toBe(1n);
});

it("canonical invitations survive inbox dismissal and friendship revocation hides them",()=>{
  const {test,players,enable,friend,create,invite,accept,roster,inbox}=setup();enable();friend(0,1);create(0);
  const id=roster(0)[0]!.partyId;invite(0,1,id);
  const notice=inbox(1).find(n=>n.kind==="party-invite")!;
  test.withReducerTx(players[1]!,ctx=>mod.dismissNotification(ctx,{notificationId:notice.notificationId}));
  const pending=()=>mod.myPartyInvites(test.viewContext(players[1]!));
  expect(pending()).toHaveLength(1);
  expect(mod.myPartyInvites(test.viewContext(players[2]!))).toEqual([]);
  const rel=mod.mySocialRelationships(test.viewContext(players[1]!))[0]!;
  test.withReducerTx(players[1]!,ctx=>mod.removeFriend(ctx,{relationshipId:rel.relationshipId}));
  expect(pending()).toEqual([]);expect(()=>accept(1,notice.sourceId)).toThrow("Party unavailable");
});
it("completed allocation advances consent generation; stale rematch request is rejected",()=>{
  const {test,players,enable,friend,create,join,roster,ready,launch}=setup();enable();friend(0,1);create(0);
  const id=roster(0)[0]!.partyId;join(0,1,id);const rev=roster(0)[0]!.revision;
  ready(0,id,rev);ready(1,id,rev);launch(0,id,rev);
  const first=roster(0)[0]!.lastMatchId,next=roster(0)[0]!.revision;
  expect(next).toBe(rev+1);
  test.withReducerTx(players[0]!,ctx=>mod.cancelLobby(ctx,{matchId:first}));
  expect(()=>ready(0,id,rev)).toThrow("Party unavailable");
  ready(0,id,next);ready(1,id,next);
  expect(()=>launch(0,id,rev)).toThrow("Party unavailable");
  launch(0,id,next);expect(roster(0)[0]!.lastMatchId).not.toBe(first);
});

it("contact removal or block permanently revokes pending invitation; re-friend needs a fresh generation",()=>{
  const {test,players,ids,enable,friend,create,invite,accept,roster}=setup();enable();friend(0,1);create(0);
  const partyId=roster(0)[0]!.partyId;
  const invites=()=>mod.myPartyInvites(test.viewContext(players[1]!));
  invite(0,1,partyId);const first=invites()[0]!.inviteId;
  const rel=mod.mySocialRelationships(test.viewContext(players[1]!))[0]!.relationshipId;
  test.withReducerTx(players[1]!,ctx=>mod.removeFriend(ctx,{relationshipId:rel}));
  expect(test.db.partyInvite.count()).toBe(0n);expect(test.db.partyInviteExpiry.count()).toBe(0n);
  friend(0,1);expect(invites()).toEqual([]);expect(()=>accept(1,first)).toThrow("Party unavailable");
  invite(0,1,partyId);const second=invites()[0]!.inviteId;expect(second).not.toBe(first);
  test.withReducerTx(players[1]!,ctx=>mod.blockPlayer(ctx,{targetId:ids[0]!}));
  expect(test.db.partyInvite.count()).toBe(0n);expect(test.db.partyInviteExpiry.count()).toBe(0n);
  const block=mod.mySocialBlocks(test.viewContext(players[1]!))[0]!.blockId;
  test.withReducerTx(players[1]!,ctx=>mod.unblockPlayer(ctx,{blockId:block}));
  friend(0,1);expect(invites()).toEqual([]);expect(()=>accept(1,second)).toThrow("Party unavailable");
});

function mixedSetup(){
  const s=setup();s.enable();
  const party=(leader:number,others:number[])=>{
    s.create(leader);const id=s.roster(leader)[0]!.partyId;
    for(const i of others){s.friend(leader,i);s.join(leader,i,id);}
    const rev=s.roster(leader)[0]!.revision;
    for(const i of [leader,...others])s.ready(i,id,rev);
    return {id,rev,leader};
  };
  const queue=(p:{id:bigint;rev:number;leader:number},minSlots=4,maxSlots=4)=>s.test.withReducerTx(s.players[p.leader]!,ctx=>mod.enqueueReadyParty(ctx,{partyId:p.id,revision:p.rev,minSlots,maxSlots}));
  const solo=(i:number,minSlots=4,maxSlots=4)=>s.test.withReducerTx(s.players[i]!,ctx=>mod.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots,maxSlots}));
  const ticket=(i:number)=>mod.myMatchmakingTickets(s.test.viewContext(s.players[i]!))[0]!;
  return {...s,party,queue,solo,ticket};
}
it.each([{parts:[2,1,1]},{parts:[2,2]},{parts:[3,1]},{parts:[4]}])("mixed full allocation without splitting ($parts)",({parts})=>{
  const s=mixedSetup();let offset=0;
  for(const size of parts){
    if(size===1){s.solo(offset);offset++;continue;}
    const p=s.party(offset,Array.from({length:size-1},(_,i)=>offset+i+1));
    s.queue(p);offset+=size;
  }
  expect(offset).toBe(4);expect(s.test.db.match.count()).toBe(1n);
  const id=s.ticket(0).matchedMatchId;
  for(let i=0;i<4;i++)expect(s.ticket(i)).toMatchObject({status:"matched",matchedMatchId:id});
  expect([...s.test.db.matchMember.matchId.filter(id)]).toHaveLength(4);
  expect(s.test.db.partyQueueBundle.count()).toBe(0n);expect(s.test.db.partyQueueSeat.count()).toBe(0n);
  expect(s.test.db.matchmakingTicketExpiry.count()).toBe(0n);expect(s.test.db.matchmakingRetry.count()).toBe(0n);
});
it("incompatible sizes cannot split party; duplicate retry and solo conflict",()=>{
  const s=mixedSetup(),p=s.party(0,[1]);s.queue(p,3,4);s.queue(p,3,4);
  expect(s.test.db.matchmakingTicket.count()).toBe(2n);
  expect(s.test.db.admissionWindow.key.find("global:matchmaking_enqueue:hour")?.accepted).toBe(2);
  expect(()=>s.solo(1,3,4)).toThrow("active party matchmaking");
  s.solo(2,2,2);expect(s.test.db.match.count()).toBe(0n);
  s.solo(3,3,3);
  expect(s.ticket(0).matchedMatchId).toBe(s.ticket(1).matchedMatchId);
  expect(s.ticket(3).matchedMatchId).toBe(s.ticket(0).matchedMatchId);
  expect(s.ticket(2).status).toBe("queued");
});
it.each(["cancel","unready","leave","expire","block"])("bundle cancellation via %s invalidates every seat and consent",action=>{
  const s=mixedSetup(),p=s.party(0,[1]);s.queue(p);
  const ticket=s.ticket(1),timer=s.test.db.matchmakingTicketExpiry.ticketId.find(ticket.id)!;
  expect(()=>s.test.withReducerTx(s.players[2]!,ctx=>mod.cancelMatchmakingTicket(ctx,{ticketId:ticket.id}))).toThrow("unavailable");
  if(action==="cancel")s.test.withReducerTx(s.players[1]!,ctx=>mod.cancelMatchmakingTicket(ctx,{ticketId:ticket.id}));
  if(action==="unready")s.test.withReducerTx(s.players[1]!,ctx=>mod.setPartyReady(ctx,{partyId:p.id,revision:p.rev,ready:false}));
  if(action==="leave")s.test.withReducerTx(s.players[1]!,ctx=>mod.leaveSocialParty(ctx,{partyId:p.id}));
  if(action==="block")s.test.withReducerTx(s.players[1]!,ctx=>mod.blockPlayer(ctx,{targetId:s.ids[0]!}));
  if(action==="expire"){
    s.test.clock.advance(TimeDuration.fromMillis(300000));
    s.test.withReducerTx(s.internal,ctx=>mod.expireMatchmakingTicket(ctx,{arg:timer}));
  }
  for(let i=0;i<2;i++)expect(s.ticket(i).status).toBe(action==="expire"?"expired":"cancelled");
  expect(s.test.db.partyQueueBundle.count()).toBe(0n);expect(s.test.db.partyQueueSeat.count()).toBe(0n);
  expect(s.test.db.matchmakingTicketExpiry.count()).toBe(0n);
  expect(s.roster(0)[0]!.revision).toBeGreaterThan(p.rev);
  expect(()=>s.queue(p)).toThrow("Party unavailable");
  s.solo(1);expect(s.ticket(1).status).toBe("queued");
  s.test.withReducerTx(s.internal,ctx=>mod.expireMatchmakingTicket(ctx,{arg:timer}));
  expect(s.ticket(1).status).toBe("queued");
});
it("atomic mixed allocation rollback keeps existing whole bundle queued",()=>{
  const s=mixedSetup(),p=s.party(0,[1]);s.queue(p,3,3);
  expect(()=>s.test.withReducerTx(s.players[2]!,ctx=>{
    mod.enqueueMatchmakingTicket(ctx,{mode:"casual",minSlots:3,maxSlots:3});throw Error("forced allocation rollback");
  })).toThrow("forced allocation rollback");
  expect(s.test.db.match.count()).toBe(0n);
  expect(s.test.db.partyQueueBundle.count()).toBe(1n);expect(s.test.db.partyQueueSeat.count()).toBe(2n);
  expect(s.ticket(0).status).toBe("queued");expect(s.ticket(1).status).toBe("queued");
  expect(s.test.db.matchmakingTicket.count()).toBe(2n);
  s.solo(2,3,3);expect(s.test.db.match.count()).toBe(1n);
});
