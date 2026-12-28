import {
  ref,
  get,
  set,
  remove,
  onChildAdded,
  onValue,
  onDisconnect,
} from 'firebase/database';
import { db, sanitizeForRtdb } from './firebaseConfig';

export const LOBBY_URL = 'https://boardroomarcade.com';

export function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[Math.floor(Math.random() * chars.length)];
  }
  return code;
}

export async function readLobbyLaunch(roomCode) {
  try {
    const snap = await get(ref(db, `lobbies/${roomCode.toUpperCase()}/launch`));
    return snap.exists() ? snap.val() : null;
  } catch {
    return null;
  }
}

export async function clearLobbyLaunch(roomCode) {
  try {
    await remove(ref(db, `lobbies/${roomCode.toUpperCase()}/launch`));
  } catch {
    // Ignore
  }
}

export class HostNetwork {
  constructor({ roomCode, onReady, onError, onPlayerMessage, onPlayerDisconnect }) {
    this.roomCode = roomCode.toUpperCase();
    this.roomPath = `rooms/${this.roomCode}`;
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
      const metaRef = ref(db, `${this.roomPath}/meta`);
      const viewsRef = ref(db, `${this.roomPath}/views`);
      const inboxRef = ref(db, `${this.roomPath}/inbox`);
      const presenceRef = ref(db, `${this.roomPath}/presence`);

      // Clear stale views without wiping inbox (so phones that arrived early aren't dropped!)
      await remove(viewsRef).catch(() => {});

      // Write fresh meta (createdAt change also prompts waiting clients to re-send JOIN)
      await set(metaRef, {
        roomCode: this.roomCode,
        game: 'hitster',
        hostOnline: true,
        createdAt: Date.now(),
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
    const viewRef = ref(db, `${this.roomPath}/views/${playerId}`);
    set(viewRef, sanitizeForRtdb(payload)).catch(() => {});
  }

  async returnAllToLobby(playerIds) {
    await clearLobbyLaunch(this.roomCode);
    const promises = (playerIds || []).map((pid) => {
      const viewRef = ref(db, `${this.roomPath}/views/${pid}`);
      return set(
        viewRef,
        sanitizeForRtdb({
          type: 'RETURN_LOBBY',
          lobbyUrl: LOBBY_URL,
          roomCode: this.roomCode,
          ts: Date.now(),
        })
      ).catch(() => {});
    });
    await Promise.all(promises);
  }

  kickPlayer(playerId) {
    if (!playerId) return;
    const viewRef = ref(db, `${this.roomPath}/views/${playerId}`);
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
    const metaRef = ref(db, `${this.roomPath}/meta`);
    set(metaRef, { roomCode: this.roomCode, game: 'hitster', hostOnline: false }).catch(() => {});
  }
}
