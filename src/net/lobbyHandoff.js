import { ref, get, set } from 'firebase/database';
import { db } from './firebaseConfig';

const LANG_KEY = 'hariz_party_lang';
export const LOBBY_URL = 'https://boardroomarcade.com';

export function getInitialLang() {
  if (typeof window !== 'undefined') {
    const p = new URLSearchParams(window.location.search);
    const u = (p.get('lang') || '').toLowerCase();
    if (u === 'fr' || u === 'en') {
      try {
        localStorage.setItem(LANG_KEY, u);
      } catch {
        // Ignore
      }
      return u;
    }
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'fr' || saved === 'en') return saved;
    } catch {
      // Ignore
    }
  }
  return 'en';
}

export function saveLang(lang) {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // Ignore
  }
}

export async function loadLobbyLaunchSettings(roomCode) {
  if (!roomCode) return null;
  try {
    const snap = await get(ref(db, `lobbies/${roomCode.toUpperCase()}/launch`));
    return snap.exists() ? snap.val()?.settings || null : null;
  } catch {
    return null;
  }
}

export async function clearLobbyLaunch(roomCode) {
  if (!roomCode) return;
  try {
    await set(ref(db, `lobbies/${roomCode.toUpperCase()}/launch`), null);
  } catch {
    // Ignore
  }
}
