/**
 * SARVAM 2027 — Centralized Resilient Realtime Score & Results Synchronizer (Phase 12)
 *
 * Design & Reliability Guarantees (Sections 22 & 23):
 * - Single shared channel per page load (prevents duplicate Realtime channels).
 * - Subscribes strictly to public-safe `public.results` and `public.score_adjustments`
 *   changes (RLS filters out unpublished/draft/revoked rows from anon/student clients).
 * - Never relies on raw Realtime payloads as sole source of truth: debounces rapid bursts
 *   (350ms) and triggers authoritative view re-reads via `onRefresh`.
 * - Monotonic sequence guard (`requestSeq`) discards out-of-order async responses.
 * - Preserves last known scores on network loss/disconnect (NEVER resets totals to 0).
 * - Handles `online`, `offline`, `visibilitychange`, controlled backoff reconnection,
 *   manual retry, and full cleanup on `pagehide`.
 */

import { getSupabaseClient, isSupabaseConfigured } from './supabase-client.js';

const RECONNECT_DELAYS_MS = Object.freeze([2000, 5000, 12000, 30000]);
const DEBOUNCE_MS = 350;

let sharedChannel = null;
let sharedClient = null;
let listeners = new Set();
let statusListeners = new Set();
let currentStatus = 'idle'; // 'idle' | 'connecting' | 'connected' | 'disconnected' | 'offline' | 'unavailable'
let reconnectAttempt = 0;
let reconnectTimer = null;
let debounceTimer = null;
let globalEventsBound = false;

function emitStatus(nextStatus) {
  if (currentStatus === nextStatus) return;
  currentStatus = nextStatus;
  statusListeners.forEach((fn) => {
    try {
      fn(currentStatus);
    } catch {
      // Isolate individual listener errors
    }
  });
}

function triggerDebouncedRefresh(reason = 'realtime') {
  if (debounceTimer) window.clearTimeout(debounceTimer);
  debounceTimer = window.setTimeout(() => {
    debounceTimer = null;
    listeners.forEach((fn) => {
      try {
        fn(reason);
      } catch {
        // Isolate listener error
      }
    });
  }, DEBOUNCE_MS);
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    window.clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function teardownSharedChannel() {
  clearReconnectTimer();
  if (debounceTimer) {
    window.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  const ch = sharedChannel;
  const client = sharedClient;
  // Null out BEFORE removeChannel() to prevent synchronous CLOSED callback re-entrancy
  sharedChannel = null;
  if (ch && client) {
    try {
      Promise.resolve(client.removeChannel(ch)).catch(() => {});
    } catch {
      // Ignore cleanup errors during navigation
    }
  }
}

function scheduleReconnect() {
  if (listeners.size === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emitStatus('offline');
    return;
  }
  clearReconnectTimer();
  const delay = RECONNECT_DELAYS_MS[Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)];
  reconnectAttempt += 1;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    ensureSharedChannel();
  }, delay);
}

async function ensureSharedChannel() {
  if (listeners.size === 0) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    emitStatus('offline');
    return;
  }
  if (!isSupabaseConfigured()) {
    emitStatus('unavailable');
    return;
  }

  const client = await getSupabaseClient();
  if (!client || typeof client.channel !== 'function') {
    emitStatus('unavailable');
    return;
  }

  if (sharedChannel) return;
  sharedClient = client;
  emitStatus('connecting');

  const channelName = `sarvam-live-scores-${Math.random().toString(36).slice(2, 8)}`;
  const channel = client
    .channel(channelName)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'results' }, () => {
      triggerDebouncedRefresh('results_change');
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'score_adjustments' }, () => {
      triggerDebouncedRefresh('adjustment_change');
    });

  sharedChannel = channel;
  channel.subscribe((status) => {
    if (sharedChannel !== channel) return;
    if (status === 'SUBSCRIBED') {
      reconnectAttempt = 0;
      emitStatus('connected');
      return;
    }
    if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
      teardownSharedChannel();
      emitStatus(typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'disconnected');
      scheduleReconnect();
    }
  });
}

function bindGlobalLifecycleEvents() {
  if (globalEventsBound || typeof window === 'undefined') return;
  globalEventsBound = true;

  window.addEventListener('offline', () => {
    teardownSharedChannel();
    emitStatus('offline');
  });

  window.addEventListener('online', () => {
    reconnectAttempt = 0;
    ensureSharedChannel();
    triggerDebouncedRefresh('online_recovery');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && listeners.size > 0) {
      if (!sharedChannel && navigator.onLine !== false) {
        reconnectAttempt = 0;
        ensureSharedChannel();
      }
      triggerDebouncedRefresh('tab_visible');
    }
  });

  window.addEventListener('pagehide', () => {
    teardownSharedChannel();
  });
}

/**
 * Pure monotonic async sequence helper (exported for offline unit testing too).
 * Ensures out-of-order network responses can never overwrite fresher standings.
 */
export function createLatestRequestGuard() {
  let latestSeq = 0;
  return {
    next() {
      latestSeq += 1;
      return latestSeq;
    },
    isCurrent(seq) {
      return seq === latestSeq;
    },
    get current() {
      return latestSeq;
    },
  };
}

/**
 * Subscribes a view controller to authoritative score & result updates.
 *
 * @param {object} options
 * @param {() => Promise<any>} options.fetchAuthoritative - Fetches authoritative snapshot from PostgreSQL views
 * @param {(data: any, meta: { reason: string, status: string }) => void} options.onData - Called only on successful, non-stale fetches
 * @param {(status: string) => void} [options.onStatusChange] - Called when connection status transitions
 * @returns {{ refreshNow: (reason?: string) => Promise<boolean>, unsubscribe: () => void, getStatus: () => string }}
 */
export function subscribeAuthoritativeScores({ fetchAuthoritative, onData, onStatusChange }) {
  bindGlobalLifecycleEvents();
  const guard = createLatestRequestGuard();
  let active = true;

  const runAuthoritativeFetch = async (reason = 'manual') => {
    if (!active || typeof fetchAuthoritative !== 'function') return false;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      emitStatus('offline');
      return false;
    }

    const seq = guard.next();
    try {
      const snapshot = await fetchAuthoritative();
      if (!active || !guard.isCurrent(seq)) return false;
      // Only update UI if snapshot is valid; preserve last known scores on null/error
      if (snapshot && snapshot.backendError !== true) {
        onData(snapshot, { reason, status: currentStatus });
        return true;
      }
      return false;
    } catch {
      // Preserve last known scores in DOM; never reset to zero on transient disconnect
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        emitStatus('offline');
      }
      return false;
    }
  };

  const listener = (reason) => {
    runAuthoritativeFetch(reason);
  };

  listeners.add(listener);
  if (typeof onStatusChange === 'function') {
    statusListeners.add(onStatusChange);
    onStatusChange(currentStatus);
  }

  ensureSharedChannel();

  const unsubscribe = () => {
    active = false;
    listeners.delete(listener);
    if (typeof onStatusChange === 'function') {
      statusListeners.delete(onStatusChange);
    }
    if (listeners.size === 0) {
      teardownSharedChannel();
      currentStatus = 'idle';
    }
  };

  return {
    refreshNow: async (reason = 'manual') => {
      if (!sharedChannel && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        reconnectAttempt = 0;
        ensureSharedChannel();
      }
      return runAuthoritativeFetch(reason);
    },
    unsubscribe,
    getStatus: () => currentStatus,
  };
}

export function formatRealtimeStatusLabel(status, hasPublishedResults = false) {
  if (status === 'offline') return 'Offline — Showing Last Saved Scores';
  if (status === 'disconnected') return 'Reconnecting — Last Scores Preserved';
  if (status === 'connected') {
    return hasPublishedResults ? 'Live Official Standings' : 'Live • Awaiting Results';
  }
  if (status === 'connecting') {
    return hasPublishedResults ? 'Official Standings' : 'Connecting Live...';
  }
  return hasPublishedResults ? 'Official Standings' : 'Awaiting Results';
}
