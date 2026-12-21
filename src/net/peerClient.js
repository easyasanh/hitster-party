import Peer from 'peerjs';
import { roomCodeToPeerId } from './peerHost';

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
  constructor({ roomCode, playerId, name, color, onStatusChange, onState, onKicked }) {
    this.roomCode = roomCode.toUpperCase().trim();
    this.hostPeerId = roomCodeToPeerId(this.roomCode);
    this.playerId = playerId;
    this.name = name;
    this.color = color;
    this.onStatusChange = onStatusChange;
    this.onState = onState;
    this.onKicked = onKicked;

    this.peer = null;
    this.conn = null;
    this.destroyed = false;
    this.reconnectTimer = null;

    this._handleVisibility = () => {
      if (document.visibilityState === 'visible' && !this.destroyed) {
        if (!this.conn || !this.conn.open) {
          this.reconnect();
        }
      }
    };

    window.addEventListener('visibilitychange', this._handleVisibility);
    window.addEventListener('online', this._handleVisibility);

    this._connect();
  }

  _connect() {
    if (this.destroyed) return;
    this.onStatusChange?.('connecting');

    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
    }

    this.peer = new Peer(undefined, { debug: 1 });

    this.peer.on('open', () => {
      if (this.destroyed) return;
      this._openDataChannel();
    });

    this.peer.on('error', (err) => {
      if (this.destroyed) return;
      if (err?.type === 'peer-unavailable') {
        this.onStatusChange?.('not_found');
      } else {
        this.onStatusChange?.('reconnecting');
        this._scheduleReconnect();
      }
    });

    this.peer.on('disconnected', () => {
      if (this.destroyed) return;
      this.onStatusChange?.('reconnecting');
      this._scheduleReconnect();
    });
  }

  _openDataChannel() {
    if (this.destroyed || !this.peer) return;
    const conn = this.peer.connect(this.hostPeerId, { reliable: true });
    this.conn = conn;

    conn.on('open', () => {
      if (this.destroyed) return;
      this.onStatusChange?.('connected');
      conn.send({
        type: 'JOIN',
        playerId: this.playerId,
        name: this.name,
        color: this.color,
      });
    });

    conn.on('data', (msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'STATE') {
        this.onState?.(msg.state);
      } else if (msg.type === 'KICKED') {
        clearSession();
        this.destroy();
        this.onKicked?.();
      }
    });

    conn.on('close', () => {
      if (this.destroyed) return;
      this.onStatusChange?.('reconnecting');
      this._scheduleReconnect();
    });

    conn.on('error', () => {
      if (this.destroyed) return;
      this.onStatusChange?.('reconnecting');
      this._scheduleReconnect();
    });
  }

  _scheduleReconnect() {
    if (this.destroyed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconnect();
    }, 2200);
  }

  reconnect() {
    if (this.destroyed) return;
    this._connect();
  }

  sendAction(action, payload = {}) {
    if (this.conn && this.conn.open) {
      this.conn.send({
        type: 'ACTION',
        playerId: this.playerId,
        action,
        payload,
      });
      return true;
    }
    return false;
  }

  destroy() {
    this.destroyed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    window.removeEventListener('visibilitychange', this._handleVisibility);
    window.removeEventListener('online', this._handleVisibility);
    if (this.conn) {
      try {
        this.conn.close();
      } catch {
        // Ignore
      }
    }
    if (this.peer) {
      try {
        this.peer.destroy();
      } catch {
        // Ignore
      }
    }
  }
}
