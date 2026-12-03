import { useEffect, useRef } from "react";
import { UiSoundEngine } from "@/ui-playground/UiSoundEngine";
import { isUiSound } from "@/ui-playground/sound-recipes";
import { GEMINI_FEEDBACK_EVENT, GEMINI_SELECTION_EVENT } from "@/game/SeaScene";
import { spacetimeClient } from "@/network/spacetime-client";
import type { UiAudioPreferences } from "@/settings/ui-audio";

const LIVE_UI_OUTCOME = "sea-siege:live-ui-outcome";
export function reportLiveUiOutcome(matchId: bigint | null, success: boolean) {
  const state = spacetimeClient.getState();
  if (matchId === null || state.activeMatchId !== matchId || state.activeMatch?.phase !== "active") return;
  window.dispatchEvent(new CustomEvent(LIVE_UI_OUTCOME, { detail: { success } }));
}

/** Local clicks are intent only. Result sounds use existing world feedback or settled reducer promises. */
export function useLiveUiSound(preferences: UiAudioPreferences) {
  const ref = useRef<UiSoundEngine | null>(null);
  useEffect(() => {
    const engine = new UiSoundEngine();
    ref.current = engine;
    const onPointer = (event: PointerEvent) => {
      if (event.isTrusted && event.target instanceof Element &&
          (event.target.closest('[data-game-ui="true"]') || event.target instanceof HTMLCanvasElement)) void engine.unlock();
    };
    const onClick = (event: MouseEvent) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return;
      const button = event.target.closest<HTMLButtonElement>("button");
      if (!button || button.disabled || button.getAttribute("aria-disabled") === "true" || !button.closest('[data-game-ui="true"]')) return;
      const cue = button.dataset.uiSfx;
      if (cue === "silent") return;
      void engine.play(isUiSound(cue) ? cue : "click");
    };
    const onOutcome = (event: Event) => {
      if (!engine.isUnlocked() || !document.querySelector('[data-game-hud="true"]')) return;
      const detail = (event as CustomEvent<{success?:boolean;message?:string}>).detail;
      if (event.type === GEMINI_FEEDBACK_EVENT && !detail?.message) return;
      if (detail) void engine.play(detail.success === true ? "order" : "error");
    };
    const onSelect = (event: Event) => {
      if (engine.isUnlocked() && (event as CustomEvent).detail && document.querySelector('[data-game-hud="true"]')) void engine.play("select");
    };
    const visibility = () => { if (document.hidden) engine.silence(); };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("click", onClick, true);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener(GEMINI_FEEDBACK_EVENT, onOutcome);
    window.addEventListener(LIVE_UI_OUTCOME, onOutcome);
    window.addEventListener(GEMINI_SELECTION_EVENT, onSelect);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener(GEMINI_FEEDBACK_EVENT, onOutcome);
      window.removeEventListener(LIVE_UI_OUTCOME, onOutcome);
      window.removeEventListener(GEMINI_SELECTION_EVENT, onSelect);
      ref.current = null; engine.dispose();
    };
  }, []);
  useEffect(() => {
    ref.current?.setVolume(preferences.volume);
    ref.current?.setEnabled(preferences.enabled);
  }, [preferences.enabled, preferences.volume]);
}
