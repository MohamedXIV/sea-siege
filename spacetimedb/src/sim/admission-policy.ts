/** Conservative initial launch guardrails, not measured Maincloud capacity.
 * UTC fixed windows bound accepted expensive transitions, not all requests.
 * Change only via reviewed release configuration after cloud metering. */
export const ADMISSION_RULES = {
  maxActiveMatches: 5,
  maxOpenLobbies: 20,
  maxHostedLobbies: 3,
  maxHostedActiveMatches: 2,
  maxCreatesPerUtcHour: 30,
  maxHostCreatesPerUtcHour: 6,
  maxStartsPerUtcDay: 20,
} as const;

export const ADMISSION_WINDOWS = {
  hourUs: 60n * 60n * 1_000_000n,
  dayUs: 24n * 60n * 60n * 1_000_000n,
} as const;

export function utcWindowStart(nowUs: bigint, durationUs: bigint): bigint {
  if (nowUs < 0n || durationUs <= 0n) throw new RangeError("Invalid admission window");
  return nowUs - nowUs % durationUs;
}
