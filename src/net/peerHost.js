import {
  ref,
  set,
  remove,
  onChildAdded,
  onValue,
  onDisconnect,
} from 'firebase/database';
import { db, sanitizeForRtdb } from './firebaseConfig';

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export class HostNetwork {
  constructor({ roomCode, onReady, onError, onPlayerMessage, onPlayerDisconnect }) {
    this.roomCode = roomCode.toUpperCase();
    this.onReady = onReady;
    this.onError = onError;
    this.onPlayerMessage = onPlayerMessage;
    this.onPlayerDisconnect = onPlayerDisconnect;

    this.destroyed = false;
    this.unsubs = [];
    this.knownOnline = new Set();

    this._init();
  }

  async _init() {
    try {
      const roomRef = ref(db, `rooms/${this.roomCode}`);
      const metaRef = ref(db, `rooms/${this.roomCode}/meta`);
      const inboxRef = ref(db, `rooms/${this.roomCode}/inbox`);
      const presenceRef = ref(db, `rooms/${this.roomCode}/presence`);

      // Initialize clean room node
      await set(roomRef, {
        meta: {
          roomCode: this.roomCode,
          hostOnline: true,
          createdAt: Date.now(),
        },
      });

      onDisconnect(metaRef).update({ hostOnline: false }).catch(() => {});

      if (this.destroyed) return;
      this.onReady?.(this.roomCode);

      // Listen for incoming player messages (JOIN, ACTION)
      const unsubInbox = onChildAdded(
        inboxRef,
        (snap) => {
          if (this.destroyed) return;
          const msg = snap.val();
          // Clean up processed message immediately
          remove(snap.ref).catch(() => {});
          if (!msg || typeof msg !== 'object') return;
          if (msg.playerId) {
            this.knownOnline.add(msg.playerId);
          }
          this.onPlayerMessage?.(msg.playerId, msg);
        },
        (err) => {
          if (!this.destroyed) this.onError?.(err);
        }
      );
      this.unsubs.push(unsubInbox);

      // Track live presence disconnects
      const unsubPresence = onValue(presenceRef, (snap) => {
        if (this.destroyed) return;
        const map = snap.val() || {};
        for (const [playerId, isOnline] of Object.entries(map)) {
          if (isOnline === false && this.knownOnline.has(playerId)) {
            this.knownOnline.delete(playerId);
            this.onPlayerDisconnect?.(playerId);
          } else if (isOnline === true) {
            this.knownOnline.add(playerId);
          }
        }
      });
      this.unsubs.push(unsubPresence);
    } catch (err) {
      if (!this.destroyed) this.onError?.(err);
    }
  }

  sendToPlayer(playerId, payload) {
    if (this.destroyed || !playerId) return;
    const viewRef = ref(db, `rooms/${this.roomCode}/views/${playerId}`);
    set(viewRef, sanitizeForRtdb(payload)).catch(() => {});
  }

  kickPlayer(playerId) {
    if (!playerId) return;
    const viewRef = ref(db, `rooms/${this.roomCode}/views/${playerId}`);
    set(viewRef, { type: 'KICKED', ts: Date.now() }).catch(() => {});
    this.knownOnline.delete(playerId);
  }

  destroy() {
    this.destroyed = true;
    for (const unsub of this.unsubs) {
      try {
        unsub();
      } catch {
        // Ignore
      }
    }
    this.unsubs = [];
    const metaRef = ref(db, `rooms/${this.roomCode}/meta`);
    set(metaRef, { roomCode: this.roomCode, hostOnline: false }).catch(() => {});
  }
}
