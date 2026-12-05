import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";

// Fixed local endpoint and fresh database names. Never republish or clear an
// existing database, mutate release policy, or add production test APIs.
const host = "http://127.0.0.1:33017";
export const eightSeatDatabase = "sea-siege-runtime-eight-ci";
export const retentionCanaryDatabase = "sea-siege-retention-canary-ci";
export const leaderboardProbeDatabase = "sea-siege-leaderboard-probe-ci";
export const rankedProbeDatabase = "sea-siege-ranked-probe-ci";
const cli = () => {
  const path = process.env.RUNTIME_CLI;
  if (!path || !process.env.SEA_SIEGE_RUNTIME_REPORT_DIR) throw Error("Locked isolated runtime CLI required");
  return path;
};

export async function publishIsolatedVariant(variant: "eight-seat" | "retention-canary" | "leaderboard-probe" | "ranked-probe") {
  const db = variant === "eight-seat" ? eightSeatDatabase : variant === "retention-canary" ? retentionCanaryDatabase : variant === "ranked-probe" ? rankedProbeDatabase : leaderboardProbeDatabase;
  const health = await fetch(host + "/v1/health", { signal: AbortSignal.timeout(5000) });
  if (!health.ok || (await health.json()).version !== "2.14.0") throw Error("Expected locked local standalone");
  const existing = await fetch(host + "/v1/database/" + db + "/identity", {signal:AbortSignal.timeout(5000)});
  if (existing.ok || existing.status !== 404) throw Error("Refusing to publish into existing or ambiguous test database: "+db);
  const root = resolve("spacetimedb");
  const temp = mkdtempSync(join(root, ".isolated-ci-"));
  const replace = (path:string, from:string, to:string) => {
    const file=join(temp,path), source=readFileSync(file,"utf8");
    if(source.split(from).length!==2)throw Error("Unexpected policy source "+path);
    writeFileSync(file,source.replace(from,to));
  };
  try {
    for(const path of ["src","package.json","package-lock.json","tsconfig.json"])
      cpSync(join(root,path),join(temp,path),{recursive:true});
    symlinkSync(join(root,"node_modules"),join(temp,"node_modules"),"junction");
    if(variant==="eight-seat") {
      replace("src/sim/capacity-policy.ts","publicMaxSlots: 4,","publicMaxSlots: 8,");
      // Existing 10/20 stress profiles measure overload, not admission.
      replace("src/sim/admission-policy.ts","maxActiveMatches: 5,","maxActiveMatches: 32,");
      replace("src/sim/admission-policy.ts","maxOpenLobbies: 20,","maxOpenLobbies: 64,");
      replace("src/sim/admission-policy.ts","maxCreatesPerUtcHour: 30,","maxCreatesPerUtcHour: 128,");
      replace("src/sim/admission-policy.ts","maxStartsPerUtcDay: 20,","maxStartsPerUtcDay: 128,");
    } else if(variant==="retention-canary") {
      replace("src/sim/retention-policy.ts","diagnosticGraceMs: 24 * 60 * 60 * 1000,","diagnosticGraceMs: 8000,");
      replace("src/sim/match-outcome.ts","durationMs: 12 * 60 * 1000,","durationMs: 10000,");
    } else if(variant==="ranked-probe"){
      // This variant is temporary and fixed-local only. Its existing
      // matchmaking reducer accepts ranked for test identities only.
      // Never alter checked-in release bindings or source.
      replace("src/sim/match-outcome.ts","durationMs: 12 * 60 * 1000,","durationMs: 10000,");
      replace("src/sim/retention-policy.ts","diagnosticGraceMs: 24 * 60 * 60 * 1000,","diagnosticGraceMs: 1000,");
      replace("src/sim/matchmaking-policy.ts","ticketTtlMs: 5 * 60 * 1000,","ticketTtlMs: 6000,");
      replace("src/ranked-rating-evidence.ts","leaseUs: 30_000_000n,","leaseUs: 6_000_000n,");
      const fixture=readFileSync(resolve("tests/fixtures/ranked-runtime-probe.ts.txt"),"utf8");
      writeFileSync(join(temp,"src/ranked-runtime-probe.ts"),fixture);
      replace("src/matchmaking.ts",'const validated = validateMatchmakingRequest(mode, minSlots, maxSlots);',
        'if(mode==="ranked"){enrollRankedProbe(ctx,{minSlots,maxSlots});return;}\n    const validated = validateMatchmakingRequest(mode, minSlots, maxSlots);');
      const matchmaker=join(temp,"src/matchmaking.ts");
      writeFileSync(matchmaker,'import { enrollRankedProbe } from "./ranked-runtime-probe.ts";\n'+readFileSync(matchmaker,"utf8"));
      // Fail after real ledger/snapshot/lock writes on first attempt. The
      // real Standalone transaction must roll back before the watchdog retries.
      replace("src/ranked-runtime.ts",'const outcome=settleRankedCandidate(ctx,timer.matchId,timer.generation);',
        'const outcome=settleRankedCandidate(ctx,timer.matchId,timer.generation);\n  if(timer.generation===1&&outcome.kind==="settled")throw Error("RANKED_PROBE_FORCED_ROLLBACK");');
    } else {
      // One-shot initialization test in this fresh throwaway module ONLY.
      // No fixture reducer or data is added to release module/bindings.
      const probe=readFileSync(resolve("tests/fixtures/leaderboard-index-probe.ts.txt"),"utf8");
      writeFileSync(join(temp,"src/index.ts"),readFileSync(join(temp,"src/index.ts"),"utf8")+"\n"+probe);
    }
    execFileSync(cli(),["publish","--no-config","--server",host,"--module-path",temp,"--yes=skip-login",db],
      {timeout:60000,stdio:["ignore","pipe","pipe"]});
  } finally {
    rmSync(temp,{recursive:true,force:true});
  }
}

/** Local publisher SQL, no token extraction or public diagnostic endpoint. */
export function canarySql(query:string, database:typeof retentionCanaryDatabase | typeof leaderboardProbeDatabase | typeof rankedProbeDatabase | "sea-siege-runtime-ci"=retentionCanaryDatabase):unknown[][] {
  const raw=execFileSync(cli(),["sql","--no-config","--server",host,"--format","json",database,query],
    {encoding:"utf8",timeout:10000,stdio:["ignore","pipe","pipe"]});
  const result=JSON.parse(raw) as Array<{rows:unknown[]}>;
  if(!Array.isArray(result)||result.some(x=>!Array.isArray(x.rows)))throw Error("Unexpected SQL response");
  return result.map(x=>x.rows);
}
