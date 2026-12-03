import { useCallback, useLayoutEffect, useRef, useState } from "react";

/**
 * Keep the last panel's visual content for CSS exit only. A closed sheet
 * is inert and aria-hidden in the same render; commands never await animation.
 */
export function usePreviewSheet<T extends string>(initial: T) {
  const [pane, setCurrent] = useState<T | null>(null);
  const [displayedPane, setDisplayed] = useState<T>(initial);
  const sheetRef = useRef<HTMLElement>(null);
  const fallbackRef = useRef<HTMLSelectElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const restoreFocus = useRef(false);

  const setPane = useCallback((next: T | null) => {
    const active = document.activeElement;
    if (next !== null) {
      if (active instanceof HTMLElement && !sheetRef.current?.contains(active)) opener.current = active;
      restoreFocus.current = false;
      setDisplayed(next);
    } else {
      restoreFocus.current = !!sheetRef.current?.contains(active);
    }
    setCurrent(next);
  }, []);

  useLayoutEffect(() => {
    if (pane !== null || !restoreFocus.current) return;
    restoreFocus.current = false;
    const candidate = opener.current;
    if (candidate?.isConnected && candidate.getClientRects().length && !candidate.closest("[inert]") && !candidate.matches(":disabled")) {
      candidate.focus({ preventScroll: true });
    } else {
      fallbackRef.current?.focus({ preventScroll: true });
    }
  }, [pane]);

  return { pane, displayedPane, setPane, sheetRef, fallbackRef };
}
