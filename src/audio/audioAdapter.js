// Audio provider abstraction: iTunes Search API (default) + Spotify placeholder adapter.

const previewCache = new Map();

function normalize(str) {
  return (str || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchItunesPreviewUrl(song) {
  if (previewCache.has(song.id)) {
    return previewCache.get(song.id);
  }

  const primaryArtist = song.artist.split(/feat\.|&|,/i)[0].trim();
  const query = `${song.title} ${primaryArtist}`;
  const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=10`;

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

    const normTitle = normalize(song.title);
    const normArtist = normalize(primaryArtist);

    // Score matches to avoid karaoke/cover/live versions
    let best = results[0];
    let bestScore = -999;

    for (const item of results) {
      const t = normalize(item.trackName);
      const a = normalize(item.artistName);
      let score = 0;

      if (t === normTitle) score += 50;
      else if (t.includes(normTitle) || normTitle.includes(t)) score += 25;

      if (a === normArtist) score += 50;
      else if (a.includes(normArtist) || normArtist.includes(a)) score += 25;

      // Penalize karaoke / tribute / cover / live versions
      const rawLower = `${item.trackName} ${item.artistName} ${item.collectionName || ''}`.toLowerCase();
      if (/karaoke|tribute|cover|made famous|instrumental|acoustic|live at|remix/.test(rawLower)) {
        score -= 40;
      }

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
    this.audio.src = previewUrl;
    this.audio.currentTime = 0;

    // Wait briefly until audio metadata/canplay is ready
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
        resolve(); // proceed even if slow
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
    if (!this.audio.src) return;
    if (this.audio.ended) {
      this.audio.currentTime = 0;
    }
    await this.audio.play();
  }

  pause() {
    this.audio.pause();
  }

  async replay() {
    if (!this.audio.src) return;
    this.audio.currentTime = 0;
    await this.audio.play();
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

export class SpotifyAudioProvider {
  constructor() {
    this.name = 'spotify';
  }
  setListeners() {}
  async loadTrack() {
    throw new Error('Spotify Web Playback SDK integration is not configured yet.');
  }
  async play() {}
  pause() {}
  async replay() {}
  stop() {}
  destroy() {}
}

export function createAudioProvider(type = 'itunes') {
  if (type === 'spotify') return new SpotifyAudioProvider();
  return new ITunesAudioProvider();
}
