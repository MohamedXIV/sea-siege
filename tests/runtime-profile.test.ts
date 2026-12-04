import { expect,it } from "vitest";
import { readFileSync,writeFileSync } from "node:fs";
import { DbConnection } from "../src/module_bindings";

// Deliberately cannot connect to dev/prod/Maincloud or a user-selected URL.
const host="http://127.0.0.1:33017";
const database="sea-siege-runtime-ci";
const reportDir=process.env.SEA_SIEGE_RUNTIME_REPORT_DIR;
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
async function until(predicate:()=>boolean,label:string,ms=15000){
  const start=performance.now();
  while(!predicate()){
    if(performance.now()-start>ms)throw Error("Timeout: "+label);
    await sleep(50);
  }
}
const queries=[
  "match","my_memberships","my_ships","my_structures","my_faction_states",
  "my_visible_enemies","my_gemini_world_chunks","my_gemini_salvage",
  "my_gemini_ships","my_gemini_structures","my_material_deposits",
  "my_material_balances","my_ship_refits","my_production_jobs",
  "my_attack_orders","my_battle_projectiles","my_battle_impacts","my_completed_standings",
].map(name=>"SELECT * FROM "+name);
const scoped=queries.slice(1).map(q=>q.slice("SELECT * FROM ".length)
  .replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase()));
type Counts={insert:number;update:number;delete:number};
type Wire={messages:number;payloadBytes:number};
type Client={conn:DbConnection;identity:string;counts:Record<string,Counts>;
  wire:Wire;errors:string[];connectMs:number;subscriptionMs:number};

it.skipIf(!reportDir)("standalone scheduler + 3 concurrent real matches, 4 isolated identities",async()=>{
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
  const metrics=async(name:string)=>{
    const response=await fetch(host+"/v1/metrics",{signal:AbortSignal.timeout(5000)});
    if(!response.ok)throw Error("Metrics HTTP "+response.status);
    const body=await response.text();
    if(!body.includes("# HELP")&&!body.includes("# TYPE"))throw Error("Expected Prometheus metrics");
    writeFileSync(reportDir+"/"+name+".prom",body);
  };
  async function connect(){
    const wire={messages:0,payloadBytes:0},counts:Record<string,Counts>={},errors:string[]=[];
    activeWire=wire;
    let identity="",connected=false,applied=false;
    const start=performance.now();
    const conn=DbConnection.builder().withUri(host).withDatabaseName(database)
      .withCompression("gzip")
      .onConnect((_,id)=>{identity=id.toHexString();connected=true;})
      .onConnectError((_,err)=>errors.push(String(err)))
      .onDisconnect((_,err)=>{if(!closing)errors.push("unexpected disconnect "+String(err));})
      .build();
    conns.push(conn);
    await until(()=>connected||errors.length>0,"connect");
    expect(errors).toEqual([]);
    const connectMs=performance.now()-start;
    for(const name of ["match",...scoped]){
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
    const client={conn,identity,counts,wire,errors,connectMs,subscriptionMs:performance.now()-subStart};
    clients.push(client);activeWire=undefined;return client;
  }
  const rows=(client:Client,name:string):any[]=>Array.from((client.conn.db as any)[name].iter());
  const scopedIsolation=(client:Client,id?:bigint)=>{
    for(const name of scoped){
      const data=rows(client,name);
      if(id===undefined)expect(data,name).toHaveLength(0);
      else expect(data.every(row=>row.matchId===id),name).toBe(true);
    }
  };
  const sample=(client:Client,id:bigint)=>{
    const ships=rows(client,"myGeminiShips"),structures=rows(client,"myGeminiStructures");
    return {phase:rows(client,"match").find(row=>row.id===id)?.phase,
      ships:ships.length,structures:structures.length,
      botStructures:structures.filter(row=>row.ownerSlot!==0).length,
      completeBotStructures:structures.filter(row=>row.ownerSlot!==0&&row.complete).length,
      botPositions:ships.filter(row=>row.ownerSlot!==0).map(row=>[row.id.toString(),row.x,row.y]),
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
    for(let n=0;n<4;n++)await connect();
    expect(new Set(clients.map(c=>c.identity)).size).toBe(4);
    const outsider=clients[3]!;
    for(const [index,roster] of [["easy"],["normal"],["hard","normal","easy","hard","normal","easy","hard"]].entries()){
      const client=clients[index]!,slots=roster.length+1;
      await client.conn.reducers.createMatch({maxSlots:slots});
      await until(()=>rows(client,"myMemberships").length===1,"membership");
      const id=rows(client,"myMemberships")[0].matchId as bigint;
      for(const difficulty of roster)await client.conn.reducers.addBot({matchId:id,difficulty});
      matches.push({client,id,difficulty:roster.length===1?roster[0]!:"mixed-eight",slots});
    }
    expect(new Set(matches.map(m=>m.id)).size).toBe(3);
    // No fake bot identities, no admin mutation, no direct scheduler call.
    await metrics("before");
    const starts=clients.map(snapshotCounters);
    const begin=performance.now();
    await Promise.all(matches.map(m=>m.client.conn.reducers.startMatch({matchId:m.id})));
    for(const m of matches){
      await until(()=>rows(m.client,"myGeminiShips").length===m.slots,"initial battlefield "+m.difficulty);
      expect(rows(m.client,"myMemberships")).toHaveLength(1);
      expect(rows(m.client,"myFactionStates")).toHaveLength(1);
      scopedIsolation(m.client,m.id);
    }
    scopedIsolation(outsider);
    // Actual wall clock drives the scheduler. Do NOT fake/advance timestamps.
    // Slow bots must continue after several one-shot replacements.
    for(let n=1;n<=6;n++){
      await sleep(Math.max(0,begin+n*10000-performance.now()));
      observations.push({elapsedMs:Math.round(performance.now()-begin),matches:matches.map(m=>({
        id:String(m.id),difficulty:m.difficulty,...sample(m.client,m.id)
      }))});
      for(const m of matches)scopedIsolation(m.client,m.id);
      scopedIsolation(outsider);
      for(const client of clients)expect(client.errors).toEqual([]);
    }
    for(const m of matches){
      const last=sample(m.client,m.id);
      expect(last.phase).toBe("active");
      expect(last.completeBotStructures).toBeGreaterThan((m.slots-1)*7);
      expect(BigInt(last.gathered[0]??"0")).toBeGreaterThanOrEqual(180n);
      expect(m.client.counts.myGeminiShips!.update).toBeGreaterThan(0);
      expect(m.client.wire.payloadBytes).toBeGreaterThan(0);
    }
    await metrics("after");
    const elapsedMs=Math.round(performance.now()-begin);
    const report={durationMs:elapsedMs,concurrentMatches:3,clients:4,botSeats:9,
      compression:"gzip",observations,connections:clients.map((c,index)=>({
        role:index===3?"outsider":matches[index]!.difficulty,
        connectMs:c.connectMs,subscriptionMs:c.subscriptionMs,...delta(c,starts[index])
      }))};
    writeFileSync(reportDir+"/report.json",JSON.stringify(report,null,2)+"\n");
    console.log("RUNTIME_PROFILE "+JSON.stringify(report));
  }finally{
    closing=true;for(const conn of conns)conn.disconnect();
    globalThis.WebSocket=NativeWS;
  }
},120000);
