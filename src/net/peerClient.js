import {
  ref,
  get,
  set,
  push,
  onValue,
  onDisconnect,
} from 'firebase/database';
import { db, sanitizeForRtdb } from './firebaseConfig';

const SESSION_KEY = 'hitster_party_session_v1';

export function saveSession(session) {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage errors
  }
}

export function loadSession() {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(SESSION_KEY);
  } catch {
    // Ignore
  }
}

export function generatePlayerId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `p-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export class ClientNetwork {
  constructor({ roomCode, playerId, name, color, onStatusChange, onState, onKicked, onReturnLobby }) {
    this.roomCode = roomCode.toUpperCase().trim();
    this.playerId = playerId;
    this.name = name;
    this.color = color;
    this.onStatusChange = onStatusChange;
    this.onState = onState;
    this.onKicked = onKicked;
    this.onReturnLobby = onReturnLobby;

    this.destroyed = false;
    this.unsubs = [];

    this._handleVisibility = () => {
      if (document.visibilityState === 'visible' && !this.destroyed) {
        this._announcePresence();
      }
    };

    window.addEventListener('visibilitychange', this._handleVisibility);
    window.addEventListener('online', this._handleVisibility);

    this._connect();
  }

  async _connect() {
    if (this.destroyed) return;
    this._cleanupSubs();
    this.onStatusChange?.('connecting');

    try {
      const metaRef = ref(db, `rooms/${this.roomCode}/meta`);
      const snap = await get(metaRef);
      if (this.destroyed) return;

      if (!snap.exists()) {
        this.onStatusChange?.('not_found');
        return;
      }

      // Track Firebase connection status (.info/connected)
      const connRef = ref(db, '.info/connected');
      const unsubConn = onValue(connRef, (cSnap) => {
        if (this.destroyed) return;
        const isConn = Boolean(cSnap.val());
        if (isConn) {
          this.onStatusChange?.('connected');
          this._announcePresence();
        } else {
          this.onStatusChange?.('reconnecting');
        }
      });
      this.unsubs.push(unsubConn);

      // Listen to this player's personalized spoiler-free view
      const viewRef = ref(db, `rooms/${this.roomCode}/views/${this.playerId}`);
      const unsubView = onValue(viewRef, (vSnap) => {
        if (this.destroyed) return;
        const msg = vSnap.val();
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'STATE') {
          this.onState?.(msg.state);
        } else if (msg.type === 'RETURN_LOBBY') {
          this.destroy();
          this.onReturnLobby?.(msg);
        } else if (msg.type === 'KICKED') {
          clearSession();
          this.destroy();
          this.onKicked?.();
        }
      });
      this.unsubs.push(unsubView);

      // Send initial JOIN
      this._sendToInbox({
        type: 'JOIN',
        playerId: this.playerId,
        name: this.name,
        color: this.color,
        ts: Date.now(),
      });
    } catch {
      if (!this.destroyed) this.onStatusChange?.('reconnecting');
    }
  }

  _announcePresence() {
    if (this.destroyed) return;
    const presenceRef = ref(db, `rooms/${this.roomCode}/presence/${this.playerId}`);
    onDisconnect(presenceRef).set(false).catch(() => {});
    set(presenceRef, true).catch(() => {});
    // Re-send JOIN on wake/reconnect so host refreshes our connected badge & state
    this._sendToInbox({
      type: 'JOIN',
      playerId: this.playerId,
      name: this.name,
      color: this.color,
      ts: Date.now(),
    });
  }

  _sendToInbox(payload) {
    if (this.destroyed) return false;
    const inboxRef = ref(db, `rooms/${this.roomCode}/inbox`);
    push(inboxRef, sanitizeForRtdb(payload)).catch(() => {});
    return true;
  }

  reconnect() {
    if (this.destroyed) return;
    this._connect();
  }

  sendAction(action, payload = {}) {
    return this._sendToInbox({
      type: 'ACTION',
      playerId: this.playerId,
      action,
      payload,
      ts: Date.now(),
    });
  }

  _cleanupSubs() {
    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        // Ignore
      }
    }
    this.unsubs = [];
  }

  destroy() {
    this.destroyed = true;
    this._cleanupSubs();
    window.removeEventListener('visibilitychange', this._handleVisibility);
    window.removeEventListener('online', this._handleVisibility);
    const presenceRef = ref(db, `rooms/${this.roomCode}/presence/${this.playerId}`);
    set(presenceRef, false).catch(() => {});
  }
}
