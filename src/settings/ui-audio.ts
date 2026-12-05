import { SOUND_LIMITS, clampVolume } from "../ui-playground/sound-recipes";
export interface UiAudioPreferences { enabled: boolean; volume: number }
export const DEFAULT_UI_AUDIO: Readonly<UiAudioPreferences> = { enabled: false, volume: SOUND_LIMITS.defaultVolume };
export function sanitizeUiAudio(raw: unknown): UiAudioPreferences {
  const source = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? raw as Record<string,unknown> : {};
  return { enabled: source.enabled === true, volume: typeof source.volume === "number" && Number.isFinite(source.volume) ? clampVolume(source.volume) : DEFAULT_UI_AUDIO.volume };
}
