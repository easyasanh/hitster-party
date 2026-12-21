import Peer from 'peerjs';

const PEER_PREFIX = 'hitster-party-v1-';

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export function roomCodeToPeerId(roomCode) {
  return `${PEER_PREFIX}${roomCode.toUpperCase().trim()}`;
}

export class HostNetwork {
  constructor({ roomCode, onReady, onError, onPlayerMessage, onPlayerDisconnect }) {
    this.roomCode = roomCode.toUpperCase();
    this.peerId = roomCodeToPeerId(this.roomCode);
    this.onReady = onReady;
    this.onError = onError;
    this.onPlayerMessage = onPlayerMessage;
    this.onPlayerDisconnect = onPlayerDisconnect;

    this.connections = new Map(); // playerId -> DataConnection
    this.connToPlayerId = new Map(); // conn.peer -> playerId
    this.peer = null;
    this.destroyed = false;

    this._init();
  }

  _init() {
    this.peer = new Peer(this.peerId, {
      debug: 1,
    });

    this.peer.on('open', (id) => {
      if (this.destroyed) return;
      this.onReady?.(id);
    });

    this.peer.on('connection', (conn) => {
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'JOIN' && msg.playerId) {
          this.connections.set(msg.playerId, conn);
          this.connToPlayerId.set(conn.peer, msg.playerId);
        }
        const playerId = msg.playerId || this.connToPlayerId.get(conn.peer);
        this.onPlayerMessage?.(playerId, msg, conn);
      });

      conn.on('close', () => {
        const playerId = this.connToPlayerId.get(conn.peer);
        if (playerId) {
          // Only mark disconnected if this is still the active connection for that player
          if (this.connections.get(playerId) === conn) {
            this.connections.delete(playerId);
            this.onPlayerDisconnect?.(playerId);
          }
          this.connToPlayerId.delete(conn.peer);
        }
      });

      conn.on('error', () => {
        // Handled by close
      });
    });

    this.peer.on('disconnected', () => {
      if (!this.destroyed && this.peer && !this.peer.destroyed) {
        setTimeout(() => {
          if (!this.destroyed && this.peer && !this.peer.destroyed) {
            this.peer.reconnect();
          }
        }, 1500);
      }
    });

    this.peer.on('error', (err) => {
      if (this.destroyed) return;
      this.onError?.(err);
    });
  }

  sendToPlayer(playerId, payload) {
    const conn = this.connections.get(playerId);
    if (conn && conn.open) {
      try {
        conn.send(payload);
      } catch {
        // Ignore transient send errors
      }
    }
  }

  kickPlayer(playerId) {
    const conn = this.connections.get(playerId);
    if (conn) {
      try {
        conn.send({ type: 'KICKED' });
        conn.close();
      } catch {
        // Ignore
      }
      this.connections.delete(playerId);
    }
  }

  destroy() {
    this.destroyed = true;
    for (const conn of this.connections.values()) {
      try {
        conn.close();
      } catch {
        // Ignore
      }
    }
    this.connections.clear();
    this.connToPlayerId.clear();
    if (this.peer) {
      this.peer.destroy();
      this.peer = null;
    }
  }
}
