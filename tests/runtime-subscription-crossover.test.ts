import { expect,it } from "vitest";
import { readFileSync,writeFileSync } from "node:fs";
import { eightSeatDatabase, publishIsolatedVariant } from "./isolated-runtime-module";
import { DbConnection } from "../src/module_bindings";
import { summarizeRuntimeHistograms } from "../scripts/runtime-histograms.mjs";
import { assessBusyLoad } from "../scripts/runtime-load-quality.mjs";
import { decodeTerrainChunks,findTerrainPath } from "../spacetimedb/src/sim/navigation.ts";
import { prepareNavigationBlocker } from "../spacetimedb/src/sim/collision.ts";

const reportDir=process.env.SEA_SIEGE_RUNTIME_REPORT_DIR;
const order=process.env.SEA_SIEGE_SUBSCRIPTION_ORDER;
const URL="http://127.0.0.1:33017",DATABASE=eightSeatDatabase;
const profile=process.env.SEA_SIEGE_SUBSCRIPTION_PROFILE??"single";
if(!["single","fanout","active"].includes(profile))throw Error("Unknown subscription profile "+profile);
const active=profile==="active";
const fanout=profile!=="single";
const MATCHES=fanout?5:10,HUMANS=fanout?4:1,PARTICIPANTS=MATCHES*HUMANS;
const WINDOW_MS=active?20000:12000,SETTLE_MS=2500,WARMUP_MS=20000;
const COMMAND_INTERVAL_MS=2000;
type CommandKind="move"|"attack"|"aim"|"stop";
type CommandSample={player:number;kind:CommandKind;latencyMs:number;ok:boolean;error?:string};
type CommandSkip={player:number;reason:"inactive-match"|"eliminated"|"no-own-ship"|"no-route-preview"|"no-target"};
type CommandAttempt=CommandSample|CommandSkip;
const commandKinds:CommandKind[]=["move","attack","aim","stop"];
function latencySummary(samples:CommandSample[]){
 const accepted=samples.filter(s=>s.ok).map(s=>s.latencyMs).sort((a,b)=>a-b);
 const percentile=(p:number)=>accepted.length?accepted[Math.ceil(accepted.length*p)-1]:null;
 return {attempted:samples.length,accepted:accepted.length,rejected:samples.length-accepted.length,
   p50Ms:percentile(.5),p95Ms:percentile(.95),p99Ms:percentile(.99),
   maxMs:accepted.at(-1)??null,
   byKind:Object.fromEntries(commandKinds.map(k=>[k,{attempted:samples.filter(s=>s.kind===k).length,
     accepted:samples.filter(s=>s.kind===k&&s.ok).length}])),
   acceptedPlayers:new Set(samples.filter(s=>s.ok).map(s=>s.player)).size};
}
const roster=fanout?["hard","normal","easy","hard"]:["hard","normal","easy","hard","normal","easy","hard"];
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
// Discovery is separate from authorized match metadata; both are control-plane subscriptions.
const control=["SELECT * FROM public_lobbies","SELECT * FROM my_matches","SELECT * FROM my_lobby_roster","SELECT * FROM my_memberships","SELECT * FROM my_faction_states"];
const accessor=(q:string)=>q.slice("SELECT * FROM ".length).replace(/_([a-z])/g,(_,c:string)=>c.toUpperCase());
type Wire={messages:number;bytes:number};
type Handle=ReturnType<ReturnType<DbConnection["subscriptionBuilder"]>["subscribe"]>;
type Client={conn:DbConnection;id:string;wire:Wire;extra?:Handle;matchId?:bigint;slot?:number;balanceIds?:string[];errors:string[]};
async function until(predicate:()=>boolean,label:string,timeout=30000){
 const start=performance.now();
 while(!predicate()){if(performance.now()-start>timeout)throw Error("Timeout: "+label);await sleep(25);}
}

it.skipIf(!reportDir||!order)("same-live-match "+profile+" subscription crossover "+order,async()=>{
 expect(["ABBA","BAAB"]).toContain(order);
 await publishIsolatedVariant("eight-seat");
 const all=[...readFileSync("src/network/spacetime-client.ts","utf8").matchAll(/"(SELECT \* FROM [a-z_]+)"/g)].map(m=>m[1]!);
 expect(new Set(all).size).toBe(20);
 expect(all).toHaveLength(20);
 for(const q of control)expect(all).toContain(q);
 const extra=all.filter(q=>!control.includes(q));
 expect(extra).toHaveLength(15);
 const NativeWS=globalThis.WebSocket;
 let connectingWire:Wire|undefined,closing=false;
 class CountingWS extends NativeWS{
   constructor(url:string|URL,protocols?:string|string[]){
     super(url,protocols);const wire=connectingWire;
     this.addEventListener("message",event=>{
       if(!wire)return;const data=event.data;
       wire.messages++;wire.bytes+=typeof data==="string"?Buffer.byteLength(data):
         data instanceof ArrayBuffer?data.byteLength:data instanceof Blob?data.size:0;
     });
   }
 }
 globalThis.WebSocket=CountingWS;
 const clients:Client[]=[],connections:DbConnection[]=[];
 const rows=(c:Client,name:string):any[]=>Array.from((c.conn.db as any)[name].iter());
 async function subscribe(c:Client,queries:string[]){
   let applied=false;
   const handle=c.conn.subscriptionBuilder().onApplied(()=>{applied=true;})
     .onError(()=>c.errors.push("subscription error")).subscribe(queries);
   await until(()=>applied||c.errors.length>0,"subscribe");
   expect(c.errors).toEqual([]);expect(handle.isActive()).toBe(true);
   return handle;
 }
 async function connect(){
   const wire={messages:0,bytes:0},errors:string[]=[];connectingWire=wire;
   let id="";
   const conn=DbConnection.builder().withUri(URL).withDatabaseName(DATABASE)
     .withCompression("gzip").onConnect((_,identity)=>{id=identity.toHexString();})
     .onConnectError((_,err)=>errors.push(String(err)))
     .onDisconnect((_,err)=>{if(!closing)errors.push("disconnect "+String(err));}).build();
   connections.push(conn);
   await until(()=>!!id||errors.length>0,"connect");
   expect(errors).toEqual([]);
   const c:Client={conn,id,wire,errors};clients.push(c);connectingWire=undefined;
   await subscribe(c,control);
   return c;
 }
 async function setFull(c:Client,full:boolean){
   if(full&&!c.extra)c.extra=await subscribe(c,extra);
   if(!full&&c.extra){
     const handle=c.extra;let ended=false;
     handle.unsubscribeThen(()=>{ended=true;});
     await until(()=>ended||c.errors.length>0,"unsubscribe");
     expect(c.errors).toEqual([]);expect(handle.isEnded()).toBe(true);c.extra=undefined;
   }
 }
 async function metrics(label:string){
   const res=await fetch(URL+"/v1/metrics",{signal:AbortSignal.timeout(5000)});
   if(!res.ok)throw Error("Metrics HTTP "+res.status);
   const body=await res.text();expect(body).toContain("# HELP");
   writeFileSync(reportDir+"/"+label+".prom",body);return body;
 }
 const scoped=(c:Client,full:boolean)=>{
   for(const q of all.filter(q=>q!=="SELECT * FROM public_lobbies")){
     const data=rows(c,accessor(q));
     if(c.matchId===undefined||(!full&&extra.includes(q)))expect(data,q).toHaveLength(0);
     else expect(data.every(row=>(q==="SELECT * FROM my_matches"?row.id:row.matchId)===c.matchId),q).toBe(true);
   }
   if(c.matchId===undefined)return;
   // Within-match privacy: own ledgers, hulls and structures must never
   // expose a teammate/opponent's private rows, even in the open battlefield.
   const membership=rows(c,"myMemberships");
   expect(membership).toHaveLength(1);
   expect(membership[0].slot).toBe(c.slot);
   const ledger=rows(c,"myFactionStates");
   expect(ledger).toHaveLength(1);
   expect(ledger[0].slot).toBe(c.slot);
   if(full){
     const ships=rows(c,"myShips"),structures=rows(c,"myStructures");
     for(const name of ["myShips","myStructures"])
       expect(rows(c,name).every(row=>row.ownerSlot===c.slot),name).toBe(true);
     const balances=rows(c,"myMaterialBalances");
     expect(balances.map(row=>row.kind).sort()).toEqual(["alloy","isotope","oil"]);
     // Material balances intentionally omit ownerSlot. Verify the distinct
     // identities observed before start remain stable across re-subscription.
     expect(balances.map(row=>String(row.id)).sort()).toEqual(c.balanceIds);
     const shipIds=new Set(ships.map(row=>row.id)),structureIds=new Set(structures.map(row=>row.id));
     expect(rows(c,"myShipRefits").every(row=>shipIds.has(row.shipId))).toBe(true);
     expect(rows(c,"myAttackOrders").every(row=>shipIds.has(row.shipId))).toBe(true);
     expect(rows(c,"myProductionJobs").every(row=>structureIds.has(row.yardId))).toBe(true);
     expect(rows(c,"myVisibleEnemies").every(row=>row.entityType==="ship"?
       !shipIds.has(row.entityId):!structureIds.has(row.entityId))).toBe(true);
   }
 };
 const state=(c:Client)=>{
   const m=rows(c,"myMatches").find(r=>r.id===c.matchId),f=rows(c,"myFactionStates")[0];
   return {matchId:String(c.matchId),phase:m?.phase,eliminated:f?.eliminated,
     gathered:String(f?.totalSalvageGathered??0),
     visibleShips:c.extra?rows(c,"myGeminiShips").length:null,
     visibleStructures:c.extra?rows(c,"myGeminiStructures").length:null};
 };
 // Test driver only: use the public battlefield and the same pure
 // navigation geometry to choose plausible nearby move destinations.
 // All commands still travel through ordinary authenticated SDK reducers.
 const terrains=new Map<bigint,{mapCells:number;terrain:Uint8Array}>();
 function movementTarget(c:Client,ship:any,pulse:number){
   let world=terrains.get(c.matchId!);
   if(!world){
     const chunks=rows(c,"myGeminiWorldChunks"),mapCells=chunks[0]?.mapCells;
     if(!mapCells)return null;
     world={mapCells,terrain:decodeTerrainChunks(mapCells,chunks)};
     terrains.set(c.matchId!,world);
   }
   const env={...world,vessels:rows(c,"myGeminiShips").map(v=>({id:v.id,x:v.x,y:v.y,radius:v.radiusCells})),
     footprints:rows(c,"myGeminiStructures").filter(s=>s.channel==="surface")
       .map(s=>({x:s.gridX,y:s.gridY,width:s.width,height:s.height}))};
   const blocked=prepareNavigationBlocker(env,ship.radiusCells,ship.id);
   const offsets=[[3,0],[0,3],[-3,0],[0,-3],[3,3],[-3,3],[-3,-3],[3,-3]];
   for(let n=0;n<offsets.length;n++){
     const [dx,dy]=offsets[(pulse+n+(c.slot??0))%offsets.length]!;
     const target={x:Math.floor(ship.x)+.5+dx,y:Math.floor(ship.y)+.5+dy};
     if((findTerrainPath(world.terrain,world.mapCells,ship,target,{blocked})?.waypoints.length??0)>1)return target;
   }
   return null;
 }
 async function command(c:Client,player:number,pulse:number):Promise<CommandAttempt>{
   const own=state(c);
   if(own.phase!=="active")return {player,reason:"inactive-match"};
   if(own.eliminated)return {player,reason:"eliminated"};
   const ship=rows(c,"myShips").filter(s=>s.hp>0).sort((a,b)=>a.id<b.id?-1:1)[0];
   if(!ship)return {player,reason:"no-own-ship"};
   let kind=commandKinds[(pulse+player)%commandKinds.length]!;
   let invoke:()=>Promise<void>;
   if(kind==="move"){
     const target=movementTarget(c,ship,pulse);
     if(!target)return {player,reason:"no-route-preview"};
     invoke=()=>c.conn.reducers.issueShipOrder({shipId:ship.id,targetX:target.x,targetY:target.y});
   }else if(kind==="attack"){
     const targets=rows(c,"myVisibleEnemies").filter(t=>t.entityType==="ship"||t.entityType==="structure")
       .sort((a,b)=>Math.hypot(a.x-ship.x,a.y-ship.y)-Math.hypot(b.x-ship.x,b.y-ship.y));
     const target=targets[0];
     if(!target)return {player,reason:"no-target"};
     invoke=()=>c.conn.reducers.issueAttackOrder({shipId:ship.id,targetType:target.entityType,targetId:target.entityId});
   }else if(kind==="aim"){
     invoke=()=>c.conn.reducers.aimWeapon({sourceType:"ship",sourceId:ship.id,desiredAngleDeg:(ship.turretAngleDeg+90)%360});
   }else{
     invoke=()=>c.conn.reducers.stopShip({shipId:ship.id});
   }
   const start=performance.now();
   try{
     await invoke(); // SDK 2.14 resolves after ReducerResult, not socket send.
     return {player,kind,latencyMs:performance.now()-start,ok:true};
   }catch(err){
     return {player,kind,latencyMs:performance.now()-start,ok:false,error:String(err).slice(0,250)};
   }
 }
 const windows:any[]=[];
 try{
   for(let i=0;i<PARTICIPANTS+1;i++)await connect();
   const participants=clients.slice(0,PARTICIPANTS),outsider=clients.at(-1)!;
   const groups=Array.from({length:MATCHES},(_,i)=>participants.slice(i*HUMANS,(i+1)*HUMANS));
   const hosts=groups.map(g=>g[0]!);
   const hostSet=new Set(hosts);
   const toggled=active?[]:fanout?participants.filter(c=>!hostSet.has(c)):hosts;
   const wantsFull=(c:Client,full:boolean)=>active||full||(fanout&&hostSet.has(c));
   expect(new Set(clients.map(c=>c.id)).size).toBe(PARTICIPANTS+1);
   for(const group of groups){
     const c=group[0]!;
     await c.conn.reducers.createMatch({maxSlots:8});
     await until(()=>rows(c,"myMemberships").length===1,"membership");
     c.matchId=rows(c,"myMemberships")[0].matchId;c.slot=rows(c,"myMemberships")[0].slot;
     for(const guest of group.slice(1)){
       await guest.conn.reducers.joinMatch({matchId:c.matchId!});
       await until(()=>rows(guest,"myMemberships").length===1,"guest membership");
       const member=rows(guest,"myMemberships")[0];
       guest.matchId=member.matchId;guest.slot=member.slot;
       expect(guest.matchId).toBe(c.matchId);
     }
     expect(group.map(p=>p.slot)).toEqual(Array.from({length:HUMANS},(_,i)=>i));
     for(const difficulty of roster)await c.conn.reducers.addBot({matchId:c.matchId!,difficulty});
   }
   expect(new Set(hosts.map(c=>c.matchId)).size).toBe(MATCHES);
   // Warm all clients with production subscriptions. The outsider retains
   // full subscriptions in both arms; every scoped row must remain absent.
   await Promise.all(clients.map(c=>setFull(c,true)));
   for(const c of participants){
     const balances=rows(c,"myMaterialBalances");
     expect(balances.map(row=>row.kind).sort()).toEqual(["alloy","isotope","oil"]);
     c.balanceIds=balances.map(row=>String(row.id)).sort();
     expect(rows(c,"myShips")).toHaveLength(1);
     expect(rows(c,"myStructures").length).toBeGreaterThan(0);
     scoped(c,true);
   }
   expect(new Set(participants.flatMap(c=>c.balanceIds!)).size).toBe(PARTICIPANTS*3);
   await Promise.all(hosts.map(c=>c.conn.reducers.startMatch({matchId:c.matchId!})));
   for(const c of participants){
     await until(()=>rows(c,"myGeminiShips").length>=8,"initial battlefield");
     expect(rows(c,"myFactionStates")).toHaveLength(1);
     scoped(c,true);
   }
   scoped(outsider,true);
   // Explicit coverage before any warmup/idle-arm attrition. Every real
   // player must successfully command their own initial hull. Keep these
   // calls OUT of both measured arms; don't count them as stress traffic.
   const preflight:CommandSample[]=active?await Promise.all(participants.map(async(c,player)=>{
     const own=rows(c,"myShips").find(s=>s.hp>0);
     expect(own,"initial owned hull for player "+player).toBeDefined();
     const start=performance.now();
     try{
       await c.conn.reducers.stopShip({shipId:own.id});
       return {player,kind:"stop" as const,latencyMs:performance.now()-start,ok:true};
     }catch(err){
       return {player,kind:"stop" as const,latencyMs:performance.now()-start,ok:false,error:String(err).slice(0,250)};
     }
   })):[];
   if(active){
     writeFileSync(reportDir+"/command-preflight.json",JSON.stringify(preflight,null,2)+"\n");
     console.log("RUNTIME_COMMAND_PREFLIGHT "+JSON.stringify(latencySummary(preflight)));
     expect(latencySummary(preflight).acceptedPlayers,"all real identities must command before warmup").toBe(PARTICIPANTS);
   }
   await sleep(WARMUP_MS);
   for(const [index,arm] of [...order!].entries()){
     const full=arm==="A";
     const transitionStart=performance.now();
     await Promise.all(toggled.map(c=>setFull(c,full)));
     const transitionMs=performance.now()-transitionStart;
     // Subscription snapshots and unsubscribe removals are excluded from the
     // measured steady-state window. Transition duration is reported separately.
     await sleep(SETTLE_MS);
     for(const c of participants)scoped(c,wantsFull(c,full));
     scoped(outsider,true);
     const before=await metrics("window-"+index+"-before");
     const initial=participants.map(state),wireBefore=clients.map(c=>({...c.wire}));
     const start=performance.now();
     const commands:CommandSample[]=[];
     const skips:CommandSkip[]=[];
     let pulses=0;
     if(active&&full){
       // At most one outstanding command per participant per pulse, no retries
       // or catch-up bursts. Simultaneous users are intentional stress traffic.
       for(let pulse=0;pulse<Math.floor(WINDOW_MS/COMMAND_INTERVAL_MS);pulse++){
         await sleep(Math.max(0,start+pulse*COMMAND_INTERVAL_MS-performance.now()));
         if(performance.now()-start>=WINDOW_MS)break;
         const batch=await Promise.all(participants.map((c,i)=>command(c,i,pulse+index*10)));
         pulses++;
         for(const sample of batch){if("reason" in sample)skips.push(sample);else commands.push(sample);}
         // Don't issue a catch-up burst if server service exceeded the interval.
         pulse=Math.max(pulse,Math.floor((performance.now()-start)/COMMAND_INTERVAL_MS)-1);
       }
       await sleep(Math.max(0,start+WINDOW_MS-performance.now()));
     }else await sleep(WINDOW_MS);
     const after=await metrics("window-"+index+"-after");
     const durationMs=performance.now()-start;
     const final=participants.map(state);
     for(const c of participants)scoped(c,wantsFull(c,full));
     scoped(outsider,true);
     for(const c of clients)expect(c.errors).toEqual([]);
     const histograms=summarizeRuntimeHistograms(before,after);
     const wire=clients.map((c,i)=>({role:c===outsider?"outsider":hostSet.has(c)?"host":"guest",
       full:c.extra!==undefined,matchId:c.matchId?.toString(),
       bytes:c.wire.bytes-wireBefore[i]!.bytes,messages:c.wire.messages-wireBefore[i]!.messages}));
     const usable=initial.every(s=>s.phase==="active")&&final.every(s=>s.phase==="active");
     const quality=usable?assessBusyLoad(histograms,MATCHES,durationMs):null;
     const reducer=histograms.filter(h=>h.family==="spacetime_reducer_plus_query_duration_sec");
     const count=reducer.reduce((n,h)=>n+h.count,0),totalMs=reducer.reduce((n,h)=>n+h.count*h.meanMs,0);
     expect(count).toBeGreaterThan(0);
     const playerWire=wire.filter(c=>c.role!=="outsider");
     const fullWire=playerWire.filter(c=>c.full);
     const totalBytes=playerWire.reduce((n,c)=>n+c.bytes,0),seconds=durationMs/1000;
     const expectedFull=active||full?PARTICIPANTS:fanout?MATCHES:0;
     expect(fullWire).toHaveLength(expectedFull);
     const window={index,arm:full?"full":"control",fullPlayers:fullWire.length,transitionMs,durationMs,usable,
       initial,final,quality,histograms,wire,commands,skips,skipped:skips.length,
       skipReasons:Object.fromEntries([...new Set(skips.map(s=>s.reason))].map(reason=>[reason,skips.filter(s=>s.reason===reason).length])),
       pulses,commandSummary:latencySummary(commands),reducerCount:count,reducerPlusQueryMs:totalMs,
       reducerPlusQueryMeanMs:totalMs/count,
       meanHostBytesPerSecond:playerWire.filter(c=>c.role==="host").reduce((n,c)=>n+c.bytes,0)/MATCHES/seconds,
       meanFullPlayerBytesPerSecond:fullWire.length?fullWire.reduce((n,c)=>n+c.bytes,0)/fullWire.length/seconds:null,
       totalPlayerBytesPerSecond:totalBytes/seconds,meanMatchBytesPerSecond:totalBytes/MATCHES/seconds};
     windows.push(window);
     writeFileSync(reportDir+"/crossover.json",JSON.stringify({profile,order,matches:MATCHES,humansPerMatch:HUMANS,botsPerMatch:roster.length,windows},null,2)+"\n");
     console.log("RUNTIME_SUBSCRIPTION_WINDOW "+JSON.stringify({profile,order,...window,initial:undefined,final:undefined,wire:undefined,commands:undefined,skips:undefined}));
   }
   const aggregate=(arm:string)=>{
     const valid=windows.filter(w=>w.arm===arm&&w.usable);
     const byReducer:Record<string,{count:number;totalMs:number;meanMs:number}>={};
     for(const w of valid)for(const h of w.histograms.filter((h:any)=>h.family==="spacetime_reducer_plus_query_duration_sec")){
       const row=byReducer[h.name]??={count:0,totalMs:0,meanMs:0};
       row.count+=h.count;row.totalMs+=h.count*h.meanMs;row.meanMs=row.totalMs/row.count;
     }
     const average=(field:string)=>{
       const values=valid.map(w=>w[field]).filter(v=>typeof v==="number");
       return values.length?values.reduce((n,v)=>n+v,0)/values.length:null;
     };
     return {windows:valid.length,byReducer,commandSummary:latencySummary(valid.flatMap(w=>w.commands)),
       skipped:valid.reduce((n,w)=>n+w.skipped,0),pulses:valid.reduce((n,w)=>n+w.pulses,0),
       skipReasons:Object.fromEntries([...new Set(valid.flatMap(w=>w.skips.map((s:CommandSkip)=>s.reason)))].map(reason=>[reason,valid.reduce((n,w)=>n+w.skips.filter((s:CommandSkip)=>s.reason===reason).length,0)])),
       meanHostBytesPerSecond:average("meanHostBytesPerSecond"),
       meanFullPlayerBytesPerSecond:average("meanFullPlayerBytesPerSecond"),
       totalPlayerBytesPerSecond:average("totalPlayerBytesPerSecond"),
       meanMatchBytesPerSecond:average("meanMatchBytesPerSecond")};
   };
   const result={profile,order,matches:MATCHES,humansPerMatch:HUMANS,botsPerMatch:roster.length,
     preflight:latencySummary(preflight),full:aggregate("full"),control:aggregate("control")};
   writeFileSync(reportDir+"/crossover-summary.json",JSON.stringify(result,null,2)+"\n");
   console.log("RUNTIME_SUBSCRIPTION "+JSON.stringify(result));
   expect(result.full.windows,"full active-cohort windows").toBe(2);
   expect(result.control.windows,"control active-cohort windows").toBe(2);
   if(active){
     const accepted=result.full.commandSummary;
     expect(result.control.commandSummary.attempted,"idle arm must issue zero commands").toBe(0);
     // Attrition is gameplay, not rejected authentication. All identities
     // already passed preflight; measured participation is reported as-is.
     // A minimum 80% of original players must still contribute accepted
     // stress commands, so the active arm cannot silently become idle.
     expect(accepted.acceptedPlayers,"minimum active-window player coverage").toBeGreaterThanOrEqual(Math.ceil(PARTICIPANTS*.8));
     expect(accepted.accepted).toBeGreaterThanOrEqual(PARTICIPANTS*4);
     for(const kind of commandKinds)expect(accepted.byKind[kind].accepted,kind).toBeGreaterThan(0);
     expect(accepted.rejected/accepted.attempted,"provisional rejection budget incl. stale targets").toBeLessThanOrEqual(.2);
     // Latency and busy cadence are reported, not silently converted to SLA.
   }
 }finally{
   closing=true;for(const conn of connections)conn.disconnect();globalThis.WebSocket=NativeWS;
 }
},240000);
