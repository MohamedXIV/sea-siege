import {expect,it} from "vitest";
import {ConnectionId,TimeDuration} from "spacetimedb";
import {createModuleTestHarness,TestAuth} from "spacetimedb/server/test-utils";
import spacetimedb,* as mod from "./index";
import {CHAT_RULES as rules,normalizeChatBody,validChatNonce} from "./sim/chat-policy.ts";
import {utcWindowStart} from "./sim/admission-policy.ts";
function setup(){
  const test=createModuleTestHarness(spacetimedb,mod),internal=TestAuth.internal();
  const players=Array.from({length:5},(_,i)=>TestAuth.fromJwtPayload(JSON.stringify({iss:"https://chat-fixture.test.invalid",sub:"p"+i}),new ConnectionId(6000n+BigInt(i))));
  for(let i=0;i<4;i++)test.withReducerTx(players[i]!,ctx=>mod.registerPlayerProfile(ctx,{handle:"chat_p"+i}));
  const ids=players.slice(0,4).map(p=>mod.myPlayerAccount(test.viewContext(p))[0]!.accountId);
  test.clock.advance(TimeDuration.fromMillis(1000));
  test.withReducerTx(players[0]!,ctx=>mod.createMatch(ctx,{maxSlots:2}));
  const matchId=[...test.db.match.iter()][0]!.id;
  test.withReducerTx(players[1]!,ctx=>mod.joinMatch(ctx,{matchId}));
  const enable=()=>test.withReducerTx(internal,ctx=>ctx.db.chatControl.insert({id:0,enabled:true}));
  const grant=(i:number,role:string)=>test.withReducerTx(internal,ctx=>ctx.db.moderationOperator.insert({identity:test.viewContext(players[i]!).sender,role}));
  const send=(i:number,nonce="a",body="Hello fleet")=>test.withReducerTx(players[i]!,ctx=>mod.sendMatchChat(ctx,{matchId,nonce,body}));
  const history=(i:number)=>mod.readMatchChat(test.procedureContext(players[i]!),{matchId});
  const report=(i:number,messageId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.reportChatMessage(ctx,{messageId,reason:"harassment"}));
  const pending=(i:number)=>mod.listPendingChatReports(test.procedureContext(players[i]!),{});
  const resolve=(i:number,reportId:bigint,decision:string)=>test.withReducerTx(players[i]!,ctx=>mod.resolveChatReport(ctx,{reportId,decision}));
  const revoke=(i:number,reportId:bigint)=>test.withReducerTx(players[i]!,ctx=>mod.revokeChatSanction(ctx,{reportId}));
  return {test,internal,players,ids,matchId,enable,grant,send,history,report,pending,resolve,revoke};
}
it("bounded Unicode plain text, Arabic and emoji, controls and nonce rejection",()=>{
  expect(normalizeChatBody("  أهلاً يا أسطول ⚓  ")).toBe("أهلاً يا أسطول ⚓");
  for(const s of [""," ","a\n","a\u202e","\ud800","a".repeat(rules.maxTextUnits+1)])expect(normalizeChatBody(s)).toBeNull();
  expect(validChatNonce("a_123")).toBe(true);expect(validChatNonce("x:y")).toBe(false);
});
it("default disabled; member-only send/read, server sender, retry no duplicate",()=>{
  const {test,ids,enable,send,history}=setup();
  expect(()=>send(0)).toThrow("Chat unavailable");expect(history(0)).toEqual([]);
  enable();
  expect(()=>send(2)).toThrow("Chat unavailable");
  expect(()=>send(4)).toThrow("Registered profile required");
  send(0);send(0);
  expect(()=>send(0,"a","different")).toThrow("nonce");
  expect(history(0)).toEqual(history(1));expect(history(1)[0]).toMatchObject({accountId:ids[0],handle:"chat_p0",body:"Hello fleet"});
  expect(history(2)).toEqual([]);expect(history(4)).toEqual([]);
  expect(test.db.chatMessage.count()).toBe(1n);expect(test.db.chatExpiry.count()).toBe(1n);
  expect(test.db.admissionWindow.key.find("global:chat_send")?.accepted).toBe(1);
});
it("server-side directional mute and bilateral block filter retained history",()=>{
  const {test,players,ids,enable,send,history}=setup();enable();send(0);send(1);
  test.withReducerTx(players[0]!,ctx=>mod.muteChatPlayer(ctx,{targetId:ids[1]!}));
  const m=mod.myChatMutes(test.viewContext(players[0]!))[0]!;
  expect(history(0).map(r=>r.accountId)).toEqual([ids[0]]);expect(history(1)).toHaveLength(2);
  expect(mod.myChatMutes(test.viewContext(players[1]!))).toEqual([]);
  test.withReducerTx(players[1]!,ctx=>mod.unmuteChatPlayer(ctx,{muteId:m.muteId}));expect(history(0)).toHaveLength(1);
  test.withReducerTx(players[0]!,ctx=>mod.unmuteChatPlayer(ctx,{muteId:m.muteId}));expect(history(0)).toHaveLength(2);
  test.withReducerTx(players[1]!,ctx=>mod.blockPlayer(ctx,{targetId:ids[0]!}));
  expect(history(0).map(r=>r.accountId)).toEqual([ids[0]]);expect(history(1).map(r=>r.accountId)).toEqual([ids[1]]);
});
it("report evidence is authoritative, duplicate safe, review roles and exact sanction revoke",()=>{
  const {test,ids,enable,grant,send,history,report,pending,resolve,revoke,matchId}=setup();enable();send(0);
  const msg=history(1)[0]!;
  expect(()=>report(0,msg.messageId)).toThrow("Report unavailable");expect(()=>report(2,msg.messageId)).toThrow("Report unavailable");
  report(1,msg.messageId);report(1,msg.messageId);
  expect(test.db.chatReport.count()).toBe(1n);expect(test.db.chatSanction.count()).toBe(0n);
  expect(()=>pending(0)).toThrow("Moderation access denied");
  grant(2,"reviewer");grant(3,"enforcer");
  const item=pending(2)[0]!;
  expect(item).toMatchObject({targetId:ids[0],matchId,body:msg.body});
  expect(()=>resolve(2,item.reportId,"mute")).toThrow("Moderation access denied");
  resolve(3,item.reportId,"mute");resolve(3,item.reportId,"mute");
  expect(pending(3)).toEqual([]);
  expect(()=>send(0,"b")).toThrow("restricted");
  expect(test.db.match.id.find(matchId)?.phase).toBe("lobby");
  expect(()=>revoke(2,item.reportId)).toThrow("Moderation access denied");
  revoke(3,item.reportId);revoke(3,item.reportId);send(0,"b");
  expect(test.db.chatReport.id.find(item.reportId)?.revokedBy).not.toBe("");
});
it("sanction expires without timer and stale revoke cannot lift replacement",()=>{
  const {test,enable,grant,send,history,report,pending,resolve,revoke}=setup();enable();grant(3,"enforcer");
  send(0);report(1,history(1)[0]!.messageId);const first=pending(3)[0]!.reportId;
  resolve(3,first,"mute");
  test.clock.advance(TimeDuration.fromMillis(Number(rules.muteUs/1000n)));
  send(0,"b");report(1,history(1).at(-1)!.messageId);const second=pending(3)[0]!.reportId;
  resolve(3,second,"chat-ban");revoke(3,first);
  expect(()=>send(0,"c")).toThrow("restricted");revoke(3,second);send(0,"c");
});
it("bounded message quota, pruning, expiry and durable report evidence",()=>{
  const {test,internal,players,ids,enable,send,history,report,matchId}=setup();enable();
  for(let i=0;i<rules.sendsPerMinute;i++)send(0,"n"+i);
  expect(()=>send(0,"overflow")).toThrow("rate limit");
  expect(test.db.chatMessage.count()).toBe(BigInt(rules.sendsPerMinute));
  const first=history(1)[0]!;report(1,first.messageId);
  const timer=test.db.chatExpiry.messageId.find(first.messageId)!;
  expect(()=>test.withReducerTx(players[0]!,ctx=>mod.expireMatchChat(ctx,{arg:timer}))).toThrow("internal-only");
  expect(()=>test.withReducerTx(internal,ctx=>mod.expireMatchChat(ctx,{arg:timer}))).toThrow("not due");
  test.clock.advance(TimeDuration.fromMillis(Number(rules.messageTtlUs/1000n)));
  test.withReducerTx(internal,ctx=>mod.expireMatchChat(ctx,{arg:timer}));
  expect(history(1)).toEqual([]);expect(test.db.chatReport.count()).toBe(1n);
  expect([...test.db.chatReport.iter()][0]!.body).toBe(first.body);
  // New send sweeps expired retained rows, removes stale timer rows.
  send(0,"new");
  expect(test.db.chatMessage.count()).toBe(1n);expect(test.db.chatExpiry.count()).toBe(1n);
  test.withReducerTx(internal,ctx=>mod.expireMatchChat(ctx,{arg:timer}));
  expect(test.db.chatMessage.count()).toBe(1n);
  // Fill one bounded history directly, then test atomic prune on send.
  test.withReducerTx(internal,ctx=>{
    const now=ctx.timestamp.microsSinceUnixEpoch;
    for(let i=1;i<rules.maxHistory;i++)ctx.db.chatMessage.insert({id:0n,matchId,accountId:ids[0]!,nonceKey:"fixture:"+i,handle:"chat_p0",body:"fixture",createdAtUs:now,expiresAtUs:now+rules.messageTtlUs});
  });
  send(0,"prune");expect(test.db.chatMessage.count()).toBe(BigInt(rules.maxHistory));
  expect(history(1).at(-1)?.body).toBe("Hello fleet");
});
it("global and account report quotas rollback; reports and safety actions remain available in pause",()=>{
  const {test,internal,players,ids,enable,send,history,report}=setup();enable();send(0);send(0,"b");
  const msgs=history(1);
  test.withReducerTx(internal,ctx=>{
    ctx.db.chatControl.id.update({id:0,enabled:false});
    ctx.db.admissionControl.insert({id:0,paused:true});
  });
  report(1,msgs[0]!.messageId);
  test.withReducerTx(internal,ctx=>ctx.db.admissionWindow.key.update({key:"account:chat_report:"+ids[1],accepted:rules.reportsPerHour,windowStartUs:utcWindowStart(ctx.timestamp.microsSinceUnixEpoch,3_600_000_000n)}));
  expect(()=>report(1,msgs[1]!.messageId)).toThrow("rate limit");
  expect(test.db.chatReport.count()).toBe(1n);
  expect(test.db.admissionWindow.key.find("global:chat_report")?.accepted).toBe(1);
  test.withReducerTx(players[1]!,ctx=>mod.muteChatPlayer(ctx,{targetId:ids[0]!}));
  expect(mod.myChatMutes(test.viewContext(players[1]!))).toHaveLength(1);
  expect(()=>send(0,"c")).toThrow("Chat unavailable");
});

it("explicit moderator removal preserves case evidence, cancels expiry and never applies a send restriction",()=>{
  const {test,enable,grant,send,history,report,pending,resolve}=setup();enable();grant(2,"reviewer");grant(3,"enforcer");
  send(0);send(1);const message=history(1)[0]!;
  report(1,message.messageId);const id=pending(2)[0]!.reportId;
  expect(history(1)).toHaveLength(2);
  expect(()=>resolve(2,id,"remove")).toThrow("Moderation access denied");
  resolve(3,id,"remove");resolve(3,id,"remove");
  expect(history(0)).toHaveLength(1);expect(history(1)).toHaveLength(1);
  expect(test.db.chatExpiry.messageId.find(message.messageId)).toBeNull();
  expect(test.db.chatReport.id.find(id)?.body).toBe(message.body);
  expect(test.db.chatSanction.count()).toBe(0n);
  send(0,"next");
  expect(history(1)).toHaveLength(2);
});
it("dismissal retains content; revoked operator role immediately denies review and action",()=>{
  const {test,internal,players,enable,grant,send,history,report,pending,resolve}=setup();enable();grant(3,"enforcer");
  send(0);report(1,history(1)[0]!.messageId);
  const id=pending(3)[0]!.reportId;
  resolve(3,id,"dismiss");
  expect(history(1)).toHaveLength(1);
  expect(test.db.chatSanction.count()).toBe(0n);
  test.withReducerTx(internal,ctx=>ctx.db.moderationOperator.identity.delete(test.viewContext(players[3]!).sender));
  expect(()=>pending(3)).toThrow("Moderation access denied");
  expect(()=>resolve(3,id,"dismiss")).toThrow("Moderation access denied");
});
it("terminal match denies new sends but keeps member-only retained history",()=>{
  const {test,players,matchId,enable,send,history,report}=setup();enable();send(0);
  const msg=history(1)[0]!;
  test.withReducerTx(players[0]!,ctx=>mod.cancelLobby(ctx,{matchId}));
  expect(test.db.match.id.find(matchId)?.phase).toBe("cancelled");
  expect(()=>send(0,"after")).toThrow("Chat unavailable");
  expect(history(1)).toHaveLength(1);expect(history(2)).toEqual([]);
  report(1,msg.messageId);
  expect(test.db.chatReport.count()).toBe(1n);
});
it("corrupted evidence cannot remove content or commit a sanction",()=>{
  const {test,internal,enable,grant,send,history,report,pending,resolve}=setup();enable();grant(3,"enforcer");
  send(0);const msg=history(1)[0]!;
  report(1,msg.messageId);const id=pending(3)[0]!.reportId;
  test.withReducerTx(internal,ctx=>{
    const row=ctx.db.chatReport.id.find(id)!;
    ctx.db.chatReport.id.update({...row,body:"mismatched fixture evidence"});
  });
  expect(()=>resolve(3,id,"chat-ban")).toThrow("Moderation evidence mismatch");
  expect(test.db.chatSanction.count()).toBe(0n);
  expect(test.db.chatReport.id.find(id)?.state).toBe("pending");
  expect(history(1)[0]?.body).toBe(msg.body);
  expect(test.db.chatExpiry.count()).toBe(1n);
});
