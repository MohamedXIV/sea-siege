import { SenderError, t, type ReducerCtx } from "spacetimedb/server";
import spacetimedb from "./schema.ts";
import { socialContactAllowed } from "./social-access.ts";
import { ADMISSION_WINDOWS } from "./sim/admission-policy.ts";
import {
  hasReachedAccountCapacity,
  normalizePlayerHandle,
  PROFILE_ABUSE_LIMITS,
} from "./sim/profile-policy.ts";
import { consumeAdmissionWindow, requireAdmissionOpen } from "./match-admission.ts";

type ProfileReducerCtx = ReducerCtx<typeof spacetimedb.schemaType>;

export type ProfileRegistrationLimits = {
  maxRegisteredAccounts: number;
  maxRegistrationsPerUtcHour: number;
  maxRegistrationsPerUtcDay: number;
};

/** Internal helper so tests can exercise the exact registration flow against
 * smaller capacity boundaries without exporting a test-only reducer. */
export function registerPlayerProfileWithLimits(
  ctx: ProfileReducerCtx,
  requested: string,
  limits: ProfileRegistrationLimits = PROFILE_ABUSE_LIMITS,
): void {
  if (ctx.senderAuth.isInternal) throw new SenderError("Player identity required");
  const handle = normalizePlayerHandle(requested);
  if (handle === null) throw new SenderError("Invalid player handle");
  const existing = ctx.db.playerAccount.identity.find(ctx.sender);
  if (existing) {
    const profile = ctx.db.playerProfile.accountId.find(existing.id);
    if (!profile) throw new Error("Missing account profile");
    if (profile.handle !== handle) throw new SenderError("Player handle is already registered");
    return;
  }
  requireAdmissionOpen(ctx);
  if (ctx.db.playerProfile.handle.find(handle)) throw new SenderError("Player handle unavailable");
  if (hasReachedAccountCapacity(ctx.db.playerAccount.count(), limits.maxRegisteredAccounts)) {
    throw new SenderError("Player registration capacity reached; try again later");
  }
  consumeAdmissionWindow(
    ctx,
    "global:profile_register:hour",
    ADMISSION_WINDOWS.hourUs,
    limits.maxRegistrationsPerUtcHour,
    "Player registration rate limit reached; try again later",
  );
  consumeAdmissionWindow(
    ctx,
    "global:profile_register:day",
    ADMISSION_WINDOWS.dayUs,
    limits.maxRegistrationsPerUtcDay,
    "Player registration rate limit reached; try again later",
  );
  const account = ctx.db.playerAccount.insert({ id: 0n, identity: ctx.sender, createdAt: ctx.timestamp });
  ctx.db.playerProfile.insert({ accountId: account.id, handle });
}

/** Explicit opt-in; stable caller identity, not a caller-supplied ID or token.
 * Existing guest gameplay remains valid; never register bots on their behalf.
 * Same identity and handle is idempotent, other handle is not a rename API. */
export const registerPlayerProfile = spacetimedb.reducer(
  { handle: t.string() },
  (ctx, { handle: requested }) => {
    registerPlayerProfileWithLimits(ctx, requested, PROFILE_ABUSE_LIMITS);
  },
);

const ownAccountRow = t.row("OwnPlayerAccount", {
  accountId: t.u64().primaryKey(),
  handle: t.string(),
  createdAt: t.timestamp(),
});

/** Caller-only account snapshot, at most one indexed row from each table. */
export const myPlayerAccount = spacetimedb.view(
  { name: "my_player_account", public: true },
  t.array(ownAccountRow),
  ctx => {
    const account = ctx.db.playerAccount.identity.find(ctx.sender);
    if (!account) return [];
    const profile = ctx.db.playerProfile.accountId.find(account.id);
    if (!profile) return [];
    return [{ accountId: account.id, handle: profile.handle, createdAt: account.createdAt }];
  },
);

const publicProfile = t.object("PublicPlayerProfile", {
  accountId: t.u64(),
  handle: t.string(),
});

/** Explicit point lookup only, registered callers, no global profile
 * subscription, prefix enumeration or private identity/timestamp exposure. */
export const lookupPlayerProfile = spacetimedb.procedure(
  { handle: t.string() },
  t.array(publicProfile),
  (ctx, { handle: requested }) => {
    const handle = normalizePlayerHandle(requested);
    if (handle === null) return [];
    return ctx.withTx(tx => {
      if (tx.senderAuth.isInternal) return [];
      const account = tx.db.playerAccount.identity.find(tx.sender);
      if (!account) return [];
      requireAdmissionOpen(tx, "Profile lookup is temporarily paused; try again later");
      consumeAdmissionWindow(
        tx,
        "global:profile_lookup:hour",
        ADMISSION_WINDOWS.hourUs,
        PROFILE_ABUSE_LIMITS.maxLookupsPerUtcHour,
        "Profile lookup rate limit reached; try again later",
      );
      consumeAdmissionWindow(
        tx,
        `account:profile_lookup:${account.id}`,
        ADMISSION_WINDOWS.hourUs,
        PROFILE_ABUSE_LIMITS.maxAccountLookupsPerUtcHour,
        "Profile lookup rate limit reached; try again later",
      );
      const row = tx.db.playerProfile.handle.find(handle);
      return row && socialContactAllowed(tx,account.id,row.accountId) ? [{ accountId: row.accountId, handle: row.handle }] : [];
    });
  },
);
