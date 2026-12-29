import { useEffect, useRef } from 'react';

interface BackHandlerEntry {
  id: number;
  priority: number;
  onBack: () => void;
}

let nextHandlerId = 1;
const overlayHandlers: BackHandlerEntry[] = [];

function registerBackHandler(priority: number, onBack: () => void): number {
  const id = nextHandlerId++;
  overlayHandlers.push({ id, priority, onBack });
  return id;
}

function updateBackHandler(id: number, onBack: () => void) {
  const entry = overlayHandlers.find((h) => h.id === id);
  if (entry) entry.onBack = onBack;
}

function unregisterBackHandler(id: number) {
  const idx = overlayHandlers.findIndex((h) => h.id === id);
  if (idx !== -1) overlayHandlers.splice(idx, 1);
}

function dispatchTopOverlayBack(): boolean {
  if (overlayHandlers.length === 0) return false;
  // Pick highest priority; among equal priorities pick the most recently registered (LIFO)
  let bestIdx = overlayHandlers.length - 1;
  for (let i = overlayHandlers.length - 2; i >= 0; i--) {
    if (overlayHandlers[i].priority > overlayHandlers[bestIdx].priority) {
      bestIdx = i;
    }
  }
  const target = overlayHandlers[bestIdx];
  if (!target) return false;
  target.onBack();
  return true;
}

/**
 * Registers a hardware/gesture Back-button handler while `active` is true.
 * Higher `priority` layers (e.g. modals = 50, fullscreen studios = 30, steps = 10)
 * always intercept Back before lower layers and before route navigation.
 */
export function useBackHandler(
  active: boolean,
  onBack: () => void,
  priority = 20
): void {
  const cbRef = useRef(onBack);
  cbRef.current = onBack;

  const idRef = useRef<number | null>(null);

  useEffect(() => {
    if (!active) {
      if (idRef.current !== null) {
        unregisterBackHandler(idRef.current);
        idRef.current = null;
      }
      return;
    }

    const id = registerBackHandler(priority, () => cbRef.current());
    idRef.current = id;
    return () => {
      unregisterBackHandler(id);
      if (idRef.current === id) {
        idRef.current = null;
      }
    };
  }, [active, priority]);

  useEffect(() => {
    if (idRef.current !== null) {
      updateBackHandler(idRef.current, () => cbRef.current());
    }
  });
}

export interface AppBackNavController {
  cleanup: () => void;
  rearmSentinel: () => void;
  exitApp: () => void;
}

/**
 * Installs a race-free History API sentinel so pressing the phone's Back button
 * or edge-swipe gesture steps back cleanly through modals, sub-steps, and previous
 * screens instead of immediately closing the installed PWA.
 *
 * When the user reaches the root screen and presses Back, `onPromptExit()` is called
 * while the browser is poised at the sentinel entry so tapping "Thoát ứng dụng"
 * exits cleanly and tapping "Ở lại" calls `rearmSentinel()`.
 */
export function installAppBackNavigation(options: {
  onRouteBack: () => boolean;
  onPromptExit: () => void;
}): AppBackNavController {
  if (typeof window === 'undefined' || !window.history?.pushState) {
    return {
      cleanup: () => {},
      rearmSentinel: () => {},
      exitApp: () => {},
    };
  }

  let seq = 1;
  let exiting = false;

  const rearmSentinel = () => {
    if (exiting) return;
    try {
      const state = window.history.state as { pandaNav?: string } | null;
      if (state?.pandaNav !== 'active') {
        window.history.pushState({ pandaNav: 'active', seq: ++seq }, '');
      }
    } catch {
      // Ignore History API restrictions in sandboxed iframes
    }
  };

  const exitApp = () => {
    exiting = true;
    try {
      window.close();
    } catch {
      // Ignore if window.close is blocked
    }
    try {
      window.history.back();
    } catch {
      // Ignore History API errors
    }
  };

  // Seed [sentinel] -> [active] once on boot
  try {
    const state = window.history.state as { pandaNav?: string } | null;
    if (!state || state.pandaNav !== 'active') {
      window.history.replaceState({ pandaNav: 'sentinel' }, '');
      window.history.pushState({ pandaNav: 'active', seq }, '');
    }
  } catch {
    // Ignore History API restrictions
  }

  const handlePopState = () => {
    if (exiting) return;

    // 1. Topmost open modal / drawer / camera / review studio / sub-step
    if (dispatchTopOverlayBack()) {
      rearmSentinel();
      return;
    }

    // 2. Previous screen in the app navigation history stack
    if (options.onRouteBack()) {
      rearmSentinel();
      return;
    }

    // 3. Already at root home screen: open Exit Confirmation Dialog
    // (Sentinel stays at index 0 so tapping "Thoát" exits cleanly and "Ở lại" re-arms)
    options.onPromptExit();
  };

  window.addEventListener('popstate', handlePopState);
  return {
    cleanup: () => {
      window.removeEventListener('popstate', handlePopState);
    },
    rearmSentinel,
    exitApp,
  };
}
