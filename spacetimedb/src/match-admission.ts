import type { Identity } from "spacetimedb";
import { SenderError, type ReducerCtx } from "spacetimedb/server";
import type spacetimedb from "./schema.ts";
import { ADMISSION_RULES, ADMISSION_WINDOWS, utcWindowStart } from "./sim/admission-policy.ts";

type Ctx = ReducerCtx<typeof spacetimedb.schemaType>;

export const ADMISSION_CONTROL_ID = 0;

export type AdmissionControlCtx = {
  db: {
    admissionControl: {
      id: { find(id: number): { paused: boolean } | null | undefined };
    };
  };
};

export type AdmissionWindowCtx = {
  timestamp: { microsSinceUnixEpoch: bigint };
  db: {
    admissionWindow: {
      key: {
        find(key: string): { key: string; windowStartUs: bigint; accepted: number } | null | undefined;
        update(row: { key: string; windowStartUs: bigint; accepted: number }): unknown;
      };
      insert(row: { key: string; windowStartUs: bigint; accepted: number }): unknown;
    };
  };
};

/** Absent row preserves existing deployments; operator inserts singleton
 * before public access and changes it only via authenticated owner SQL. */
export function isAdmissionPaused(ctx: AdmissionControlCtx): boolean {
  return Boolean(ctx.db.admissionControl.id.find(ADMISSION_CONTROL_ID)?.paused);
}

export function requireAdmissionOpen(
  ctx: AdmissionControlCtx,
  message = "New match admission is temporarily paused; try again later",
): void {
  if (isAdmissionPaused(ctx)) throw new SenderError(message);
}

function requirePhaseCapacity(ctx: Ctx, phase: "lobby" | "active", globalLimit: number, hostLimit: number): void {
  let total = 0, hosted = 0;
  // Existing phase index, short circuit at either limit. Historic rows never
  // participate. No drift-prone counters or scans inside simulation ticks.
  for (const match of ctx.db.match.phase.filter(phase)) {
    total++;
    if (match.host.isEqual(ctx.sender)) hosted++;
    if (total >= globalLimit)
      throw new SenderError(phase === "lobby" ? "Lobby capacity reached; try again later" : "Active match capacity reached; try again later");
    if (hosted >= hostLimit)
      throw new SenderError(phase === "lobby" ? "Your hosted lobby limit is reached" : "Your hosted active match limit is reached");
  }
}

export function consumeAdmissionWindow(
  ctx: AdmissionWindowCtx,
  key: string,
  durationUs: bigint,
  limit: number,
  message: string,
): void {
  const windowStartUs = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, durationUs);
  const old = ctx.db.admissionWindow.key.find(key);
  if (old && old.windowStartUs > windowStartUs) throw new Error("Admission clock moved backwards");
  const accepted = old?.windowStartUs === windowStartUs ? old.accepted : 0;
  if (accepted >= limit) throw new SenderError(message);
  const next = { key, windowStartUs, accepted: accepted + 1 };
  if (old) ctx.db.admissionWindow.key.update(next);
  else ctx.db.admissionWindow.insert(next);
}

function canConsumeAdmissionWindow(
  ctx: AdmissionWindowCtx,
  key: string,
  durationUs: bigint,
  limit: number,
): boolean {
  const windowStartUs = utcWindowStart(ctx.timestamp.microsSinceUnixEpoch, durationUs);
  const old = ctx.db.admissionWindow.key.find(key);
  if (old && old.windowStartUs > windowStartUs) throw new Error("Admission clock moved backwards");
  const accepted = old?.windowStartUs === windowStartUs ? old.accepted : 0;
  return accepted < limit;
}

/** Non-throwing admission check + atomic consumption for matchmade lobby allocation.
 * Pre-checks pause, global/host lobby caps, and global/host hourly create windows
 * BEFORE mutating any counters so tickets remain queued cleanly if capacity is full. */
export function tryAdmitMatchmakingLobby(ctx: Ctx, hostIdentity: Identity): boolean {
  if (isAdmissionPaused(ctx)) return false;
  let total = 0, hosted = 0;
  for (const match of ctx.db.match.phase.filter("lobby")) {
    total++;
    if (match.host.isEqual(hostIdentity)) hosted++;
    if (total >= ADMISSION_RULES.maxOpenLobbies || hosted >= ADMISSION_RULES.maxHostedLobbies) {
      return false;
    }
  }
  const hostKey = "host:create:" + hostIdentity.toHexString();
  if (!canConsumeAdmissionWindow(ctx, "global:create", ADMISSION_WINDOWS.hourUs, ADMISSION_RULES.maxCreatesPerUtcHour)) {
    return false;
  }
  if (!canConsumeAdmissionWindow(ctx, hostKey, ADMISSION_WINDOWS.hourUs, ADMISSION_RULES.maxHostCreatesPerUtcHour)) {
    return false;
  }
  consumeAdmissionWindow(ctx, "global:create", ADMISSION_WINDOWS.hourUs, ADMISSION_RULES.maxCreatesPerUtcHour,
    "Lobby creation rate limit reached; try again later");
  consumeAdmissionWindow(ctx, hostKey, ADMISSION_WINDOWS.hourUs, ADMISSION_RULES.maxHostCreatesPerUtcHour,
    "Your lobby creation rate limit is reached");
  return true;
}

/** Same transaction as authoritative creation. Failure rolls back counters and
 * world writes. Global quota first bounds creation of per-identity rows. */
export function admitLobbyCreation(ctx: Ctx): void {
  requireAdmissionOpen(ctx);
  requirePhaseCapacity(ctx, "lobby", ADMISSION_RULES.maxOpenLobbies, ADMISSION_RULES.maxHostedLobbies);
  consumeAdmissionWindow(ctx, "global:create", ADMISSION_WINDOWS.hourUs, ADMISSION_RULES.maxCreatesPerUtcHour,
    "Lobby creation rate limit reached; try again later");
  consumeAdmissionWindow(ctx, "host:create:" + ctx.sender.toHexString(), ADMISSION_WINDOWS.hourUs,
    ADMISSION_RULES.maxHostCreatesPerUtcHour, "Your lobby creation rate limit is reached");
}

/** Called after existing host, roster and deadline checks, before any timer
 * or phase changes. A denied start leaves the lobby available for retry. */
export function admitMatchStart(ctx: Ctx): void {
  requireAdmissionOpen(ctx);
  requirePhaseCapacity(ctx, "active", ADMISSION_RULES.maxActiveMatches, ADMISSION_RULES.maxHostedActiveMatches);
  consumeAdmissionWindow(ctx, "global:start", ADMISSION_WINDOWS.dayUs, ADMISSION_RULES.maxStartsPerUtcDay,
    "Daily match start limit reached; try again tomorrow (UTC)");
}
