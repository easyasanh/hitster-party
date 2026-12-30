// Audio provider abstraction: iTunes Search API (30s previews) + Spotify Web Playback SDK (full tracks).
import { getValidSpotifyAccessToken } from './spotifyAuth';

const previewCache = new Map();
const spotifyUriCache = new Map();

function stripAccents(str) {
  return (str || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalize(str) {
  return stripAccents(str)
    .toLowerCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeFull(str) {
  return stripAccents(str)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const HARD_REJECT_RE =
  /\b(karaoke|tribute|cover|made famous|originally performed|in the style of|soundalike|kidz bop|lullaby|music box|instrumental|backing track|arr\.|arranged for|piano version|guitar version|violin|cello|orchestral|symphony|ringtone|8-bit|chiptune)\b/i;

const VARIANT_PENALTY_RE =
  /\b(live|tiny desk|unplugged|sessions?|tour|concert|acoustic|stripped|a\s*cappella|acapella|remix|club mix|extended|dub mix|sped up|slowed|reverb|nightcore|8d|lo-?fi|mashup|medley|demo|commentary|interview|symphonic|bossa nova|jazz version|metal version|rock version|dance mix|megamix|workout|fitness)\b/i;

function scoreTrackMatch(song, candidateTitle, candidateArtist, extraRaw = '', releaseYear = null, popularity = 0) {
  const primaryArtist = song.artist.split(/feat\.|ft\.|&|,|\bx\b/i)[0].trim();
  const normTitle = normalize(song.title);
  const normArtist = normalizeFull(primaryArtist);
  const fullSongArtist = normalizeFull(song.artist);
  const t = normalize(candidateTitle);
  const tFull = normalizeFull(candidateTitle);
  const a = normalizeFull(candidateArtist);

  let score = 0;

  // Title matching
  if (t === normTitle) {
    score += 60;
    // Clean studio title bonus (no extra parenthetical/bracketed version tags)
    if (tFull === normTitle) score += 20;
  } else if (t.startsWith(normTitle) || normTitle.startsWith(t)) {
    score += 35;
  } else if (t.includes(normTitle) || normTitle.includes(t)) {
    score += 20;
  } else {
    score -= 40;
  }

  // Artist matching
  if (a === fullSongArtist || a === normArtist) {
    score += 60;
  } else if (a.includes(normArtist) || normArtist.includes(a)) {
    score += 40;
  } else {
    score -= 90;
  }

  // Strip words that legitimately belong to the song's own title (e.g. "Live Forever", "Acoustic")
  const titleWords = new Set(normTitle.split(' ').filter((w) => w.length >= 3));
  const variantInspect = stripAccents(`${candidateTitle} ${extraRaw}`)
    .toLowerCase()
    .split(/\s+/)
    .filter((tok) => !titleWords.has(tok.replace(/[^a-z0-9]/g, '')))
    .join(' ');

  if (HARD_REJECT_RE.test(variantInspect) || HARD_REJECT_RE.test(candidateArtist || '')) {
    score -= 100;
  }
  if (VARIANT_PENALTY_RE.test(variantInspect)) {
    score -= 75;
  }

  // Release year proximity bonus (strongly favors original studio release over later live tours)
  if (Number.isFinite(releaseYear) && Number.isFinite(song.year)) {
    const diff = Math.abs(releaseYear - song.year);
    if (diff <= 1) score += 25;
    else if (diff <= 2) score += 12;
    else if (diff >= 5) score -= 8;
  }

  // Popularity tie-breaker (Spotify)
  if (Number.isFinite(popularity) && popularity > 0) {
    score += popularity * 0.2;
  }

  return score;
}

async function fetchItunesPreviewUrl(song) {
  if (previewCache.has(song.id)) {
    return previewCache.get(song.id);
  }

  const primaryArtist = song.artist.split(/feat\.|ft\.|&|,|\bx\b/i)[0].trim();
  const query = `${song.title} ${primaryArtist}`;
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=15`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 7000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) throw new Error(`iTunes HTTP ${res.status}`);
    const data = await res.json();
    const results = (data.results || []).filter((r) => r.previewUrl);

    if (!results.length) {
      throw new Error(`No preview available for ${song.title}`);
    }

    let best = results[0];
    let bestScore = -999;

    for (const item of results) {
      const relYear = item.releaseDate ? Number(String(item.releaseDate).slice(0, 4)) : null;
      const score = scoreTrackMatch(
        song,
        item.trackName,
        item.artistName,
        item.collectionName || '',
        relYear
      );
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }

    previewCache.set(song.id, best.previewUrl);
    return best.previewUrl;
  } finally {
    clearTimeout(timeout);
  }
}

export class ITunesAudioProvider {
  constructor() {
    this.name = 'itunes';
    this.audio = new Audio();
    this.audio.crossOrigin = 'anonymous';
    this.audio.preload = 'auto';
    this.listeners = {
      onStateChange: null,
      onProgress: null,
    };

    this.audio.addEventListener('play', () => this._emitState());
    this.audio.addEventListener('pause', () => this._emitState());
    this.audio.addEventListener('ended', () => this._emitState());
    this.audio.addEventListener('timeupdate', () => {
      if (this.listeners.onProgress && this.audio.duration) {
        this.listeners.onProgress({
          currentTime: this.audio.currentTime,
          duration: this.audio.duration,
          progress: this.audio.currentTime / this.audio.duration,
        });
      }
    });
  }

  _emitState() {
    if (this.listeners.onStateChange) {
      this.listeners.onStateChange({
        isPlaying: !this.audio.paused && !this.audio.ended,
        ended: this.audio.ended,
      });
    }
  }

  setListeners({ onStateChange, onProgress }) {
    this.listeners.onStateChange = onStateChange;
    this.listeners.onProgress = onProgress;
  }

  async loadTrack(song) {
    this.stop();
    const previewUrl = await fetchItunesPreviewUrl(song);
    this.lastPreviewUrl = previewUrl;
    this.audio.src = previewUrl;
    this.audio.currentTime = 0;

    await new Promise((resolve, reject) => {
      const onReady = () => {
        cleanup();
        resolve();
      };
      const onErr = () => {
        cleanup();
        reject(new Error('Audio element failed to load preview'));
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve();
      }, 4500);
      const cleanup = () => {
        clearTimeout(timer);
        this.audio.removeEventListener('canplay', onReady);
        this.audio.removeEventListener('error', onErr);
      };
      this.audio.addEventListener('canplay', onReady);
      this.audio.addEventListener('error', onErr);
      this.audio.load();
    });

    return { previewUrl };
  }

  async play() {
    if (!this.audio.src && !this.lastPreviewUrl) return;
    if (this.audio.ended || !this.audio.src) {
      await this.replay();
      return;
    }
    await this.audio.play();
    this._emitState();
  }

  pause() {
    this.audio.pause();
    this._emitState();
  }

  async replay() {
    const src = this.audio.src || this.lastPreviewUrl;
    if (!src) return;
    this.audio.pause();
    if (this.audio.src !== src) {
      this.audio.src = src;
    }
    if (this.audio.ended || this.audio.readyState < 2) {
      this.audio.load();
    } else {
      try {
        this.audio.currentTime = 0;
      } catch {
        this.audio.load();
      }
    }
    this.listeners.onProgress?.({ currentTime: 0, duration: this.audio.duration || 30, progress: 0 });
    try {
      await this.audio.play();
    } catch {
      this.audio.src = src;
      this.audio.load();
      await this.audio.play();
    }
    this._emitState();
  }

  async skipForward() {
    // 30s clips don't need skip forward
  }

  stop() {
    this.audio.pause();
    this.audio.currentTime = 0;
    this._emitState();
  }

  destroy() {
    this.stop();
    this.audio.src = '';
  }
}

// ================= SPOTIFY WEB PLAYBACK SDK PROVIDER =================
let spotifySdkPromise = null;

function loadSpotifySdk() {
  if (typeof window === 'undefined') return Promise.reject(new Error('No window'));
  if (window.Spotify && window.Spotify.Player) return Promise.resolve(window.Spotify);
  if (spotifySdkPromise) return spotifySdkPromise;

  spotifySdkPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Timed out loading Spotify Web Playback SDK')), 12000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      clearTimeout(timeout);
      resolve(window.Spotify);
    };
    const script = document.createElement('script');
    script.src = 'https://sdk.scdn.co/spotify-player.js';
    script.async = true;
    script.onerror = () => {
      clearTimeout(timeout);
      reject(new Error('Failed to load Spotify SDK script'));
    };
    document.body.appendChild(script);
  });
  return spotifySdkPromise;
}

async function fetchSpotifyTrackUri(song, accessToken) {
  if (spotifyUriCache.has(song.id)) {
    return spotifyUriCache.get(song.id);
  }

  const primaryArtist = song.artist.split(/feat\.|&|,/i)[0].trim();
  const query = `${song.title} ${primaryArtist}`;
  const url = `https://api.spotify.com/v1/search?q=${encodeURIComponent(query)}&type=track&limit=12`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!res.ok) throw new Error(`Spotify search failed (${res.status})`);
  const data = await res.json();
  const items = data.tracks?.items || [];
  if (!items.length) throw new Error(`No Spotify track found for ${song.title}`);

  let best = items[0];
  let bestScore = -999;

  for (const item of items) {
    const artistNames = (item.artists || []).map((a) => a.name).join(' ');
    const relYear = item.album?.release_date ? Number(String(item.album.release_date).slice(0, 4)) : null;
    const score = scoreTrackMatch(
      song,
      item.name,
      artistNames,
      item.album?.name || '',
      relYear,
      item.popularity || 0
    );
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }

  spotifyUriCache.set(song.id, best.uri);
  return best.uri;
}

export class SpotifyAudioProvider {
  constructor() {
    this.name = 'spotify';
    this.player = null;
    this.deviceId = null;
    this.initPromise = null;
    this.currentTrackUri = null;
    this.startedCurrentTrack = false;
    this.lastPositionMs = 0;
    this.lastDurationMs = 0;
    this.isPlaying = false;
    this.pollTimer = null;
    this.listeners = {
      onStateChange: null,
      onProgress: null,
    };
  }

  setListeners({ onStateChange, onProgress }) {
    this.listeners.onStateChange = onStateChange;
    this.listeners.onProgress = onProgress;
  }

  async _ensurePlayer() {
    if (this.player && this.deviceId) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      const Spotify = await loadSpotifySdk();
      // Validate token before creating player
      await getValidSpotifyAccessToken();

      await new Promise((resolve, reject) => {
        const player = new Spotify.Player({
          name: 'Hitster Party Main Screen',
          getOAuthToken: (cb) => {
            getValidSpotifyAccessToken()
              .then((t) => cb(t))
              .catch(() => cb(''));
          },
          volume: 0.9,
        });

        const timeout = setTimeout(() => {
          reject(new Error('Spotify player took too long to initialize.'));
        }, 12000);

        player.addListener('ready', ({ device_id }) => {
          clearTimeout(timeout);
          this.deviceId = device_id;
          resolve();
        });

        player.addListener('not_ready', () => {
          this.deviceId = null;
        });

        player.addListener('initialization_error', ({ message }) => {
          clearTimeout(timeout);
          reject(new Error(message));
        });

        player.addListener('authentication_error', ({ message }) => {
          clearTimeout(timeout);
          reject(new Error(`Spotify auth error: ${message}`));
        });

        player.addListener('account_error', ({ message }) => {
          clearTimeout(timeout);
          reject(new Error(`Spotify Premium required: ${message}`));
        });

        player.addListener('player_state_changed', (st) => {
          if (!st) return;
          this.isPlaying = !st.paused;
          this.lastPositionMs = st.position || 0;
          this.lastDurationMs = st.duration || 0;

          this.listeners.onStateChange?.({
            isPlaying: this.isPlaying,
            ended: st.paused && st.position === 0 && st.track_window?.previous_tracks?.length > 0,
          });

          if (this.lastDurationMs > 0) {
            this.listeners.onProgress?.({
              currentTime: this.lastPositionMs / 1000,
              duration: this.lastDurationMs / 1000,
              progress: this.lastPositionMs / this.lastDurationMs,
            });
          }
        });

        this.player = player;
        player.connect();
      });

      this.pollTimer = setInterval(async () => {
        if (!this.player || !this.isPlaying) return;
        const st = await this.player.getCurrentState().catch(() => null);
        if (st && st.duration > 0) {
          this.lastPositionMs = st.position;
          this.lastDurationMs = st.duration;
          this.listeners.onProgress?.({
            currentTime: st.position / 1000,
            duration: st.duration / 1000,
            progress: st.position / st.duration,
          });
        }
      }, 500);
    })();

    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = null;
      throw err;
    }
  }

  async loadTrack(song) {
    await this._ensurePlayer();
    this.stop();
    const token = await getValidSpotifyAccessToken();
    const uri = await fetchSpotifyTrackUri(song, token);
    this.currentTrackUri = uri;
    this.startedCurrentTrack = false;
    this.lastPositionMs = 0;
    this.listeners.onProgress?.({ currentTime: 0, duration: 1, progress: 0 });
    return { uri };
  }

  async play() {
    if (!this.currentTrackUri) return;
    await this._ensurePlayer();
    if (this.player?.activateElement) {
      await this.player.activateElement().catch(() => {});
    }

    if (!this.startedCurrentTrack) {
      const token = await getValidSpotifyAccessToken();
      const res = await fetch(
        `https://api.spotify.com/v1/me/player/play?device_id=${encodeURIComponent(this.deviceId)}`,
        {
          method: 'PUT',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            uris: [this.currentTrackUri],
            position_ms: 0,
          }),
        }
      );
      if (!res.ok) {
        throw new Error(`Spotify playback failed (${res.status})`);
      }
      this.startedCurrentTrack = true;
    } else {
      await this.player.resume();
    }
  }

  pause() {
    this.player?.pause().catch(() => {});
  }

  async replay() {
    if (!this.currentTrackUri) return;
    await this._ensurePlayer();
    if (this.startedCurrentTrack && this.player) {
      try {
        await this.player.seek(0);
        await this.player.resume();
        this.listeners.onProgress?.({
          currentTime: 0,
          duration: (this.lastDurationMs || 1) / 1000,
          progress: 0,
        });
        return;
      } catch {
        // Fall back to fresh play request below
      }
    }
    this.startedCurrentTrack = false;
    await this.play();
  }

  async skipForward(ms = 30000) {
    if (!this.player || !this.startedCurrentTrack) return;
    const st = await this.player.getCurrentState().catch(() => null);
    if (!st) return;
    const target = Math.min(st.duration - 5000, (st.position || 0) + ms);
    if (target > 0) {
      await this.player.seek(target).catch(() => {});
    }
  }

  stop() {
    this.isPlaying = false;
    this.startedCurrentTrack = false;
    this.player?.pause().catch(() => {});
    this.listeners.onStateChange?.({ isPlaying: false, ended: false });
  }

  destroy() {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.stop();
    if (this.player) {
      this.player.disconnect();
      this.player = null;
    }
    this.deviceId = null;
    this.initPromise = null;
  }
}

export function createAudioProvider(type = 'itunes') {
  if (type === 'spotify') return new SpotifyAudioProvider();
  return new ITunesAudioProvider();
}
