"use client";

import { useEffect } from "react";
import type { Socket } from "socket.io-client";
import { createStore, useStore } from "zustand";
import {
  applyRealtimeMessage,
  applySnapshot,
  initialTimedPresence,
  markPresenceReady,
  nextPresenceDeadline,
  PRESENCE_READY_TIMEOUT_MS,
  presenceFromSnapshot,
  reconcileClock,
  type OwnerPresence,
  type TimedPresenceState,
} from "./presence";

const REFRESH_MS = 60_000;

export type PresenceStoreState = TimedPresenceState & {
  receiveSnapshot: (snapshot: OwnerPresence, now?: number, options?: { fromVisibilityReturn?: boolean }) => void;
  receiveMessage: (message: unknown, now?: number, options?: { visible?: boolean }) => void;
  reconcile: (now?: number, options?: { visible?: boolean }) => void;
  markReady: () => void;
  stopTimers: () => void;
  reset: () => void;
};

type ClockDeps = {
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void;
  isVisible?: () => boolean;
};

export function createPresenceStore(deps: ClockDeps = {}) {
  const getNow = deps.now ?? (() => Date.now());
  const setTimer = deps.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => globalThis.clearTimeout(id));
  const isVisible = deps.isVisible ?? (() => (typeof document === "undefined" ? true : !document.hidden));

  let deadlineTimer: ReturnType<typeof setTimeout> | null = null;

  const clearDeadline = () => {
    if (deadlineTimer !== null) {
      clearTimer(deadlineTimer);
      deadlineTimer = null;
    }
  };

  const store = createStore<PresenceStoreState>()((set, get) => {
    const syncDeadline = (state: TimedPresenceState, now: number) => {
      clearDeadline();
      const deadline = nextPresenceDeadline(state, now);
      if (deadline === null) return;
      deadlineTimer = setTimer(() => {
        deadlineTimer = null;
        get().reconcile(getNow(), { visible: isVisible() });
      }, Math.max(0, deadline - now));
    };

    const commit = (next: TimedPresenceState, now: number) => {
      const current = get();
      const unchanged =
        next.presence === current.presence &&
        next.ready === current.ready &&
        next.typingSource === current.typingSource &&
        next.typingReceivedAt === current.typingReceivedAt &&
        next.typingExpiresAt === current.typingExpiresAt &&
        next.lastTypingEndedAt === current.lastTypingEndedAt;
      if (!unchanged) set(next);
      syncDeadline(next, now);
    };

    return {
      ...initialTimedPresence,
      receiveSnapshot(snapshot, now = getNow(), options) {
        commit(applySnapshot(get(), snapshot, now, options), now);
      },
      receiveMessage(message, now = getNow(), options) {
        const current = get();
        const next = applyRealtimeMessage(current, message, now, options);
        if (next === current) return;
        commit(next, now);
      },
      reconcile(now = getNow(), options) {
        commit(reconcileClock(get(), now, options), now);
      },
      markReady() {
        const current = get();
        const next = markPresenceReady(current);
        if (next !== current) set(next);
      },
      stopTimers: clearDeadline,
      reset() {
        clearDeadline();
        set(initialTimedPresence);
      },
    };
  });

  return store;
}

export const presenceStore = createPresenceStore();

export function usePresenceStore<T>(selector: (state: PresenceStoreState) => T): T {
  return useStore(presenceStore, selector);
}

let inFlightUrl: string | null = null;
let inFlightSeq = 0;
let fetchSeq = 0;

export function usePresenceSync(apiUrl: string, socket: Socket | null) {
  useEffect(() => {
    if (!apiUrl) return;
    let active = true;

    const readyTimer = globalThis.setTimeout(() => {
      if (active) presenceStore.getState().markReady();
    }, PRESENCE_READY_TIMEOUT_MS);

    const load = (fromVisibilityReturn: boolean) => {
      if (document.hidden) return;
      if (!fromVisibilityReturn && inFlightSeq !== 0 && inFlightUrl === apiUrl) return;

      const seq = ++fetchSeq;
      if (!fromVisibilityReturn) {
        inFlightUrl = apiUrl;
        inFlightSeq = seq;
      }

      void (async () => {
        try {
          const response = await fetch(`${apiUrl}/fn/ps/update`, { credentials: "omit" });
          const body = response.ok ? await response.json().catch(() => null) : null;
          if (seq !== fetchSeq) return;
          if (response.ok) {
            presenceStore.getState().receiveSnapshot(presenceFromSnapshot(body), Date.now(), { fromVisibilityReturn });
          } else {
            presenceStore.getState().markReady();
          }
        } catch {
          if (seq === fetchSeq) presenceStore.getState().markReady();
        } finally {
          if (inFlightSeq === seq) {
            inFlightSeq = 0;
            inFlightUrl = null;
          }
        }
      })();
    };

    const onVisibility = () => {
      if (document.hidden) return;
      presenceStore.getState().reconcile(Date.now(), { visible: false });
      load(true);
    };

    load(false);
    const interval = globalThis.setInterval(() => load(false), REFRESH_MS);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      globalThis.clearTimeout(readyTimer);
      globalThis.clearInterval(interval);
      document.removeEventListener("visibilitychange", onVisibility);
      presenceStore.getState().stopTimers();
    };
  }, [apiUrl]);

  useEffect(() => {
    if (!socket) return;
    const onMessage = (message: unknown) => {
      presenceStore.getState().receiveMessage(message, Date.now(), { visible: !document.hidden });
    };
    socket.on("message", onMessage);
    return () => {
      socket.off("message", onMessage);
    };
  }, [socket]);
}
