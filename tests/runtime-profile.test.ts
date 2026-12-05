import { expect,it } from "vitest";
import { readFileSync,writeFileSync } from "node:fs";
import { DbConnection } from "../src/module_bindings";
import { summarizeRuntimeHistograms } from "../scripts/runtime-histograms.mjs";
import { assessBusyLoad } from "../scripts/runtime-load-quality.mjs";
import { MATCH_RULES } from "../spacetimedb/src/sim/match-outcome.ts";
import { MATCHMAKING_RULES } from "../spacetimedb/src/sim/matchmaking-policy.ts";
import { LOBBY_RULES } from "../spacetimedb/src/sim/lobby-policy.ts";
import { ADMISSION_RULES } from "../spacetimedb/src/sim/admission-policy.ts";
import { MATCH_CAPACITY } from "../spacetimedb/src/sim/capacity-policy.ts";
import { PROFILE_ABUSE_LIMITS } from "../spacetimedb/src/sim/profile-policy.ts";
import { eightSeatDatabase, retentionCanaryDatabase, leaderboardProbeDatabase, publishIsolatedVariant, canarySql } from "./isolated-runtime-module";

// Deliberately cannot connect to dev/prod/Maincloud or a user-selected URL.
const host="http://127.0.0.1:33017";
const reportDir=process.env.SEA_SIEGE_RUNTIME_REPORT_DIR;
const profile=process.env.SEA_SIEGE_RUNTIME_PROFILE??"smoke";
// Profile 5 now measures the actual launch configuration. Other profiles
// retain eight-seat engine/stress coverage, including five full matches and
// both five-match crossovers. Do not compare different roster sizes as A/B.
const releaseLoad=profile==="5";
const database=releaseLoad?"sea-siege-runtime-ci":eightSeatDatabase;
const mixed=["hard","normal","easy","hard","normal","easy","hard"];
const full=profile==="5-full";
const rosters=profile==="smoke"?[["easy"],["normal"],mixed]:
  releaseLoad?Array.from({length:ADMISSION_RULES.maxActiveMatches},()=>["hard","normal","easy"]):
  full?Array.from({length:5},()=>mixed):
  ["1","5","10","20"].includes(profile)?Array.from({length:Number(profile)},()=>mixed):
  (()=>{throw Error("Unsupported runtime profile "+profile)})();
const clientCount=rosters.length+1;
const warmupMs=profile==="smoke"||full?0:30000;
const measureMs=60000;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(predicate:()=>boolean,label:string,ms=15000){
  const start=performance.now();
  while(!predicate()){
    if(performance.now()-start>ms)throw Error("Timeout: "+label);
    await sleep(50);
  }
}
const queries=[
  "public_lobbies","my_matches","my_lobby_roster","my_memberships","my_ships","my_structures","my_faction_states",
  "my_visible_enemies","my_gemini_world_chunks","my_gemini_salvage",
  "my_gemini_ships","my_gemini_structures","my_material_deposits",
  "my_material_balances","my_ship_refits","my_production_jobs",
  "my_attack_orders","my_battle_projectiles","my_battle_impacts","my_completed_standings",
].map(name=>"SELECT * FROM "+name);
const scoped=queries.slice(1).map(q=>q.slice("SELECT * FROM ".length)
  .replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase()));
type Counts={insert:number;update:number;delete:number};
type Wire={messages:number;payloadBytes:number};
type Client={conn:DbConnection;identity:string;token:string;counts:Record<string,Counts>;
  wire:Wire;errors:string[];connectMs:number;subscriptionMs:number};

it.skipIf(!reportDir)("standalone scheduler + "+rosters.length+" real concurrent matches",async()=>{
  if(!releaseLoad)await publishIsolatedVariant("eight-seat");
  // Verify subscription coverage remains exactly the production client's.
  const source=readFileSync("src/network/spacetime-client.ts","utf8");
  expect(queries).toEqual([...source.matchAll(/"(SELECT \* FROM [a-z_]+)"/g)].map(m=>m[1]));
  const NativeWS=globalThis.WebSocket;
  expect(typeof NativeWS).toBe("function");
  // Connect sequentially so each created socket is attributed unambiguously.
  // Count application payload bytes BEFORE SDK decompression, not TCP/TLS.
  let activeWire:Wire|undefined;
  class CountingWS extends NativeWS {
    constructor(url:string|URL,protocols?:string|string[]){
      super(url,protocols);
      const target=activeWire;
      this.addEventListener("message",event=>{
        if(!target)return;
        const data=event.data;
        target.messages++;
        target.payloadBytes+=typeof data==="string"?Buffer.byteLength(data):
          data instanceof ArrayBuffer?data.byteLength:data instanceof Blob?data.size:0;
      });
    }
  }
  globalThis.WebSocket=CountingWS;
  const clients:Client[]=[];
  const conns:DbConnection[]=[];
  let closing=false;
  const intentionalDisconnects=new Set<DbConnection>();
  const metrics=async(name:string)=>{
    const response=await fetch(host+"/v1/metrics",{signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error("Metrics HTTP "+response.status);
    const body=await response.text();
    if(!body.includes("# HELP")&&!body.includes("# TYPE"))throw Error("Expected Prometheus metrics");
    writeFileSync(reportDir+"/"+name+".prom",body);
    return body;
  };
  async function connect(reconnectToken?:string,includeInReport=true){
    const wire={messages:0,payloadBytes:0},counts:Record<string,Counts>={},errors:string[]=[];
    activeWire=wire;
    let identity="",token="",connected=false,applied=false;
    const start=performance.now();
    const conn=DbConnection.builder().withUri(host).withDatabaseName(database)
      .withToken(reconnectToken).withCompression("gzip")
      .onConnect((_,id,authToken)=>{identity=id.toHexString();token=authToken;connected=true;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing&&!intentionalDisconnects.has(conn))errors.push("unexpected disconnect "+String(err));})
      .build();
    conns.push(conn);
    await until(()=>connected||errors.length>0,"connect");
    expect(errors).toEqual([]);
    const connectMs=performance.now()-start;
    for(const name of ["publicLobbies",...scoped]){
      const table=(conn.db as any)[name];
      if(!table)throw Error("Generated binding missing: "+name);
      const count=counts[name]={insert:0,update:0,delete:0};
      table.onInsert(()=>count.insert++);
      table.onUpdate?.(()=>count.update++);
      table.onDelete(()=>count.delete++);
    }
    const subStart=performance.now();
    conn.subscriptionBuilder().onApplied(()=>{applied=true;})
      .onError(()=>errors.push("subscription failed")).subscribe(queries);
    await until(()=>applied||errors.length>0,"subscriptions");
    expect(errors).toEqual([]);
    const client={conn,identity,token,counts,wire,errors,connectMs,subscriptionMs:performance.now()-subStart};
    if(includeInReport)clients.push(client);activeWire=undefined;return client;
  }
  const rows=(client:Client,name:string):any[]=>Array.from((client.conn.db as any)[name].iter());
  const scopedIsolation=(client:Client,id?:bigint)=>{
    for(const name of scoped){
      const data=rows(client,name);
      if(id===undefined)expect(data,name).toHaveLength(0);
      else expect(data.every(row=>(name==="myMatches"?row.id:row.matchId)===id),name).toBe(true);
    }
  };
  const sample=(client:Client,id:bigint)=>{
    const ships=rows(client,"myGeminiShips"),structures=rows(client,"myGeminiStructures");
    return {phase:rows(client,"myMatches").find(row=>row.id===id)?.phase,
      ships:ships.length,structures:structures.length,
      botStructures:structures.filter(row=>row.ownerSlot!==0).length,
      completeBotStructures:structures.filter(row=>row.ownerSlot!==0&&row.complete).length,
      botPositions:ships.filter(row=>row.ownerSlot!==0).map(row=>[row.id.toString(),row.x,row.y]),
      hostEliminated:rows(client,"myFactionStates")[0]?.eliminated??null,
      hostCoreHp:structures.find(row=>row.ownerSlot===0&&row.kind==="command_core")?.hp??null,
      gathered:rows(client,"myFactionStates").map(row=>String(row.totalSalvageGathered))};
  };
  const snapshotCounters=(client:Client)=>JSON.parse(JSON.stringify({wire:client.wire,counts:client.counts}));
  const delta=(client:Client,initial:ReturnType<typeof snapshotCounters>)=>({
    wire:{messages:client.wire.messages-initial.wire.messages,payloadBytes:client.wire.payloadBytes-initial.wire.payloadBytes},
    counts:Object.fromEntries(Object.entries(client.counts).map(([name,c])=>[name,{
      insert:c.insert-initial.counts[name].insert,update:c.update-initial.counts[name].update,
      delete:c.delete-initial.counts[name].delete}])),
  });
  const matches:{client:Client;id:bigint;difficulty:string;slots:number}[]=[];
  const observations:unknown[]=[];
  try{
    for(let n=0;n<clientCount;n++)await connect();
    expect(new Set(clients.map(c=>c.identity)).size).toBe(clientCount);
    const outsider=clients.at(-1)!;
    expect(rows(outsider,"myMatches")).toEqual([]);
    for(const [index,roster] of rosters.entries()){
      const client=clients[index]!,slots=roster.length+1;
      await client.conn.reducers.createMatch({maxSlots:slots});
      await until(()=>rows(client,"myMemberships").length===1,"membership");
      const id=rows(client,"myMemberships")[0].matchId as bigint;
      await until(()=>rows(outsider,"publicLobbies").some(row=>row.id===id),"public open lobby");
      expect(rows(outsider,"myMatches")).toEqual([]);
      for(const difficulty of roster)await client.conn.reducers.addBot({matchId:id,difficulty});
      matches.push({client,id,difficulty:roster.length===1?roster[0]!:(releaseLoad?"mixed-four":"mixed-eight"),slots});
    }
    expect(new Set(matches.map(m=>m.id)).size).toBe(rosters.length);
    if(profile==="smoke"){
      const sql=(query:string)=>fetch(host+"/v1/database/"+database+"/sql",{method:"POST",headers:{Authorization:"Bearer "+outsider.token,"Content-Type":"text/plain"},body:query,signal:AbortSignal.timeout(5000)});
      const allowed=await sql("SELECT * FROM public_lobbies");
      expect(allowed.ok,"outsider SQL access to public view").toBe(true);
      const forbidden=await sql("SELECT * FROM match");
      expect(forbidden.ok,"outsider must not read canonical match table").toBe(false);
    }
    // No fake bot identities, no admin mutation, no direct scheduler call.
    await metrics("pre-start");
    const startRequested=performance.now();
    await Promise.all(matches.map(m=>m.client.conn.reducers.startMatch({matchId:m.id})));
    for(const m of matches){
      await until(()=>rows(m.client,"myGeminiShips").length>=m.slots,"initial battlefield "+m.difficulty,30000);
      expect(rows(m.client,"myMemberships")).toHaveLength(1);
      expect(rows(m.client,"myFactionStates")).toHaveLength(1);
      scopedIsolation(m.client,m.id);
    }
    scopedIsolation(outsider);
    await until(()=>rows(outsider,"publicLobbies").length===0,"lobby removal");
    if(releaseLoad){
      expect(matches).toHaveLength(ADMISSION_RULES.maxActiveMatches);
      expect(matches.every(m=>m.slots===MATCH_CAPACITY.publicMaxSlots)).toBe(true);
      const overflow=await connect(undefined,false);
      await overflow.conn.reducers.createMatch({maxSlots:MATCH_CAPACITY.publicMaxSlots});
      await until(()=>rows(overflow,"myMatches").length===1,"overflow lobby created");
      const overflowId=rows(overflow,"myMatches")[0].id as bigint;
      await overflow.conn.reducers.addBot({matchId:overflowId,difficulty:"normal"});
      await expect(overflow.conn.reducers.startMatch({matchId:overflowId})).rejects.toThrow("Active match capacity");
      expect(rows(overflow,"myMatches")[0].phase).toBe("lobby");
      await overflow.conn.reducers.cancelLobby({matchId:overflowId});
      await until(()=>rows(overflow,"myMatches")[0].phase==="cancelled"&&rows(outsider,"publicLobbies").length===0,"overflow cancelled");
      expect(overflow.errors).toEqual([]);
      intentionalDisconnects.add(overflow.conn);
      overflow.conn.disconnect();
      console.log("REAL_ADMISSION_CAP: sixth start rejected; five matches unaffected");
    }
    if(full){
      // A separate idle lobby has no gameplay schedules. Create it before the
      // measured full-match window; do not renew it. Its actual 15-minute
      // timer is later than the normal 12-minute match deadline.
      const idleOwner=await connect(undefined,false);
      const idleRequestedAt=performance.now();
      await idleOwner.conn.reducers.createMatch({maxSlots:2});
      await until(()=>rows(idleOwner,"myMatches").length===1,"idle lobby creation");
      const idleId=rows(idleOwner,"myMatches")[0].id as bigint;
      const idleListed=()=>rows(outsider,"publicLobbies").some(row=>row.id===idleId);
      await until(idleListed,"idle lobby advertised");
      intentionalDisconnects.add(idleOwner.conn);
      idleOwner.conn.disconnect();
      await sleep(1000);
      expect(idleListed(),"disconnect alone does not abandon a lobby").toBe(true);
      const idleReload=await connect(idleOwner.token,false);
      expect(idleReload.identity).toBe(idleOwner.identity);
      expect(rows(idleReload,"myMatches").find(row=>row.id===idleId)?.phase).toBe("lobby");
      const begun=performance.now();
      let previous=await metrics("full-start");
      let previousAt=performance.now();
      const windows:unknown[]=[];
      const isFinished=()=>matches.every(m=>rows(m.client,"myMatches").find(row=>row.id===m.id)?.phase==="finished"
        &&rows(m.client,"myCompletedStandings").length===m.slots);
      // Real deadlines, not shortened match settings or a fake clock.
      const deadline=begun+MATCH_RULES.durationMs+60000;
      while(!isFinished()&&performance.now()<deadline){
        await sleep(10000);
        for(const m of matches)scopedIsolation(m.client,m.id);
        scopedIsolation(outsider);
        for(const client of clients)expect(client.errors).toEqual([]);
        if(performance.now()-previousAt>=30000||isFinished()){
          const next=await metrics("full-window-"+windows.length);
          const now=performance.now();
          const window={elapsedMs:Math.round(now-begun),durationMs:Math.round(now-previousAt),
            active:matches.filter(m=>sample(m.client,m.id).phase==="active").length,
            histograms:summarizeRuntimeHistograms(previous,next),
            matches:matches.map(m=>({id:String(m.id),...sample(m.client,m.id)}))};
          windows.push(window);
          writeFileSync(reportDir+"/full-progress.json",JSON.stringify(windows,null,2)+"\n");
          console.log("RUNTIME_FULL_WINDOW "+JSON.stringify({elapsedMs:window.elapsedMs,active:window.active,
            histograms:window.histograms}));
          previous=next;previousAt=now;
        }
      }
      expect(isFinished(),"all five real matches must finish and publish standings").toBe(true);
      scopedIsolation(outsider);
      expect(rows(outsider,"publicLobbies").map(row=>row.id)).toEqual([idleId]);
      const finished=matches.map(m=>{
        const row=rows(m.client,"myMatches").find(row=>row.id===m.id)!;
        const standings=rows(m.client,"myCompletedStandings");
        expect(standings.map(s=>s.slot).sort((a,b)=>a-b)).toEqual(Array.from({length:m.slots},(_,i)=>i));
        expect(standings.filter(s=>s.controller==="human")).toHaveLength(1);
        expect(["domination","mutual_destruction","time_limit"]).toContain(row.victoryReason);
        const durationMs=Number(row.endedAtUs-row.startedAtUs)/1000;
        expect(durationMs).toBeGreaterThan(0);
        expect(durationMs).toBeLessThanOrEqual(MATCH_RULES.durationMs+60000);
        if(row.victoryReason==="time_limit")expect(durationMs).toBeGreaterThanOrEqual(MATCH_RULES.durationMs);
        for(const name of ["myGeminiShips","myGeminiStructures","myGeminiWorldChunks","myBattleProjectiles",
          "myShips","myStructures","myMaterialBalances","myAttackOrders"])
          expect(rows(m.client,name),name).toHaveLength(0);
        expect(rows(m.client,"myMemberships")).toHaveLength(1);
        expect(rows(m.client,"myFactionStates")).toHaveLength(1);
        return {id:String(m.id),durationMs,winnerSlot:row.winnerSlot,reason:row.victoryReason,
          standings:standings.map(s=>({slot:s.slot,eliminated:s.eliminated,score5:String(s.score5)}))};
      });
      // All matches finished in a fresh database. A short grace window lets
      // already dispatched work drain; no periodic invocation may remain.
      await sleep(2000);
      const quietBefore=await metrics("quiet-before");
      await sleep(5000);
      const quietAfter=await metrics("quiet-after");
      const quiet=summarizeRuntimeHistograms(quietBefore,quietAfter)
        .filter(h=>h.family==="spacetime_scheduled_function_delay_seconds");
      const result={profile,finished,quiet,windows,connections:clients.map(c=>({wire:c.wire,counts:c.counts}))};
      writeFileSync(reportDir+"/full-report.json",JSON.stringify(result,null,2)+"\n");
      console.log("RUNTIME_FULL "+JSON.stringify({profile,finished,quiet}));
      expect(quiet,"no scheduled work after all matches finish").toEqual([]);
      // Same identity on a new socket must recover private historical metadata and standings.
      const original=matches[0]!;
      const reloaded=await connect(original.client.token,false);
      expect(reloaded.identity).toBe(original.client.identity);
      expect(rows(reloaded,"myMatches").map(row=>[row.id,row.phase])).toEqual([[original.id,"finished"]]);
      expect(rows(reloaded,"myCompletedStandings")).toHaveLength(original.slots);
      await reloaded.conn.reducers.createMatch({maxSlots:2});
      await until(()=>rows(reloaded,"myMatches").length===2,"fresh rematch and durable old results");
      expect(rows(reloaded,"myCompletedStandings")).toHaveLength(original.slots);
      expect(rows(outsider,"myMatches")).toEqual([]);
      // Finish the separate expiry probe after the gameplay quiet measurement.
      // Real wall clock only; no fake time or manual expiry call.
      const boundary=idleRequestedAt+LOBBY_RULES.idleTimeoutMs;
      await sleep(Math.max(0,boundary-performance.now()-2000));
      expect(idleListed(),"not expired before idle deadline").toBe(true);
      await until(()=>!idleListed()&&rows(idleReload,"myMatches").some(row=>row.id===idleId&&row.phase==="expired"),
        "scheduled idle expiry",30000);
      const terminal=rows(idleReload,"myMatches").find(row=>row.id===idleId)!;
      const elapsedMs=Number(terminal.endedAtUs-terminal.createdAt.microsSinceUnixEpoch)/1000;
      expect(elapsedMs).toBeGreaterThanOrEqual(LOBBY_RULES.idleTimeoutMs);
      expect(elapsedMs).toBeLessThan(LOBBY_RULES.idleTimeoutMs+30000);
      for(const name of ["myShips","myStructures","myMaterialBalances","myCompletedStandings"])
        expect(rows(idleReload,name),name).toEqual([]);
      expect(rows(outsider,"myMatches")).toEqual([]);
      await expect(outsider.conn.reducers.joinMatch({matchId:idleId})).rejects.toThrow();
      expect(idleOwner.errors).toEqual([]);expect(idleReload.errors).toEqual([]);
      const expiryReport={ttlMs:LOBBY_RULES.idleTimeoutMs,elapsedMs,phase:terminal.phase,reconnected:true,outsiderDenied:true};
      writeFileSync(reportDir+"/lobby-expiry.json",JSON.stringify(expiryReport,null,2)+"\n");
      console.log("REAL_LOBBY_EXPIRY "+JSON.stringify(expiryReport));
      return;
    }
    // All matches have started. Separate lobby/start burst from the measured window.
    if(warmupMs)await sleep(warmupMs);
    const before=await metrics("before");
    const starts=clients.map(snapshotCounters);
    const initial=matches.map(m=>sample(m.client,m.id));
    const begin=performance.now();
    const startCompletionMs=Math.round(begin-startRequested-warmupMs);
    // Actual wall clock drives the scheduler. Do NOT fake/advance timestamps.
    for(let n=1;n<=6;n++){
      await sleep(Math.max(0,begin+n*measureMs/6-performance.now()));
      observations.push({elapsedMs:Math.round(performance.now()-begin),matches:matches.map(m=>({
        id:String(m.id),difficulty:m.difficulty,...sample(m.client,m.id)
      }))});
      for(const m of matches)scopedIsolation(m.client,m.id);
      scopedIsolation(outsider);
      for(const client of clients)expect(client.errors).toEqual([]);
    }
    const after=await metrics("after");
    const elapsedMs=Math.round(performance.now()-begin);
    const histograms=summarizeRuntimeHistograms(before,after);
    const progression=matches.map((m,index)=>{
      const last=sample(m.client,m.id);
      const gatheredDelta=Number(BigInt(last.gathered[0]??"0")-BigInt(initial[index]!.gathered[0]??"0"));
      const connection=delta(m.client,starts[index]);
      return {id:String(m.id),phase:last.phase,ships:last.ships,structures:last.structures,
        completeBotStructures:last.completeBotStructures,gatheredDelta,
        initialHostEliminated:initial[index]!.hostEliminated,hostEliminated:last.hostEliminated,hostCoreHp:last.hostCoreHp,
        shipUpdates:connection.counts.myGeminiShips!.update,receivedBytes:connection.wire.payloadBytes};
    });
    const quality=profile==="smoke"?null:assessBusyLoad(histograms,matches.length,elapsedMs);
    const report={profile,releaseLoad,slotsPerMatch:matches.map(m=>m.slots),warmupMs,durationMs:elapsedMs,startCompletionMs,concurrentMatches:matches.length,quality,
      clients:clients.length,botSeats:rosters.reduce((n,r)=>n+r.length,0),
      compression:"gzip",observations,progression,histograms,connections:clients.map((c,index)=>({
        role:index===matches.length?"outsider":matches[index]!.difficulty,
        connectMs:c.connectMs,subscriptionMs:c.subscriptionMs,...delta(c,starts[index])
      }))};
    writeFileSync(reportDir+"/report.json",JSON.stringify(report,null,2)+"\n");
    // Compact evidence in job logs; detailed per-match samples in artifact.
    console.log("RUNTIME_LOAD "+JSON.stringify({profile,releaseLoad,slotsPerMatch:report.slotsPerMatch,warmupMs,durationMs:elapsedMs,startCompletionMs,
      concurrentMatches:report.concurrentMatches,clients:report.clients,botSeats:report.botSeats,
      progression,histograms,quality,connections:report.connections.map(c=>({role:c.role,wire:c.wire,
        connectMs:c.connectMs,subscriptionMs:c.subscriptionMs}))}));
    // Fail visibly after writing report, rather than hiding overloaded results.
    expect(histograms.some(h=>h.family==="spacetime_scheduled_function_delay_seconds"&&h.count>0)).toBe(true);
    for(const row of progression){
      expect(row.phase,row.id).toBe("active");
      expect(row.completeBotStructures,row.id).toBeGreaterThan((rosters[matches.findIndex(m=>String(m.id)===row.id)]!.length)*7);
      // Eliminated idle hosts legitimately stop gathering. A surviving host
      // must still progress; don't use its economy as the sole cadence metric.
      expect(typeof row.hostEliminated,row.id).toBe("boolean");
      if(row.hostEliminated===false)expect(row.gatheredDelta,row.id).toBeGreaterThanOrEqual(180);
      else expect(row.hostCoreHp,row.id).toBeNull();
      expect(row.shipUpdates,row.id).toBeGreaterThan(0);
      expect(row.receivedBytes,row.id).toBeGreaterThan(0);
    }
    // One and five matches are the provisional busy-load acceptance targets.
    // 10/20 are exploratory stress points: retain classification and emit
    // explicit warnings rather than interpreting a completed test as capacity.
    if(quality&&quality.status==="degraded"){
      console.warn("RUNTIME_LOAD_DEGRADED "+JSON.stringify(quality.issues));
      if(profile==="1"||profile==="5")expect(quality.issues).toEqual([]);
    }
    if(profile==="smoke"){
      const lobbyHost=await connect(), guest=await connect();
      await lobbyHost.conn.reducers.createMatch({maxSlots:3});
      await until(()=>rows(lobbyHost,"myMatches").length===1,"new lobby");
      const id=rows(lobbyHost,"myMatches")[0].id as bigint;
      const listed=()=>rows(outsider,"publicLobbies").find(row=>row.id===id);
      await until(()=>listed()?.occupiedSlots===1,"public lobby insertion");
      await guest.conn.reducers.joinMatch({matchId:id});
      await until(()=>listed()?.occupiedSlots===2,"public occupancy update");
      await lobbyHost.conn.reducers.addBot({matchId:id,difficulty:"normal"});
      await until(()=>!listed(),"full lobby disappears");
      await lobbyHost.conn.reducers.removeBot({matchId:id,slot:2});
      await until(()=>listed()?.occupiedSlots===2,"removed bot reopens lobby");
      await expect(guest.conn.reducers.cancelLobby({matchId:id})).rejects.toThrow();
      await lobbyHost.conn.reducers.startMatch({matchId:id});
      await until(()=>!listed()&&rows(guest,"myMatches").some(row=>row.id===id&&row.phase==="active"),"non-full start removes public lobby");
      await expect(lobbyHost.conn.reducers.cancelLobby({matchId:id})).rejects.toThrow();
      await lobbyHost.conn.reducers.createMatch({maxSlots:2});
      await until(()=>rows(lobbyHost,"myMatches").length===2,"second lobby");
      const cancelId=rows(lobbyHost,"myMatches").find(row=>row.id!==id).id as bigint;
      await until(()=>rows(outsider,"publicLobbies").some(row=>row.id===cancelId),"cancellable lobby advertised");
      await lobbyHost.conn.reducers.cancelLobby({matchId:cancelId});
      await until(()=>rows(lobbyHost,"myMatches").some(row=>row.id===cancelId&&row.phase==="cancelled")&&
        !rows(outsider,"publicLobbies").some(row=>row.id===cancelId),"cancellation invalidation");
      await expect(guest.conn.reducers.joinMatch({matchId:cancelId})).rejects.toThrow();
      expect(rows(lobbyHost,"myCompletedStandings").some(row=>row.matchId===cancelId)).toBe(false);
      expect(rows(lobbyHost,"myShips").some(row=>row.matchId===cancelId)).toBe(false);
      expect(rows(outsider,"myMatches")).toEqual([]);
      const reloaded=await connect(lobbyHost.token);
      expect(reloaded.identity).toBe(lobbyHost.identity);
      expect(rows(reloaded,"myMatches").map(row=>row.phase).sort()).toEqual(["active","cancelled"]);
      let denied=false, applied=false;
      outsider.conn.subscriptionBuilder().onError(()=>{denied=true;}).onApplied(()=>{applied=true;}).subscribe("SELECT * FROM match");
      await until(()=>denied||applied,"private table subscription rejection");
      expect(denied).toBe(true);
      expect(applied).toBe(false);
      console.log("LOBBY_LIFECYCLE_SMOKE: occupancy, non-full start, cancellation, same-token reload, outsider denial passed");
    }
  }finally{
    closing=true;for(const conn of conns)conn.disconnect();
    globalThis.WebSocket=NativeWS;
  }
},full?LOBBY_RULES.idleTimeoutMs+90000:240000);


it.skipIf(!reportDir||profile!=="smoke")("release capacity and isolated real retention canary",async()=>{
  const conns:DbConnection[]=[];
  let closing=false;
  const errors:string[]=[];
  async function connect(db:string,token?:string){
    let id="",authToken="",applied=false;
    const conn=DbConnection.builder().withUri(host).withDatabaseName(db).withToken(token)
      .onConnect((_,identity,t)=>{id=identity.toHexString();authToken=t;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push(String(err));}).build();
    conns.push(conn);
    await until(()=>!!id||errors.length>0,"canary connection");
    expect(errors).toEqual([]);
    conn.subscriptionBuilder().onApplied(()=>{applied=true;}).onError(()=>errors.push("canary subscription failed"))
      .subscribe(queries);
    await until(()=>applied||errors.length>0,"canary subscriptions");
    expect(errors).toEqual([]);
    return {conn,id,token:authToken};
  }
  const rows=(c:DbConnection,name:string):any[]=>Array.from((c.db as any)[name].iter());
  const runtimeTables=["attack_order","ship_route","harvest_order","material_harvest_order","ship_refit",
    "production_order","projectile","turret_aim","combat_impact","ship","structure","bot_controller",
    "material_balance","material_node","salvage_node","world_chunk","world_spawn","world_config"];
  const count=(id:bigint)=>runtimeTables.reduce((n,t)=>n+canarySql("SELECT match_id FROM "+t+" WHERE match_id = "+id)[0]!.length,0);
  const state=(id:bigint)=>canarySql("SELECT status, deleted_rows FROM retention_progress WHERE match_id = "+id)[0]![0] as [string,number|string]|undefined;
  try{
    const release=await connect("sea-siege-runtime-ci");
    for(const maxSlots of [1,5,6,8])await expect(release.conn.reducers.createMatch({maxSlots})).rejects.toThrow();
    expect(rows(release.conn,"myMatches")).toEqual([]);
    await release.conn.reducers.createMatch({maxSlots:4});
    await until(()=>rows(release.conn,"myMatches").length===1,"release capacity 4");
    expect(rows(release.conn,"myMatches")[0].maxSlots).toBe(4);
    const releaseId=rows(release.conn,"myMatches")[0].id as bigint;
    await release.conn.reducers.addBot({matchId:releaseId,difficulty:"normal"});
    const releaseOutsider=await connect("sea-siege-runtime-ci");
    const ownerSql=(q:string)=>canarySql(q,"sea-siege-runtime-ci");
    ownerSql("INSERT INTO admission_control (id, paused) VALUES (0, true)");
    expect(ownerSql("SELECT paused FROM admission_control WHERE id = 0")[0]).toEqual([[true]]);
    const outsiderSql=(q:string)=>fetch(host+"/v1/database/sea-siege-runtime-ci/sql",{
      method:"POST",headers:{Authorization:"Bearer "+releaseOutsider.token,"Content-Type":"text/plain"},
      body:q,signal:AbortSignal.timeout(5000),
    });
    for(const q of ["SELECT * FROM admission_control",
      "UPDATE admission_control SET paused = false WHERE id = 0",
      "DELETE FROM admission_control WHERE id = 0",
      "INSERT INTO admission_control (id, paused) VALUES (1, false)"])
      expect((await outsiderSql(q)).ok,q).toBe(false);
    expect(ownerSql("SELECT paused FROM admission_control WHERE id = 0")[0]).toEqual([[true]]);
    await expect(release.conn.reducers.createMatch({maxSlots:2})).rejects.toThrow("temporarily paused");
    await expect(release.conn.reducers.startMatch({matchId:releaseId})).rejects.toThrow("temporarily paused");
    await expect(release.conn.reducers.addBot({matchId:releaseId,difficulty:"normal"})).rejects.toThrow("temporarily paused");
    await expect(releaseOutsider.conn.reducers.joinMatch({matchId:releaseId})).rejects.toThrow("temporarily paused");
    expect(rows(release.conn,"myMatches")[0].phase).toBe("lobby");
    ownerSql("UPDATE admission_control SET paused = false WHERE id = 0");
    await release.conn.reducers.startMatch({matchId:releaseId});
    await until(()=>rows(release.conn,"myMatches")[0]?.phase==="active","owner reopened admission");
    ownerSql("UPDATE admission_control SET paused = true WHERE id = 0");
    expect(rows(release.conn,"myMatches")[0].phase).toBe("active");
    console.log("REAL_ADMISSION_PAUSE: owner SQL pause/resume; outsider SQL read/write denied; active match preserved");
    await publishIsolatedVariant("retention-canary");
    const owner=await connect(retentionCanaryDatabase), outsider=await connect(retentionCanaryDatabase);
    await owner.conn.reducers.createMatch({maxSlots:4});
    await until(()=>rows(owner.conn,"myMatches").length===1,"canary match");
    const id=rows(owner.conn,"myMatches")[0].id as bigint;
    for(let i=0;i<3;i++)await owner.conn.reducers.addBot({matchId:id,difficulty:"normal"});
    await expect(owner.conn.reducers.addBot({matchId:id,difficulty:"normal"})).rejects.toThrow();
    await expect(outsider.conn.reducers.joinMatch({matchId:id})).rejects.toThrow();
    await owner.conn.reducers.startMatch({matchId:id});
    await until(()=>rows(owner.conn,"myMatches").some(r=>r.id===id&&r.phase==="finished"),"canary deadline",20000);
    await until(()=>rows(owner.conn,"myCompletedStandings").length===4,"four final standings");
    const durable=rows(owner.conn,"myCompletedStandings");
    expect(state(id)?.[0]).toBe("queued");
    const before=count(id);
    expect(before).toBeGreaterThan(0);
    await owner.conn.reducers.createMatch({maxSlots:2});
    await until(()=>rows(owner.conn,"myMatches").length===2,"independent new lobby");
    const other=rows(owner.conn,"myMatches").find(r=>r.id!==id).id as bigint;
    const otherBefore=count(other);
    await until(()=>state(id)?.[0]==="complete","actual scheduled compaction",30000);
    expect(count(id)).toBe(0);
    expect(Number(state(id)?.[1])).toBe(before);
    expect(count(other)).toBe(otherBefore);
    expect(rows(owner.conn,"myCompletedStandings")).toEqual(durable);
    expect(rows(outsider.conn,"myMatches")).toEqual([]);
    expect(rows(outsider.conn,"myCompletedStandings")).toEqual([]);
    const reload=await connect(retentionCanaryDatabase,owner.token);
    expect(reload.id).toBe(owner.id);
    expect(rows(reload.conn,"myCompletedStandings")).toEqual(durable);
    expect(rows(reload.conn,"myMatches").some(r=>r.id===id&&r.phase==="finished")).toBe(true);
    await owner.conn.reducers.cancelLobby({matchId:other});
    await until(()=>state(other)?.[0]==="complete","actual cancelled-lobby compaction",30000);
    expect(count(other)).toBe(0);
    expect(Number(state(other)?.[1])).toBe(otherBefore);
    expect(rows(owner.conn,"myMatches").some(r=>r.id===other&&r.phase==="cancelled")).toBe(true);
    expect(rows(owner.conn,"myCompletedStandings")).toEqual(durable);
    expect(errors).toEqual([]);
    const report={capacity:4,graceMs:8000,matchDurationMs:10000,finishedRowsBefore:before,
      finishedRowsAfter:0,cancelledRowsBefore:otherBefore,cancelledRowsAfter:0,standings:durable.length,
      outsiderDenied:true,historyReloaded:true};
    writeFileSync(reportDir+"/retention-canary.json",JSON.stringify(report,null,2)+"\n");
    console.log("REAL_RETENTION_CANARY "+JSON.stringify(report));
  }finally{closing=true;for(const c of conns)c.disconnect();}
},180000);


it.skipIf(!reportDir||profile!=="smoke")("real player identity/profile contract",async()=>{
  // Separate clients on unmodified release DB; no added gameplay subscription.
  const conns:DbConnection[]=[];
  let closing=false;
  const errors:string[]=[];
  async function connect(token?:string){
    let identity="",authToken="",applied=false;
    const conn=DbConnection.builder().withUri(host).withDatabaseName("sea-siege-runtime-ci").withToken(token)
      .onConnect((_,id,t)=>{identity=id.toHexString();authToken=t;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push(String(err));}).build();
    conns.push(conn);
    await until(()=>!!identity||errors.length>0,"profile connect");
    expect(errors).toEqual([]);
    conn.subscriptionBuilder().onApplied(()=>{applied=true;}).onError(()=>errors.push("profile subscription failed"))
      .subscribe("SELECT * FROM my_player_account");
    await until(()=>applied||errors.length>0,"profile subscription");
    expect(errors).toEqual([]);
    return {conn,identity,token:authToken};
  }
  const mine=(c:DbConnection)=>Array.from(c.db.myPlayerAccount.iter());
  const ownerSql=(q:string)=>canarySql(q,"sea-siege-runtime-ci");
  const windowAccepted=(key:string)=>{
    const rows=ownerSql(`SELECT accepted FROM admission_window WHERE key = '${key}'`)[0]??[];
    return rows.length?Number((rows[0] as [number|string])[0]):null;
  };
  const expectProcedureReject=async(call:Promise<unknown>,expected:string)=>{
    let caught:unknown;
    try{await call;}catch(err){caught=err;}
    expect(caught,"expected procedure rejection containing "+expected).toBeDefined();
    const message=caught instanceof Error?caught.message:String(caught);
    expect(message).toContain(expected);
  };
  try{
    // The preceding admission smoke intentionally leaves release DB paused.
    ownerSql("UPDATE admission_control SET paused = false WHERE id = 0");
    const alice=await connect(), bob=await connect(), guest=await connect();
    expect(mine(alice.conn)).toEqual([]);
    await alice.conn.reducers.registerPlayerProfile({handle:"Fleet_One"});
    await until(()=>mine(alice.conn).length===1,"profile created");
    expect(mine(alice.conn)[0]?.handle).toBe("fleet_one");
    await expect(bob.conn.reducers.registerPlayerProfile({handle:"FLEET_ONE"})).rejects.toThrow("unavailable");
    expect(mine(bob.conn)).toEqual([]);
    await bob.conn.reducers.registerPlayerProfile({handle:"fleet_two"});
    await until(()=>mine(bob.conn).length===1,"second profile");
    const aliceId=mine(alice.conn)[0]!.accountId, bobId=mine(bob.conn)[0]!.accountId;
    expect(bobId).not.toBe(aliceId);
    expect(windowAccepted("global:profile_register:hour")).toBe(2);
    expect(windowAccepted("global:profile_register:day")).toBe(2);
    expect(await bob.conn.procedures.lookupPlayerProfile({handle:"Fleet_One"})).toEqual([
      {accountId:aliceId,handle:"fleet_one"}
    ]);
    expect(windowAccepted("global:profile_lookup:hour")).toBe(1);
    expect(windowAccepted(`account:profile_lookup:${bobId}`)).toBe(1);
    // Unregistered guest lookup spam returns [] and creates zero admission_window rows.
    for(let i=0;i<5;i++){
      expect(await guest.conn.procedures.lookupPlayerProfile({handle:"fleet_one"})).toEqual([]);
      expect(await guest.conn.procedures.lookupPlayerProfile({handle:"missing_fleet"})).toEqual([]);
    }
    expect(mine(guest.conn)).toEqual([]);
    expect(windowAccepted("global:profile_lookup:hour")).toBe(1);
    expect((ownerSql("SELECT key FROM admission_window")[0]??[]).map(r=>String((r as [string])[0]))
      .filter(k=>k.startsWith("account:profile_lookup:"))).toEqual([`account:profile_lookup:${bobId}`]);
    const reload=await connect(alice.token);
    expect(reload.identity).toBe(alice.identity);
    expect(mine(reload.conn)).toEqual(mine(alice.conn));
    // Under operator pause: idempotent registration succeeds, fresh registration and registered lookup fail,
    // and unregistered guest lookup still returns [] with zero quota writes.
    ownerSql("UPDATE admission_control SET paused = true WHERE id = 0");
    await reload.conn.reducers.registerPlayerProfile({handle:"FLEET_ONE"});
    expect(mine(reload.conn)).toEqual(mine(alice.conn));
    await expect(guest.conn.reducers.registerPlayerProfile({handle:"fleet_three"})).rejects.toThrow("temporarily paused");
    await expectProcedureReject(bob.conn.procedures.lookupPlayerProfile({handle:"fleet_one"}),"Profile lookup is temporarily paused");
    expect(await guest.conn.procedures.lookupPlayerProfile({handle:"fleet_one"})).toEqual([]);
    expect(windowAccepted("global:profile_lookup:hour")).toBe(1);
    expect(windowAccepted(`account:profile_lookup:${bobId}`)).toBe(1);
    ownerSql("UPDATE admission_control SET paused = false WHERE id = 0");
    // Exhaust bob's per-account hourly lookup quota and verify rollback of global lookup counter.
    for(let i=1;i<PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour;i++){
      expect(await bob.conn.procedures.lookupPlayerProfile({handle:"fleet_one"})).toEqual([
        {accountId:aliceId,handle:"fleet_one"}
      ]);
    }
    expect(windowAccepted("global:profile_lookup:hour")).toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
    expect(windowAccepted(`account:profile_lookup:${bobId}`)).toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
    await expectProcedureReject(bob.conn.procedures.lookupPlayerProfile({handle:"fleet_one"}),"Profile lookup rate limit reached");
    expect(windowAccepted("global:profile_lookup:hour")).toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
    expect(windowAccepted(`account:profile_lookup:${bobId}`)).toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour);
    // Another registered caller (alice) still has her own per-account lookup quota.
    expect(await alice.conn.procedures.lookupPlayerProfile({handle:"fleet_two"})).toEqual([
      {accountId:bobId,handle:"fleet_two"}
    ]);
    expect(windowAccepted("global:profile_lookup:hour")).toBe(PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour+1);
    expect(windowAccepted(`account:profile_lookup:${aliceId}`)).toBe(1);
    for(const table of ["player_account","player_profile","admission_window"]){
      const forbidden=await fetch(host+"/v1/database/sea-siege-runtime-ci/sql",{
        method:"POST",headers:{Authorization:"Bearer "+guest.token,"Content-Type":"text/plain"},
        body:"SELECT * FROM "+table,signal:AbortSignal.timeout(5000),
      });
      expect(forbidden.ok,table).toBe(false);
    }
    expect(errors).toEqual([]);
    console.log("REAL_PLAYER_PROFILES: identity reload, unique handle, private tables, pause/quota abuse controls, zero guest quota rows passed");
  }finally{
    ownerSql("UPDATE admission_control SET paused = true WHERE id = 0");
    closing=true;for(const c of conns)c.disconnect();
  }
},90000);


it.skipIf(!reportDir||profile!=="smoke")("real authoritative player stats and match results",async()=>{
  // Reuses isolated retention-canary DB (10s match duration, 8s grace) so real
  // scheduled finish + compaction survival + reload are verified end-to-end.
  const conns:DbConnection[]=[];
  let closing=false;
  const errors:string[]=[];
  const statsQueries=[
    ...queries,
    "SELECT * FROM my_player_account",
    "SELECT * FROM my_player_stats",
    "SELECT * FROM my_recent_match_results",
  ];
  async function connect(token?:string){
    let identity="",authToken="",applied=false;
    const conn=DbConnection.builder().withUri(host).withDatabaseName(retentionCanaryDatabase).withToken(token)
      .onConnect((_,id,t)=>{identity=id.toHexString();authToken=t;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push(String(err));}).build();
    conns.push(conn);
    await until(()=>!!identity||errors.length>0,"stats connect");
    expect(errors).toEqual([]);
    conn.subscriptionBuilder().onApplied(()=>{applied=true;}).onError(()=>errors.push("stats subscription failed"))
      .subscribe(statsQueries);
    await until(()=>applied||errors.length>0,"stats subscriptions");
    expect(errors).toEqual([]);
    return {conn,identity,token:authToken};
  }
  const rows=(c:DbConnection,name:string):any[]=>Array.from((c.db as any)[name].iter());
  const compactionState=(id:bigint)=>
    canarySql("SELECT status, deleted_rows FROM retention_progress WHERE match_id = "+id)[0]![0] as [string,number|string]|undefined;
  try{
    const playerA=await connect(), playerB=await connect(), guest=await connect();
    await playerA.conn.reducers.registerPlayerProfile({handle:"stats_alpha"});
    await playerB.conn.reducers.registerPlayerProfile({handle:"stats_beta"});
    await until(()=>rows(playerA.conn,"myPlayerAccount").length===1&&rows(playerB.conn,"myPlayerAccount").length===1,"stats profiles");
    const accountA=rows(playerA.conn,"myPlayerAccount")[0].accountId as bigint;
    const accountB=rows(playerB.conn,"myPlayerAccount")[0].accountId as bigint;

    await playerA.conn.reducers.createMatch({maxSlots:2});
    await until(()=>rows(playerA.conn,"myMatches").length===1,"stats match created");
    const matchId=rows(playerA.conn,"myMatches")[0].id as bigint;
    await playerB.conn.reducers.joinMatch({matchId});
    await until(()=>rows(playerB.conn,"myMemberships").some(m=>m.matchId===matchId),"playerB joined");
    await playerA.conn.reducers.startMatch({matchId});

    await until(()=>rows(playerA.conn,"myMatches").some(r=>r.id===matchId&&r.phase==="finished"),"stats match deadline",20000);
    await until(()=>rows(playerA.conn,"myPlayerStats").length===1&&rows(playerA.conn,"myRecentMatchResults").length===1&&
      rows(playerB.conn,"myPlayerStats").length===1&&rows(playerB.conn,"myRecentMatchResults").length===1,"stats propagated");

    const statsA=rows(playerA.conn,"myPlayerStats"), resultsA=rows(playerA.conn,"myRecentMatchResults");
    const statsB=rows(playerB.conn,"myPlayerStats"), resultsB=rows(playerB.conn,"myRecentMatchResults");
    expect(resultsA[0].matchId).toBe(matchId);
    expect(resultsA[0].accountId).toBe(accountA);
    expect(resultsA[0].matchKind).toBe("pvp");
    expect(resultsA[0].competitiveEligible).toBe(false);
    expect(resultsA[0].humanCount).toBe(2);
    expect(resultsA[0].botCount).toBe(0);
    expect(resultsB[0].matchId).toBe(matchId);
    expect(resultsB[0].accountId).toBe(accountB);
    expect(resultsB[0].matchKind).toBe("pvp");
    expect(resultsB[0].competitiveEligible).toBe(false);
    expect([resultsA[0].outcome,resultsB[0].outcome].sort()).toEqual(["loss","win"]);
    expect(statsA[0].bucket).toBe("pvp");
    expect(statsA[0].matchesPlayed).toBe(1);
    expect(statsA[0].lastMatchId).toBe(matchId);
    expect(statsB[0].bucket).toBe("pvp");
    expect(statsB[0].matchesPlayed).toBe(1);
    expect(statsB[0].lastMatchId).toBe(matchId);
    expect(rows(guest.conn,"myPlayerStats")).toEqual([]);
    expect(rows(guest.conn,"myRecentMatchResults")).toEqual([]);

    const frozen=canarySql("SELECT origin, season_id, algorithm_version FROM competitive_start WHERE match_id = "+matchId)[0];
    expect(frozen).toEqual([["manual","",""]]);
    expect(canarySql("SELECT eligible FROM competitive_assessment WHERE match_id = "+matchId)[0]).toEqual([[false]]);
    const placement=await playerA.conn.procedures.getMyMatchPlacements({matchId});
    expect(placement).toHaveLength(1);
    expect(placement[0]?.complete).toBe(true);
    expect(placement[0]?.entries).toHaveLength(2);
    expect(placement[0]?.entries[0]?.rank).toBe(1);
    expect(await playerB.conn.procedures.getMyMatchPlacements({matchId})).toEqual(placement);
    expect(await guest.conn.procedures.getMyMatchPlacements({matchId})).toEqual([]);

    // Stats and immutable match results must survive scheduled runtime compaction.
    await until(()=>compactionState(matchId)?.[0]==="complete","stats match compaction",30000);
    expect(canarySql("SELECT id FROM ship WHERE match_id = "+matchId)[0]).toEqual([]);
    expect(rows(playerA.conn,"myPlayerStats")).toEqual(statsA);
    expect(rows(playerA.conn,"myRecentMatchResults")).toEqual(resultsA);

    // Same-token reload recovers identical stats and recent results after compaction.
    const reloadA=await connect(playerA.token);
    expect(reloadA.identity).toBe(playerA.identity);
    expect(rows(reloadA.conn,"myPlayerStats")).toEqual(statsA);
    expect(rows(reloadA.conn,"myRecentMatchResults")).toEqual(resultsA);
    expect(await reloadA.conn.procedures.getMyMatchPlacements({matchId})).toEqual(placement);
    console.log("REAL_MATCH_PLACEMENTS: authoritative deadline placements, member isolation, compaction and reload passed");
    expect(canarySql("SELECT origin, season_id, algorithm_version FROM competitive_start WHERE match_id = "+matchId)[0]).toEqual(frozen);
    expect(canarySql("SELECT eligible FROM competitive_assessment WHERE match_id = "+matchId)[0]).toEqual([[false]]);
    console.log("REAL_COMPETITIVE_EVIDENCE: start snapshot and disabled terminal assessment survived compaction");
    expect(canarySql("SELECT match_id FROM rating_event")[0]).toEqual([]);
    expect(canarySql("SELECT account_id FROM player_rating")[0]).toEqual([]);
    console.log("REAL_RATING_DISABLED: casual finish and compaction did not write rating tables");

    // Raw private stats/results tables must deny direct SQL reads for guests and registered players alike.
    for(const token of [guest.token,playerA.token]){
      for(const table of ["player_match_result","player_stats","recent_player_results","faction_elimination","match_placement","competitive_start","competitive_assessment","rating_event","player_rating"]){
        const forbidden=await fetch(host+"/v1/database/"+retentionCanaryDatabase+"/sql",{
          method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"text/plain"},
          body:"SELECT * FROM "+table,signal:AbortSignal.timeout(5000),
        });
        expect(forbidden.ok,table).toBe(false);
      }
    }
    expect(errors).toEqual([]);
    console.log("REAL_PLAYER_STATS: authoritative finish, pvp bucket, compaction survival, reload persistence, guest isolation, private SQL denial passed");
  }finally{
    closing=true;for(const c of conns)c.disconnect();
  }
},120000);


it.skipIf(!reportDir||profile!=="smoke")("real matchmaking ticket lifecycle and atomic pre-seated lobby",async()=>{
  // Runs against unmodified release DB; subscribes separately without mutating production client queries.
  const conns:DbConnection[]=[];
  let closing=false;
  const errors:string[]=[];
  const mmQueries=[
    ...queries,
    "SELECT * FROM my_matchmaking_tickets",
  ];
  async function connect(token?:string){
    let identity="",authToken="",applied=false;
    const conn=DbConnection.builder().withUri(host).withDatabaseName("sea-siege-runtime-ci").withToken(token)
      .onConnect((_,id,t)=>{identity=id.toHexString();authToken=t;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push(String(err));}).build();
    conns.push(conn);
    await until(()=>!!identity||errors.length>0,"matchmaking connect");
    expect(errors).toEqual([]);
    conn.subscriptionBuilder().onApplied(()=>{applied=true;}).onError(()=>errors.push("matchmaking subscription failed"))
      .subscribe(mmQueries);
    await until(()=>applied||errors.length>0,"matchmaking subscriptions");
    expect(errors).toEqual([]);
    return {conn,identity,token:authToken};
  }
  const rows=(c:DbConnection,name:string):any[]=>Array.from((c.db as any)[name].iter());
  const ownerSql=(q:string)=>canarySql(q,"sea-siege-runtime-ci");
  try{
    ownerSql("UPDATE admission_control SET paused = false WHERE id = 0");
    const playerA=await connect(), playerB=await connect(), guest=await connect();

    await expect(playerA.conn.reducers.enqueueMatchmakingTicket({mode:"ranked",minSlots:2,maxSlots:2}))
      .rejects.toThrow("Ranked matchmaking is not enabled");
    await playerA.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:2});
    await until(()=>rows(playerA.conn,"myMatchmakingTickets").length===1,"playerA queued");
    expect(rows(playerA.conn,"myMatchmakingTickets")[0].status).toBe("queued");
    expect(rows(playerA.conn,"myMatchmakingTickets")[0].matchedMatchId).toBe(0n);
    expect(rows(guest.conn,"myMatchmakingTickets")).toEqual([]);

    await playerB.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:2});
    await until(()=>rows(playerA.conn,"myMatchmakingTickets")[0]?.status==="matched"&&
      rows(playerB.conn,"myMatchmakingTickets")[0]?.status==="matched","atomic match formed");
    const matchId=rows(playerA.conn,"myMatchmakingTickets")[0].matchedMatchId as bigint;
    expect(matchId).toBeGreaterThan(0n);
    expect(rows(playerB.conn,"myMatchmakingTickets")[0].matchedMatchId).toBe(matchId);

    await until(()=>rows(playerA.conn,"myMatches").some(m=>m.id===matchId&&m.phase==="lobby")&&
      rows(playerB.conn,"myMatches").some(m=>m.id===matchId&&m.phase==="lobby"),"pre-seated lobby visible");
    expect(rows(playerA.conn,"myMemberships").some(m=>m.matchId===matchId)).toBe(true);
    expect(rows(playerB.conn,"myMemberships").some(m=>m.matchId===matchId)).toBe(true);
    expect(rows(guest.conn,"publicLobbies").some(l=>l.id===matchId)).toBe(false);
    expect(ownerSql("SELECT ticket_id FROM matchmaking_ticket_expiry")[0]).toEqual([]);

    // Same-token reconnect recovers matched ticket & pre-seated lobby.
    const reloadA=await connect(playerA.token);
    expect(reloadA.identity).toBe(playerA.identity);
    expect(rows(reloadA.conn,"myMatchmakingTickets")).toEqual(rows(playerA.conn,"myMatchmakingTickets"));
    expect(rows(reloadA.conn,"myMatches").some(m=>m.id===matchId&&m.phase==="lobby")).toBe(true);
    await expect(playerA.conn.reducers.cancelMatchmakingTicket({
      ticketId:rows(playerA.conn,"myMatchmakingTickets")[0].id,
    })).rejects.toThrow("already matched");

    // Lost response / reconnect while assigned must not create another ticket.
    await reloadA.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:2});
    expect(rows(reloadA.conn,"myMatchmakingTickets")).toEqual(rows(playerA.conn,"myMatchmakingTickets"));
    await expect(reloadA.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:3})).rejects.toThrow("active matchmaking assignment");

    // Cancel path: owner-only cancel disarms expiry timer and updates view.
    await guest.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:4});
    await until(()=>rows(guest.conn,"myMatchmakingTickets").length===1,"guest queued");
    const guestTicketId=rows(guest.conn,"myMatchmakingTickets")[0].id as bigint;
    await expect(playerB.conn.reducers.cancelMatchmakingTicket({ticketId:guestTicketId}))
      .rejects.toThrow("Matchmaking ticket unavailable");
    await guest.conn.reducers.cancelMatchmakingTicket({ticketId:guestTicketId});
    await until(()=>rows(guest.conn,"myMatchmakingTickets")[0]?.status==="cancelled","guest cancelled");
    expect(ownerSql("SELECT ticket_id FROM matchmaking_ticket_expiry")[0]).toEqual([]);

    // A saturated oldest host leaves compatible tickets queued. Free a lobby
    // and let the actual one-shot scheduler match them without new arrivals.
    const blockedHost=await connect(), partner=await connect();
    for(let i=0;i<ADMISSION_RULES.maxHostedLobbies;i++)await blockedHost.conn.reducers.createMatch({maxSlots:2});
    await until(()=>rows(blockedHost.conn,"myMatches").length===ADMISSION_RULES.maxHostedLobbies,"host lobby cap");
    const releaseId=rows(blockedHost.conn,"myMatches")[0].id as bigint;
    await blockedHost.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:2});
    await partner.conn.reducers.enqueueMatchmakingTicket({mode:"casual",minSlots:2,maxSlots:2});
    expect(rows(blockedHost.conn,"myMatchmakingTickets")[0].status).toBe("queued");
    expect(rows(partner.conn,"myMatchmakingTickets")[0].status).toBe("queued");
    expect(ownerSql("SELECT singleton FROM matchmaking_retry")[0]).toEqual([[0]]);
    await blockedHost.conn.reducers.cancelLobby({matchId:releaseId});
    await until(()=>rows(blockedHost.conn,"myMatchmakingTickets")[0]?.status==="matched"&&rows(partner.conn,"myMatchmakingTickets")[0]?.status==="matched","real retry after capacity release",MATCHMAKING_RULES.retryDelayMs+15000);
    expect(ownerSql("SELECT singleton FROM matchmaking_retry")[0]).toEqual([]);
    expect(rows(blockedHost.conn,"myMatchmakingTickets")[0].matchedMatchId).toBe(rows(partner.conn,"myMatchmakingTickets")[0].matchedMatchId);
    console.log("REAL_MATCHMAKING_RETRY: capacity release matched existing queue, no new arrivals, retry timer drained");

    // Private matchmaking tables must deny direct SQL reads.
    for(const token of [guest.token,playerA.token]){
      for(const table of ["matchmaking_ticket","matchmaking_ticket_expiry","matchmaking_retry","recent_matchmaking_tickets","match_origin"]){
        const forbidden=await fetch(host+"/v1/database/sea-siege-runtime-ci/sql",{
          method:"POST",headers:{Authorization:"Bearer "+token,"Content-Type":"text/plain"},
          body:"SELECT * FROM "+table,signal:AbortSignal.timeout(5000),
        });
        expect(forbidden.ok,table).toBe(false);
      }
    }
    expect(errors).toEqual([]);
    console.log("REAL_MATCHMAKING: atomic enqueue/match, pre-seated lobby, reload persistence, owner-only cancel, private SQL denial passed");
  }finally{
    ownerSql("UPDATE admission_control SET paused = true WHERE id = 0");
    closing=true;for(const c of conns)c.disconnect();
  }
},90000);


it.skipIf(!reportDir||profile!=="smoke")("real isolated leaderboard B-tree range probe",async()=>{
  await publishIsolatedVariant("leaderboard-probe");
  // Inspect seeded rows only on the dedicated fresh local database.
  expect(canarySql("SELECT account_id FROM player_rating",leaderboardProbeDatabase)[0]).toHaveLength(205);
  expect(canarySql("SELECT rating FROM player_rating WHERE snapshot_key = 'pilot:normalized-pairwise-elo-v0:0000000000000004'",leaderboardProbeDatabase)[0]).toEqual([[170000]]);
  console.log("REAL_LEADERBOARD_PROBE: isolated init committed ordered cursor assertions and fixture update");
},90000);
