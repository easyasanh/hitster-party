import React, { useEffect, useState } from 'react';
import { Tv, Smartphone, Disc3 } from 'lucide-react';
import HostView from './components/HostView';
import PlayerView from './components/PlayerView';
import { handleSpotifyCallbackIfPresent } from './audio/spotifyAuth';
import { getInitialLang, saveLang, LOBBY_URL } from './net/lobbyHandoff';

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
    setLang(next);
    saveLang(next);
  };

  // Handle Spotify PKCE OAuth redirect back to https://hitster.hariz.co.uk/
  useEffect(() => {
    handleSpotifyCallbackIfPresent().then((res) => {
      if (res?.handled) {
        setRole('host');
        if (res.ok) {
          setPreferSpotify(true);
          setSpotifyAuthMessage(lang === 'fr' ? 'Spotify Premium connecté !' : 'Spotify Premium connected!');
        } else if (res.error) {
          setSpotifyAuthMessage(res.error);
        }
      }
    });
  }, []);

  if (role === 'host') {
    return (
      <HostView
        initialRoomCode={initial.room}
        initialAudioSource={preferSpotify ? 'spotify' : 'itunes'}
        spotifyNotice={spotifyAuthMessage}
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
      <div style={{ position: 'absolute', top: 18, right: 18, display: 'flex', gap: 6 }}>
        <button
          className="btn btn-sm"
          style={{
            background: lang === 'en' ? '#ffffff' : 'rgba(255,255,255,0.08)',
            color: lang === 'en' ? '#090a14' : '#cbd5e1',
          }}
          onClick={() => handleLangChange('en')}
        >
          EN
        </button>
        <button
          className="btn btn-sm"
          style={{
            background: lang === 'fr' ? '#ffffff' : 'rgba(255,255,255,0.08)',
            color: lang === 'fr' ? '#090a14' : '#cbd5e1',
          }}
          onClick={() => handleLangChange('fr')}
        >
          FR
        </button>
      </div>

      <div className="brand-badge">
        <Disc3 size={15} /> {lang === 'fr' ? 'Chronologie Musicale Multijoueur' : 'Multiplayer Music Timeline'}
      </div>
      <h1 className="landing-title">HITSTER PARTY</h1>
      <p className="landing-sub">
        {lang === 'fr'
          ? 'Affichez sur le grand écran, scannez sur vos téléphones, devinez le hit, placez-le dans le temps, et volez avec vos jetons !'
          : 'Open on the main screen, scan in on your phones, guess the hit, place it in time, and buzz in with a token to steal!'}
      </p>

      <div className="landing-cards">
        <button className="mode-card" onClick={() => setRole('host')}>
          <div className="mode-icon">
            <Tv size={26} />
          </div>
          <h2>{lang === 'fr' ? 'Animer sur le Grand Écran' : 'Host on The Big Screen'}</h2>
          <p>
            {lang === 'fr'
              ? 'Ouvrez sur votre ordinateur connecté à la télé. Joue la musique sans spoiler et affiche chaque chronologie.'
              : 'Open this on your laptop connected to the main screen. Plays spoiler-free music and displays every timeline.'}
          </p>
        </button>

        <button className="mode-card secondary" onClick={() => setRole('player')}>
          <div className="mode-icon">
            <Smartphone size={26} />
          </div>
          <h2>{lang === 'fr' ? 'Rejoindre sur Téléphone' : 'Join on Phone'}</h2>
          <p>
            {lang === 'fr'
              ? 'Entrez le code à 4 lettres pour juger, placer vos cartes et buzzer pour voler !'
              : 'Enter the 4-letter room code to judge, place cards on your timeline, and buzz in to steal!'}
          </p>
        </button>
      </div>

      <div style={{ marginTop: 28 }}>
        <a
          href={LOBBY_URL}
          style={{ color: '#94a3b8', fontSize: '0.9rem', textDecoration: 'underline' }}
        >
          {lang === 'fr' ? '← Retour à Boardroom Arcade' : '← Back to Boardroom Arcade'}
        </a>
      </div>
    </div>
  );
}
