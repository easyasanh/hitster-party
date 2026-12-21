import React, { useState } from 'react';
import { Tv, Smartphone, Disc3 } from 'lucide-react';
import HostView from './components/HostView';
import PlayerView from './components/PlayerView';

function getInitialRoomFromUrl() {
  if (typeof window === 'undefined') return '';
  const params = new URLSearchParams(window.location.search);
  return (params.get('room') || '').toUpperCase().trim();
}

export default function App() {
  const urlRoom = getInitialRoomFromUrl();
  const [role, setRole] = useState(urlRoom ? 'player' : 'landing');

  if (role === 'host') {
    return <HostView onBack={() => setRole('landing')} />;
  }

  if (role === 'player') {
    return (
      <PlayerView
        initialRoomCode={urlRoom}
        onBack={() => {
          // Strip ?room= from URL when going back
          if (window.location.search) {
            window.history.replaceState({}, '', window.location.pathname);
          }
          setRole('landing');
        }}
      />
    );
  }

  return (
    <div className="landing">
      <div className="brand-badge">
        <Disc3 size={15} /> Multiplayer Music Timeline
      </div>
      <h1 className="landing-title">HITSTER PARTY</h1>
      <p className="landing-sub">
        Cast the projector, scan in on your phones, guess the hit, place it in time — and buzz in with a token to steal!
      </p>

      <div className="landing-cards">
        <button className="mode-card" onClick={() => setRole('host')}>
          <div className="mode-icon">
            <Tv size={26} />
          </div>
          <h2>Host on Projector</h2>
          <p>
            Open this on your laptop connected to the TV or projector. Plays spoiler-free music and displays every timeline.
          </p>
        </button>

        <button className="mode-card secondary" onClick={() => setRole('player')}>
          <div className="mode-icon">
            <Smartphone size={26} />
          </div>
          <h2>Join on Phone</h2>
          <p>
            Enter the 4-letter room code to judge, place cards on your timeline, and buzz in to steal!
          </p>
        </button>
      </div>
    </div>
  );
}
