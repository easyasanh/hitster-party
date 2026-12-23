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
  constructor({
    roomCode,
    playerId,
    name,
    color,
    fromLobby = false,
    onStatusChange,
    onState,
    onKicked,
    onReturnLobby,
  }) {
    this.roomCode = roomCode.toUpperCase().trim();
    this.roomPath = `rooms/${this.roomCode}`;
    this.playerId = playerId;
    this.name = name;
    this.color = color;
    this.fromLobby = Boolean(fromLobby);
    this.onStatusChange = onStatusChange;
    this.onState = onState;
    this.onKicked = onKicked;
    this.onReturnLobby = onReturnLobby;

    this.destroyed = false;
    this.unsubs = [];
    this.lastMetaCreatedAt = null;

    this._handleVisibility = () => {
      if (document.visibilityState === 'visible' && !this.destroyed) {
        this._announcePresence();
      }
    };

    window.addEventListener('visibilitychange', this._handleVisibility);
    window.addEventListener('online', this._handleVisibility);

    this._connect();
  }

  async _waitForRoomMeta() {
    const metaRef = ref(db, `${this.roomPath}/meta`);
    // When moving from party-lobby, phones often arrive before the host finishes redirecting.
    // Retry patiently so nobody gets stranded with "Room not found"!
    const maxAttempts = this.fromLobby ? 24 : 12;
    for (let i = 0; i < maxAttempts; i++) {
      if (this.destroyed) return false;
      const snap = await get(metaRef);
      if (snap.exists()) return true;
      if (i < maxAttempts - 1) {
        await new Promise((r) => setTimeout(r, 750));
      }
    }
    return false;
  }

  async _connect() {
    if (this.destroyed) return;
    this._cleanupSubs();
    this.onStatusChange?.('connecting');

    try {
      const exists = await this._waitForRoomMeta();
      if (this.destroyed) return;

      if (!exists) {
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

      // Watch meta.createdAt so if the host finishes initializing right after us, we auto-rejoin!
      const metaRef = ref(db, `${this.roomPath}/meta`);
      const unsubMeta = onValue(metaRef, (mSnap) => {
        if (this.destroyed) return;
        const meta = mSnap.val();
        if (meta?.createdAt && meta.createdAt !== this.lastMetaCreatedAt) {
          this.lastMetaCreatedAt = meta.createdAt;
          this._announcePresence();
        }
      });
      this.unsubs.push(unsubMeta);

      // Listen to this player's personalized spoiler-free view
      const viewRef = ref(db, `${this.roomPath}/views/${this.playerId}`);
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
      this._announcePresence();
    } catch {
      if (!this.destroyed) this.onStatusChange?.('reconnecting');
    }
  }

  _announcePresence() {
    if (this.destroyed) return;
    const presenceRef = ref(db, `${this.roomPath}/presence/${this.playerId}`);
    onDisconnect(presenceRef).set(false).catch(() => {});
    set(presenceRef, true).catch(() => {});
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
    const inboxRef = ref(db, `${this.roomPath}/inbox`);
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
    const presenceRef = ref(db, `${this.roomPath}/presence/${this.playerId}`);
    set(presenceRef, false).catch(() => {});
  }
}
