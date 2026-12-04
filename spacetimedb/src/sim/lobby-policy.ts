/** Initial launch policy; tune using lobby activity and resource measurements. */
export const LOBBY_RULES = {
  idleTimeoutMs: 15 * 60 * 1000,
} as const;

export function lobbyExpiryDeadlineUs(nowUs: bigint): bigint {
  return nowUs + BigInt(LOBBY_RULES.idleTimeoutMs) * 1000n;
}
