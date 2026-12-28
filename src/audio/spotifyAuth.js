// Spotify Authorization Code Flow with PKCE (100% static, zero backend / client secret needed)

export const SPOTIFY_CLIENT_ID = '06ded3fef68a438e9a890095d34a4ad9';

export const SPOTIFY_TOKENS_KEY = 'hitster_spotify_tokens_v1';
const VERIFIER_KEY = 'hitster_spotify_verifier_v1';
const SCOPES = [
  'streaming',
  'user-read-email',
  'user-read-private',
  'user-modify-playback-state',
  'user-read-playback-state',
].join(' ');

export function getSpotifyRedirectUri() {
  if (typeof window === 'undefined') return 'https://boardroomarcade.com/games/hitster/';
  const path = window.location.pathname.endsWith('/')
    ? window.location.pathname
    : `${window.location.pathname}/`;
  return `${window.location.origin}${path}`;
}

function generateRandomString(length) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const values = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(values, (x) => chars[x % chars.length]).join('');
}

async function sha256Base64Url(plain) {
  const data = new TextEncoder().encode(plain);
  const hash = await crypto.subtle.digest('SHA-256', data);
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export async function startSpotifyLogin() {
  const verifier = generateRandomString(64);
  const challenge = await sha256Base64Url(verifier);
  localStorage.setItem(VERIFIER_KEY, verifier);

  const params = new URLSearchParams({
    client_id: SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: getSpotifyRedirectUri(),
    scope: SCOPES,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state: 'spotify-host-auth',
  });

  const authUrl = `https://accounts.spotify.com/authorize?${params.toString()}`;

  // When running inside an iframe, Spotify blocks framing via X-Frame-Options: open a popup instead.
  if (typeof window !== 'undefined' && window.self !== window.top) {
    const popup = window.open(authUrl, 'spotify_auth', 'width=520,height=720');
    if (!popup) {
      return { blocked: true };
    }
    return { popup: true };
  }

  window.location.href = authUrl;
  return { redirected: true };
}

export function loadSpotifyTokens() {
  try {
    const raw = localStorage.getItem(SPOTIFY_TOKENS_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveSpotifyTokensPayload(payload) {
  if (!payload) return null;
  try {
    localStorage.setItem(SPOTIFY_TOKENS_KEY, JSON.stringify(payload));
  } catch {
    // Ignore storage errors
  }
  return payload;
}

function saveSpotifyTokens(data) {
  const existing = loadSpotifyTokens();
  const payload = {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || existing?.refreshToken || null,
    expiresAt: Date.now() + (data.expires_in || 3600) * 1000,
  };
  return saveSpotifyTokensPayload(payload);
}

export function disconnectSpotify() {
  localStorage.removeItem(SPOTIFY_TOKENS_KEY);
  localStorage.removeItem(VERIFIER_KEY);
}

export function isSpotifyConnected() {
  const tokens = loadSpotifyTokens();
  return Boolean(tokens && (tokens.accessToken || tokens.refreshToken));
}

function notifyOpenerAndClose(payload) {
  if (typeof window === 'undefined') return false;
  if (window.opener && !window.opener.closed) {
    try {
      window.opener.postMessage(
        { type: 'HITSTER_SPOTIFY_AUTH', ...payload },
        window.location.origin
      );
    } catch {
      try {
        window.opener.postMessage({ type: 'HITSTER_SPOTIFY_AUTH', ...payload }, '*');
      } catch {
        // Ignore postMessage errors; localStorage fallback still notifies opener
      }
    }
    try {
      window.close();
    } catch {
      // Ignore close failures
    }
    return true;
  }
  return false;
}

export async function handleSpotifyCallbackIfPresent() {
  if (typeof window === 'undefined') return { handled: false };
  const params = new URLSearchParams(window.location.search);
  const code = params.get('code');
  const state = params.get('state');
  const error = params.get('error');

  if (state !== 'spotify-host-auth') return { handled: false };

  // Clean URL immediately
  window.history.replaceState({}, '', window.location.pathname);

  if (error || !code) {
    const errMsg = error || 'Spotify login was cancelled.';
    notifyOpenerAndClose({ ok: false, error: errMsg });
    return { handled: true, error: errMsg };
  }

  const verifier = localStorage.getItem(VERIFIER_KEY);
  if (!verifier) {
    const errMsg = 'Missing PKCE verifier. Please try connecting again.';
    notifyOpenerAndClose({ ok: false, error: errMsg });
    return { handled: true, error: errMsg };
  }

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      grant_type: 'authorization_code',
      code,
      redirect_uri: getSpotifyRedirectUri(),
      code_verifier: verifier,
    }),
  });

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    const errMsg = `Spotify token exchange failed (${res.status}): ${txt}`;
    notifyOpenerAndClose({ ok: false, error: errMsg });
    return { handled: true, error: errMsg };
  }

  const data = await res.json();
  const saved = saveSpotifyTokens(data);
  localStorage.removeItem(VERIFIER_KEY);
  const closedPopup = notifyOpenerAndClose({ ok: true, tokens: saved });
  return { handled: true, ok: true, closedPopup };
}

export async function getValidSpotifyAccessToken() {
  const tokens = loadSpotifyTokens();
  if (!tokens) throw new Error('Spotify is not connected.');

  if (tokens.accessToken && tokens.expiresAt && Date.now() < tokens.expiresAt - 60000) {
    return tokens.accessToken;
  }

  if (!tokens.refreshToken) {
    disconnectSpotify();
    throw new Error('Spotify session expired. Please reconnect.');
  }

  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: SPOTIFY_CLIENT_ID,
      grant_type: 'refresh_token',
      refresh_token: tokens.refreshToken,
    }),
  });

  if (!res.ok) {
    disconnectSpotify();
    throw new Error('Could not refresh Spotify session. Please reconnect.');
  }

  const data = await res.json();
  const saved = saveSpotifyTokens(data);
  return saved.accessToken;
}
