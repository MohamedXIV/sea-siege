import { useRef, useState } from "react";
import "@/ui-playground/materials.css";
import "@/ui-playground/control-plates.css";
import "@/components/hud/industrial-hud.css";
import { GameSettingsDialog } from "@/components/GameSettingsDialog";
import { PhaserViewport } from "@/game/PhaserViewport";
import { DeploymentMenu } from "@/components/deployment/DeploymentMenu";
import "@/components/deployment/deployment.css";
import { MatchHud } from "@/components/MatchHud";
import { MatchResultOverlay } from "@/components/MatchResultOverlay";
import { useSpacetime } from "@/network/useSpacetime";
import { useGameSettings } from "@/settings/use-game-settings";
import { appearanceAttributes } from "@/settings/appearance";
import { useLiveUiSound } from "@/components/hud/live-ui-sound";

/**
 * Game shell: deployment, live match, and server-owned result screens.
 * React only renders menus; Phaser owns the actual battlefield canvas.
 */
export default function App() {
  const gameState = useSpacetime();
  const { activeMatch } = gameState;
  const [menuOpenedForMatch, setMenuOpenedForMatch] = useState<bigint | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const settingsOpener = useRef<HTMLElement | null>(null);
  const settings = useGameSettings();
  useLiveUiSound(settings.uiAudio);
  const openSettingsFrom = (opener: HTMLElement) => {
    settingsOpener.current = opener;
    setSettingsOpen(true);
  };
  const isPlaying = activeMatch?.phase === "active";
  const finished = activeMatch?.phase === "finished";
  const eliminated = isPlaying && gameState.myFaction?.eliminated === true;
  const menuOpen = menuOpenedForMatch === activeMatch?.id;
  const showResults = (finished || eliminated) && !menuOpen;

  return (
    <main className="sea-industrial relative min-h-svh overflow-hidden bg-[#040d17] text-slate-100" {...appearanceAttributes(settings.appearance)} data-high-contrast={settings.accessibility.highContrast} data-reduced-motion={settings.accessibility.reducedMotion}>
      <div className="absolute inset-0">
        <PhaserViewport />
      </div>

      {showResults ? (
        <MatchResultOverlay key={gameState.activeMatch?.id.toString()}
          state={gameState}
          onDeployment={() => setMenuOpenedForMatch(activeMatch?.id ?? null)}
        />
      ) : isPlaying && !menuOpen ? (
        <MatchHud state={gameState} onMenu={() => setMenuOpenedForMatch(activeMatch?.id ?? null)}
          onSettings={openSettingsFrom} />
      ) : (
        <DeploymentMenu state={gameState} onResume={() => setMenuOpenedForMatch(null)} onSettings={openSettingsFrom} />
      )}
      <GameSettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen}
        returnFocusTo={settingsOpener.current} />
    </main>
  );
}
