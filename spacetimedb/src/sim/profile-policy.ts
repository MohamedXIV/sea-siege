/** First profile slice: stable case-insensitive ASCII handles. Display names,
 * Unicode identifiers, rename/recovery, cosmetics and moderation are deferred. */
export const PROFILE_RULES = {
  minHandleLength: 3,
  maxHandleLength: 20,
  reservedPrefixes: ["admin", "moderator", "support", "system", "seasiege", "sea_siege", "bot_"],
  reservedHandles: ["bot", "null", "undefined", "anonymous"],
} as const;

export const PROFILE_ABUSE_LIMITS = {
  maxRegisteredAccounts: 10_000,
  maxRegistrationsPerUtcHour: 30,
  maxRegistrationsPerUtcDay: 120,
  maxLookupsPerUtcHour: 300,
  maxAccountLookupsPerUtcHour: 30,
} as const;

export function hasReachedAccountCapacity(
  accountCount: bigint,
  maxRegisteredAccounts: number = PROFILE_ABUSE_LIMITS.maxRegisteredAccounts,
): boolean {
  return accountCount >= BigInt(maxRegisteredAccounts);
}

export function normalizePlayerHandle(input: string): string | null {
  // Reject, rather than trim, whitespace and non-ASCII lookalikes.
  if (input.length < PROFILE_RULES.minHandleLength || input.length > PROFILE_RULES.maxHandleLength ||
      !/^[A-Za-z]/.test(input) || /[^A-Za-z0-9_]/.test(input)) return null;
  const handle = input.toLowerCase();
  if (PROFILE_RULES.reservedPrefixes.some(prefix => handle.startsWith(prefix)) ||
      PROFILE_RULES.reservedHandles.some(name => handle === name)) return null;
  return handle;
}
