import { expect,it } from "vitest";
import { readFileSync,writeFileSync } from "node:fs";
import { DbConnection } from "../src/module_bindings";
import { summarizeRuntimeHistograms } from "../scripts/runtime-histograms.mjs";
import { assessBusyLoad } from "../scripts/runtime-load-quality.mjs";

const reportDir=process.env.SEA_SIEGE_RUNTIME_REPORT_DIR;
const order=process.env.SEA_SIEGE_SUBSCRIPTION_ORDER;
const URL="http://127.0.0.1:33017",DATABASE="sea-siege-runtime-ci";
const profile=process.env.SEA_SIEGE_SUBSCRIPTION_PROFILE??"single";
if(!["single","fanout"].includes(profile))throw Error("Unknown subscription profile "+profile);
const fanout=profile==="fanout";
const MATCHES=fanout?5:10,HUMANS=fanout?4:1,PARTICIPANTS=MATCHES*HUMANS;
const WINDOW_MS=12000,SETTLE_MS=2500,WARMUP_MS=20000;
const roster=fanout?["hard","normal","easy","hard"]:["hard","normal","easy","hard","normal","easy","hard"];
const sleep=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
const control=["SELECT * FROM match","SELECT * FROM my_memberships","SELECT * FROM my_faction_states"];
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
 const all=[...readFileSync("src/network/spacetime-client.ts","utf8").matchAll(/"(SELECT \* FROM [a-z_]+)"/g)].map(m=>m[1]!);
 expect(new Set(all).size).toBe(18);
 expect(all).toHaveLength(18);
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
   for(const q of all.filter(q=>q!=="SELECT * FROM match")){
     const data=rows(c,accessor(q));
     if(c.matchId===undefined||(!full&&extra.includes(q)))expect(data,q).toHaveLength(0);
     else expect(data.every(row=>row.matchId===c.matchId),q).toBe(true);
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
   const m=rows(c,"match").find(r=>r.id===c.matchId),f=rows(c,"myFactionStates")[0];
   return {matchId:String(c.matchId),phase:m?.phase,eliminated:f?.eliminated,
     gathered:String(f?.totalSalvageGathered??0),
     visibleShips:c.extra?rows(c,"myGeminiShips").length:null,
     visibleStructures:c.extra?rows(c,"myGeminiStructures").length:null};
 };
 const windows:any[]=[];
 try{
   for(let i=0;i<PARTICIPANTS+1;i++)await connect();
   const participants=clients.slice(0,PARTICIPANTS),outsider=clients.at(-1)!;
   const groups=Array.from({length:MATCHES},(_,i)=>participants.slice(i*HUMANS,(i+1)*HUMANS));
   const hosts=groups.map(g=>g[0]!);
   const hostSet=new Set(hosts);
   const toggled=fanout?participants.filter(c=>!hostSet.has(c)):hosts;
   const wantsFull=(c:Client,full:boolean)=>full||(fanout&&hostSet.has(c));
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
     await sleep(WINDOW_MS);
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
     const expectedFull=full?PARTICIPANTS:fanout?MATCHES:0;
     expect(fullWire).toHaveLength(expectedFull);
     const window={index,arm:full?"full":"control",fullPlayers:fullWire.length,transitionMs,durationMs,usable,
       initial,final,quality,histograms,wire,reducerCount:count,reducerPlusQueryMs:totalMs,
       reducerPlusQueryMeanMs:totalMs/count,
       meanHostBytesPerSecond:playerWire.filter(c=>c.role==="host").reduce((n,c)=>n+c.bytes,0)/MATCHES/seconds,
       meanFullPlayerBytesPerSecond:fullWire.length?fullWire.reduce((n,c)=>n+c.bytes,0)/fullWire.length/seconds:null,
       totalPlayerBytesPerSecond:totalBytes/seconds,meanMatchBytesPerSecond:totalBytes/MATCHES/seconds};
     windows.push(window);
     writeFileSync(reportDir+"/crossover.json",JSON.stringify({profile,order,matches:MATCHES,humansPerMatch:HUMANS,botsPerMatch:roster.length,windows},null,2)+"\n");
     console.log("RUNTIME_SUBSCRIPTION_WINDOW "+JSON.stringify({profile,order,...window,initial:undefined,final:undefined,wire:undefined}));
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
     return {windows:valid.length,byReducer,
       meanHostBytesPerSecond:average("meanHostBytesPerSecond"),
       meanFullPlayerBytesPerSecond:average("meanFullPlayerBytesPerSecond"),
       totalPlayerBytesPerSecond:average("totalPlayerBytesPerSecond"),
       meanMatchBytesPerSecond:average("meanMatchBytesPerSecond")};
   };
   const result={profile,order,matches:MATCHES,humansPerMatch:HUMANS,botsPerMatch:roster.length,
     full:aggregate("full"),control:aggregate("control")};
   writeFileSync(reportDir+"/crossover-summary.json",JSON.stringify(result,null,2)+"\n");
   console.log("RUNTIME_SUBSCRIPTION "+JSON.stringify(result));
   expect(result.full.windows,"full active-cohort windows").toBe(2);
   expect(result.control.windows,"control active-cohort windows").toBe(2);
 }finally{
   closing=true;for(const conn of connections)conn.disconnect();globalThis.WebSocket=NativeWS;
 }
},240000);
