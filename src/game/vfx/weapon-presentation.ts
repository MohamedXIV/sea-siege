/** Local pixel-art weapon geometry only. Never used by authoritative combat. */
export type WeaponPresentation = Readonly<{
  barrelLengthPx: number;
  recoilPx: number;
  recoveryMs: number;
  flashMs: number;
}>;

const PROFILES = {
  scout: { barrelLengthPx: 10, recoilPx: 2, recoveryMs: 120, flashMs: 105 },
  gunboat: { barrelLengthPx: 14, recoilPx: 3, recoveryMs: 170, flashMs: 130 },
  siege: { barrelLengthPx: 18, recoilPx: 5, recoveryMs: 260, flashMs: 175 },
  cannon: { barrelLengthPx: 19, recoilPx: 4, recoveryMs: 200, flashMs: 140 },
} as const satisfies Record<string, WeaponPresentation>;

export function weaponPresentation(kind: string): WeaponPresentation {
  switch (kind) {
    case "scout": return PROFILES.scout;
    case "gunboat": return PROFILES.gunboat;
    case "cannon": return PROFILES.cannon;
    default: return PROFILES.siege; // same silhouette fallback as the existing renderer
  }
}

/** +X is the forward axis of the actual pixel-art barrel. */
export function muzzlePoint(x: number, y: number, angle: number, profile: WeaponPresentation) {
  return {
    x: x + Math.cos(angle) * profile.barrelLengthPx,
    y: y + Math.sin(angle) * profile.barrelLengthPx,
  };
}

/** Immediate backwards kick, smoothly recovering to the fixed pivot. */
export function recoilDistance(profile: WeaponPresentation, ageMs: number): number {
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs >= profile.recoveryMs) return 0;
  const remaining = 1 - ageMs / profile.recoveryMs;
  return profile.recoilPx * remaining * remaining;
}
