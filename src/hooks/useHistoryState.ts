import { useCallback, useEffect, useState } from 'react';

interface HistoryStore<T> {
  past: T[];
  present: T;
  future: T[];
}

export interface HistoryStateResult<T> {
  state: T;
  set: (next: T | ((prev: T) => T)) => void;
  replacePresent: (next: T | ((prev: T) => T)) => void;
  pushSnapshot: () => void;
  undo: () => void;
  redo: () => void;
  reset: (next: T) => void;
  canUndo: boolean;
  canRedo: boolean;
  undoCount: number;
  redoCount: number;
}

/**
 * Generic immutable Undo/Redo state manager with bounded history stack.
 * - `set(next)`: commits previous state into `past`, updates `present`, clears `future`.
 * - `pushSnapshot()`: snapshots current `present` before continuous drags/typing.
 * - `replacePresent(next)`: updates `present` without creating extra undo frames.
 */
export function useHistoryState<T>(initialValue: T, maxHistory = 60): HistoryStateResult<T> {
  const [store, setStore] = useState<HistoryStore<T>>({
    past: [],
    present: initialValue,
    future: [],
  });

  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setStore((prev) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev.present) : next;
        if (Object.is(resolved, prev.present)) return prev;
        const nextPast = [...prev.past, prev.present];
        if (nextPast.length > maxHistory) {
          nextPast.splice(0, nextPast.length - maxHistory);
        }
        return {
          past: nextPast,
          present: resolved,
          future: [],
        };
      });
    },
    [maxHistory]
  );

  const replacePresent = useCallback((next: T | ((prev: T) => T)) => {
    setStore((prev) => {
      const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev.present) : next;
      if (Object.is(resolved, prev.present)) return prev;
      return { ...prev, present: resolved };
    });
  }, []);

  const pushSnapshot = useCallback(() => {
    setStore((prev) => {
      const nextPast = [...prev.past, prev.present];
      if (nextPast.length > maxHistory) {
        nextPast.splice(0, nextPast.length - maxHistory);
      }
      return {
        past: nextPast,
        present: prev.present,
        future: [],
      };
    });
  }, [maxHistory]);

  const undo = useCallback(() => {
    setStore((prev) => {
      if (prev.past.length === 0) return prev;
      const previous = prev.past[prev.past.length - 1];
      return {
        past: prev.past.slice(0, -1),
        present: previous,
        future: [prev.present, ...prev.future].slice(0, maxHistory),
      };
    });
  }, [maxHistory]);

  const redo = useCallback(() => {
    setStore((prev) => {
      if (prev.future.length === 0) return prev;
      const next = prev.future[0];
      return {
        past: [...prev.past, prev.present].slice(-maxHistory),
        present: next,
        future: prev.future.slice(1),
      };
    });
  }, [maxHistory]);

  const reset = useCallback((next: T) => {
    setStore({
      past: [],
      present: next,
      future: [],
    });
  }, []);

  return {
    state: store.present,
    set,
    replacePresent,
    pushSnapshot,
    undo,
    redo,
    reset,
    canUndo: store.past.length > 0,
    canRedo: store.future.length > 0,
    undoCount: store.past.length,
    redoCount: store.future.length,
  };
}

/**
 * Keyboard shortcuts Ctrl+Z / Cmd+Z (Undo) and Ctrl+Shift+Z / Cmd+Shift+Z / Ctrl+Y (Redo).
 * Automatically ignores keystrokes while typing in text inputs/textareas.
 */
export function useUndoRedoHotkeys(options: {
  enabled: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
}) {
  const { enabled, canUndo, canRedo, onUndo, onRedo } = options;

  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.isContentEditable)
      ) {
        return;
      }

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        if (canUndo) {
          e.preventDefault();
          onUndo();
        }
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && !e.shiftKey)) {
        if (canRedo) {
          e.preventDefault();
          onRedo();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enabled, canUndo, canRedo, onUndo, onRedo]);
}
