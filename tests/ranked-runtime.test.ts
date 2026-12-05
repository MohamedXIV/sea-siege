import {expect,it} from "vitest";
import {DbConnection} from "../src/module_bindings";
import {publishIsolatedVariant,rankedProbeDatabase,canarySql} from "./isolated-runtime-module";

const host="http://127.0.0.1:33017";
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function until(predicate:()=>boolean,label:string,ms=25000){
  const start=performance.now();
  while(!predicate()){
    if(performance.now()-start>ms)throw Error("Timeout: "+label);
    await sleep(120);
  }
}
it.skipIf(!process.env.SEA_SIEGE_RUNTIME_REPORT_DIR)("real ranked assignment, rollback, watchdog settlement and compaction",async()=>{
  await publishIsolatedVariant("ranked-probe");
  const conns:DbConnection[]=[];
  let closing=false;
  const errors:string[]=[];
  async function connect(token?:string){
    let identity="",authToken="",applied=false;
    const conn=DbConnection.builder().withUri(host).withDatabaseName(rankedProbeDatabase).withToken(token)
      .onConnect((_,id,t)=>{identity=id.toHexString();authToken=t;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push(String(err));}).build();
    conns.push(conn);
    await until(()=>!!identity||errors.length>0,"connect");
    expect(errors).toEqual([]);
    conn.subscriptionBuilder().onApplied(()=>{applied=true;}).onError(()=>errors.push("subscription failed"))
      .subscribe(["SELECT * FROM my_matches","SELECT * FROM my_memberships","SELECT * FROM my_player_account","SELECT * FROM public_lobbies"]);
    await until(()=>applied||errors.length>0,"subscriptions");
    expect(errors).toEqual([]);
    return {conn,identity,token:authToken};
  }
  const sql=(q:string)=>canarySql(q,rankedProbeDatabase)[0]! as unknown[][];
  const rows=(c:DbConnection,name:string):any[]=>Array.from((c.db as any)[name].iter());
  const enqueue=(c:DbConnection)=>c.reducers.enqueueMatchmakingTicket({mode:"ranked",minSlots:2,maxSlots:2});
  try{
    const a=await connect(),b=await connect(),outsider=await connect();
    await a.conn.reducers.registerPlayerProfile({handle:"ranked_probe_a"});
    await b.conn.reducers.registerPlayerProfile({handle:"ranked_probe_b"});
    await until(()=>rows(a.conn,"myPlayerAccount").length===1&&rows(b.conn,"myPlayerAccount").length===1,"profiles");
    await expect(enqueue(outsider.conn)).rejects.toThrow();
    // Lone ticket expires without another client request; singleton drains.
    await enqueue(a.conn);
    await until(()=>sql("SELECT id FROM ranked_queue_ticket").length===1,"queued");
    await until(()=>sql("SELECT id FROM ranked_queue_ticket").length===0&&sql("SELECT scheduled_id FROM ranked_queue_wake").length===0,"idle expiry",15000);
    expect(sql("SELECT match_id FROM ranked_assignment")).toEqual([]);
    await enqueue(a.conn);await enqueue(a.conn);await enqueue(b.conn);
    await until(()=>rows(a.conn,"myMatches").length===1&&rows(b.conn,"myMatches").length===1,"real ranked allocation");
    const matchId=rows(a.conn,"myMatches")[0].id as bigint;
    expect(rows(b.conn,"myMatches")[0].id).toBe(matchId);
    expect(sql("SELECT source FROM match_origin WHERE match_id = "+matchId)).toEqual([["ranked_matchmaking"]]);
    expect(sql("SELECT account_id FROM ranked_account_lock").length).toBe(2);
    expect(sql("SELECT scheduled_id FROM ranked_queue_wake")).toEqual([]);
    expect(rows(outsider.conn,"myMatches")).toEqual([]);
    expect(rows(outsider.conn,"publicLobbies")).toEqual([]);
    await expect(outsider.conn.reducers.joinMatch({matchId})).rejects.toThrow();
    await expect(a.conn.reducers.addBot({matchId,difficulty:"hard"})).rejects.toThrow();
    const reload=await connect(a.token);
    expect(reload.identity).toBe(a.identity);
    expect(rows(reload.conn,"myMatches")[0].id).toBe(matchId);
    await reload.conn.reducers.startMatch({matchId});
    await until(()=>rows(a.conn,"myMatches").some(m=>m.id===matchId&&m.phase==="finished"),"actual deadline finish",20000);
    // First application throws after writes, leaving all locks and no ledger.
    await until(()=>sql("SELECT state, generation FROM ranked_rating_outbox WHERE match_id = "+matchId).some(r=>Array.isArray(r)&&r[0]==="processing"&&Number(r[1])===1),"first claim");
    expect(sql("SELECT match_id FROM rating_event")).toEqual([]);
    expect(sql("SELECT account_id FROM player_rating")).toEqual([]);
    expect(sql("SELECT account_id FROM ranked_account_lock").length).toBe(2);
    await until(()=>sql("SELECT state FROM ranked_rating_outbox WHERE match_id = "+matchId)[0]?.[0]==="settled","watchdog retries and settles",25000);
    const event=sql("SELECT match_id FROM rating_event");
    expect(event).toHaveLength(1);
    expect(sql("SELECT account_id FROM player_rating")).toHaveLength(2);
    expect(sql("SELECT state, attempts, generation FROM ranked_rating_outbox").map(r=>(r as unknown[]).map(String))).toEqual([["settled","2","2"]]);
    expect(sql("SELECT account_id FROM ranked_account_lock")).toEqual([]);
    expect(sql("SELECT scheduled_id FROM ranked_settlement_wake")).toEqual([]);
    expect(sql("SELECT scheduled_id FROM ranked_apply_wake")).toEqual([]);
    expect(sql("SELECT eligible FROM competitive_assessment WHERE match_id = "+matchId)).toEqual([[false]]);
    await until(()=>sql("SELECT status FROM retention_progress WHERE match_id = "+matchId)[0]?.[0]==="complete","compaction",30000);
    expect(sql("SELECT id FROM ship WHERE match_id = "+matchId)).toEqual([]);
    expect(sql("SELECT match_id FROM ranked_start_candidate")).toHaveLength(1);
    expect(sql("SELECT match_id FROM ranked_assignment")).toHaveLength(1);
    expect(sql("SELECT match_id FROM rating_event")).toEqual(event);
    for(const token of [a.token,outsider.token])for(const table of ["ranked_pilot_policy","ranked_verification","ranked_queue_ticket","ranked_assignment","ranked_account_lock","ranked_start_candidate","ranked_rating_outbox","ranked_queue_wake","ranked_settlement_wake","ranked_apply_wake","rating_event","player_rating"]){
      const response=await fetch(host+"/v1/database/"+rankedProbeDatabase+"/sql",{method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"text/plain"},body:"SELECT * FROM "+table,signal:AbortSignal.timeout(5000)});
      expect(response.ok,table).toBe(false);
    }
    expect(errors).toEqual([]);
    console.log("REAL_RANKED_LIFECYCLE: idle expiry, two-player assignment, reconnect, deadline, forced transactional rollback, watchdog retry, exactly-once rating, lock release, compaction, private SQL denied");
  }finally{closing=true;for(const c of conns)c.disconnect();}
},120000);
