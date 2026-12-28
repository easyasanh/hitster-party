import React, { useEffect, useState } from 'react';
import { Monitor, Smartphone, Disc3 } from 'lucide-react';
import HostView from './components/HostView';
import PlayerView from './components/PlayerView';
import { handleSpotifyCallbackIfPresent } from './audio/spotifyAuth';
import { getInitialLang, saveLang, LOBBY_URL } from './net/lobbyHandoff';
import { getT } from './i18n';

function getUrlParams() {
  if (typeof window === 'undefined') return {};
  const params = new URLSearchParams(window.location.search);
  return {
    host: params.get('host') === '1',
    room: (params.get('room') || '').toUpperCase().trim(),
    pid: params.get('pid') || '',
    name: params.get('name') || '',
    color: params.get('color') || '',
    fromLobby: params.get('from') === 'lobby',
    embed: params.get('embed') === '1',
  };
}

export default function App() {
  const initial = getUrlParams();
  const [lang, setLang] = useState(getInitialLang);
  const [role, setRole] = useState(() => {
    if (initial.host) return 'host';
    if (initial.room) return 'player';
    return 'landing';
  });
  const [spotifyAuthMessage, setSpotifyAuthMessage] = useState(null);
  const [preferSpotify, setPreferSpotify] = useState(false);

  const handleLangChange = (next) => {
    if (next !== 'en' && next !== 'fr') return;
    setLang(next);
    saveLang(next);
  };

  // Live language sync from Boardroom Arcade parent shell without reloading iframe
  useEffect(() => {
    const onMessage = (e) => {
      if (e.data?.type === 'HARIZ_SET_LANG' && (e.data.lang === 'en' || e.data.lang === 'fr')) {
        setLang(e.data.lang);
        saveLang(e.data.lang);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Handle Spotify PKCE OAuth callback (both standalone redirect and embedded popup flow)
  useEffect(() => {
    handleSpotifyCallbackIfPresent().then((res) => {
      if (res?.handled) {
        if (res.closedPopup) return;
        setRole('host');
        if (res.ok) {
          setPreferSpotify(true);
          setSpotifyAuthMessage(getT(lang).spotifyConnectedNotice);
        } else if (res.error) {
          setSpotifyAuthMessage(res.error);
        }
      }
    });
  }, []);

  const t = getT(lang);

  if (role === 'host') {
    return (
      <HostView
        initialRoomCode={initial.room}
        initialAudioSource={preferSpotify ? 'spotify' : 'itunes'}
        spotifyNotice={spotifyAuthMessage}
        isEmbedded={initial.embed}
        lang={lang}
        onLangChange={handleLangChange}
        onBack={() => {
          setSpotifyAuthMessage(null);
          if (window.self !== window.top) {
            window.parent.postMessage({ type: 'HARIZ_RETURN_LOBBY' }, '*');
            return;
          }
          if (initial.fromLobby) {
            window.location.href = `${LOBBY_URL}/?host=1&room=${encodeURIComponent(initial.room)}&lang=${lang}`;
            return;
          }
          setRole('landing');
        }}
      />
    );
  }

  if (role === 'player') {
    return (
      <PlayerView
        initialRoomCode={initial.room}
        initialPid={initial.pid}
        initialName={initial.name}
        initialColor={initial.color}
        fromLobby={initial.fromLobby}
        isEmbedded={initial.embed}
        lang={lang}
        onLangChange={handleLangChange}
        onBack={() => {
          if (window.location.search) {
            window.history.replaceState({}, '', window.location.pathname);
          }
          setRole('landing');
        }}
      />
    );
  }

  return (
    <div className="landing" style={{ position: 'relative' }}>
      <div className="landing-lang-row">
        <button
          className={`btn btn-sm ${lang === 'en' ? 'btn-gold' : ''}`}
          onClick={() => handleLangChange('en')}
        >
          EN
        </button>
        <button
          className={`btn btn-sm ${lang === 'fr' ? 'btn-gold' : ''}`}
          onClick={() => handleLangChange('fr')}
        >
          FR
        </button>
      </div>

      <div className="brand-badge">
        <Disc3 size={15} /> {t.brandTag}
      </div>
      <h1 className="landing-title">HITSTER PARTY</h1>
      <p className="landing-sub">{t.landingSub}</p>

      <div className="landing-cards">
        <button className="mode-card" onClick={() => setRole('host')}>
          <div className="mode-icon">
            <Monitor size={26} />
          </div>
          <h2>{t.hostTitle}</h2>
          <p>{t.hostDesc}</p>
        </button>

        <button className="mode-card secondary" onClick={() => setRole('player')}>
          <div className="mode-icon">
            <Smartphone size={26} />
          </div>
          <h2>{t.joinTitle}</h2>
          <p>{t.joinDesc}</p>
        </button>
      </div>

      <div style={{ marginTop: 28 }}>
        <a href={LOBBY_URL} className="landing-back-link">
          {t.backToArcade}
        </a>
      </div>
    </div>
  );
}
