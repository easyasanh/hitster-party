import React, { useEffect, useRef, useState } from 'react';
import {
  Disc3,
  Scale,
  Zap,
  Check,
  X,
  Star,
  SkipForward,
  RefreshCw,
  LogOut,
  ArrowRight,
  Trophy,
  Plus,
} from 'lucide-react';
import { PHASES, AVATAR_COLORS } from '../game/engine';
import {
  ClientNetwork,
  saveSession,
  loadSession,
  clearSession,
  generatePlayerId,
} from '../net/peerClient';
import { LOBBY_URL } from '../net/lobbyHandoff';

export default function PlayerView({
  initialRoomCode,
  initialPid = '',
  initialName = '',
  initialColor = '',
  fromLobby = false,
  lang = 'en',
  onLangChange,
  onBack,
}) {
  const existing = loadSession();

  const [roomCode, setRoomCode] = useState(
    (initialRoomCode || existing?.roomCode || '').toUpperCase()
  );
  const [name, setName] = useState(initialName || existing?.name || '');
  const [color, setColor] = useState(
    initialColor || existing?.color || AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)]
  );
  const langRef = useRef(lang);
  langRef.current = lang;
  const [joined, setJoined] = useState(false);
  const [status, setStatus] = useState('idle'); // idle | connecting | connected | reconnecting | not_found
  const [view, setView] = useState(null);
  const [selectedSlot, setSelectedSlot] = useState(null);
  const [stealSecsLeft, setStealSecsLeft] = useState(0);

  const clientRef = useRef(null);

  // Auto-reconnect if launched from lobby OR if saved session matches the URL room
  useEffect(() => {
    if (initialRoomCode && initialPid && initialName) {
      connectToRoom(initialRoomCode, initialName, initialColor || color, initialPid);
    } else if (
      existing &&
      existing.roomCode &&
      existing.name &&
      (!initialRoomCode || existing.roomCode === initialRoomCode.toUpperCase())
    ) {
      connectToRoom(existing.roomCode, existing.name, existing.color, existing.playerId);
    }
    return () => {
      clientRef.current?.destroy();
    };
  }, []);

  // Reset slot selection whenever phase changes
  useEffect(() => {
    setSelectedSlot(null);
  }, [view?.phase, view?.round]);

  // Local countdown display during steal window
  useEffect(() => {
    if (view?.phase !== PHASES.STEAL_WINDOW || !view?.stealEndsAt) {
      setStealSecsLeft(0);
      return;
    }
    const tick = () => {
      setStealSecsLeft(Math.max(0, Math.ceil((view.stealEndsAt - Date.now()) / 1000)));
    };
    tick();
    const id = setInterval(tick, 150);
    return () => clearInterval(id);
  }, [view?.phase, view?.stealEndsAt]);

  const connectToRoom = (code, playerName, playerColor, existingPlayerId) => {
    const cleanCode = code.toUpperCase().trim();
    const cleanName = playerName.trim();
    if (!cleanCode || !cleanName) return;

    const playerId = existingPlayerId || generatePlayerId();
    saveSession({ roomCode: cleanCode, playerId, name: cleanName, color: playerColor });

    clientRef.current?.destroy();
    setJoined(true);
    setStatus('connecting');

    clientRef.current = new ClientNetwork({
      roomCode: cleanCode,
      playerId,
      name: cleanName,
      color: playerColor,
      fromLobby,
      onStatusChange: (s) => setStatus(s),
      onState: (nextView) => setView(nextView),
      onReturnLobby: (msg) => {
        if (window.location.search.includes('embed=1') || window.parent !== window) {
          window.parent.postMessage({ type: 'HARIZ_RETURN_LOBBY' }, '*');
          return;
        }
        const base = msg?.lobbyUrl || LOBBY_URL;
        window.location.href = `${base}/?room=${encodeURIComponent(cleanCode)}&pid=${encodeURIComponent(
          playerId
        )}&name=${encodeURIComponent(cleanName)}&color=${encodeURIComponent(
          playerColor
        )}&lang=${encodeURIComponent(langRef.current)}`;
      },
      onKicked: () => {
        setJoined(false);
        setView(null);
        setStatus('idle');
        alert('You were removed from the room by the host.');
      },
    });
  };

  const handleJoinSubmit = (e) => {
    e.preventDefault();
    connectToRoom(roomCode, name, color, null);
  };

  const handleLeave = () => {
    clearSession();
    clientRef.current?.destroy();
    setJoined(false);
    setView(null);
    setStatus('idle');
  };

  const send = (action, payload = {}) => {
    clientRef.current?.sendAction(action, payload);
  };

  const handleSelectSlot = (idx) => {
    setSelectedSlot(idx);
    send('PREVIEW_SLOT', { slotIndex: idx });
  };

  const handleConfirmSlot = () => {
    if (selectedSlot === null) return;
    send('CONFIRM_SLOT', { slotIndex: selectedSlot });
  };

  // ================= JOIN FORM =================
  if (!joined) {
    return (
      <div className="phone-shell" style={{ justifyContent: 'center' }}>
        <div className="phone-card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <div className="logo-inline">
              <Disc3 size={24} color="#ff2d78" />
              <span>Join Party</span>
            </div>
            <button className="btn btn-sm" onClick={onBack}>
              Back
            </button>
          </div>

          <form onSubmit={handleJoinSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <label className="config-label">4-Letter Room Code</label>
              <input
                className="input-field code-input"
                maxLength={4}
                placeholder="ABCD"
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                required
              />
            </div>

            <div>
              <label className="config-label">Your Name</label>
              <input
                className="input-field"
                maxLength={18}
                placeholder=""
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>

            <div>
              <label className="config-label">Pick Your Color</label>
              <div className="color-swatches">
                {AVATAR_COLORS.map((c) => (
                  <button
                    type="button"
                    key={c}
                    className={`swatch ${color === c ? 'selected' : ''}`}
                    style={{ background: c }}
                    onClick={() => setColor(c)}
                  />
                ))}
              </div>
            </div>

            <button className="btn btn-primary btn-lg" type="submit">
              Join Room
            </button>
          </form>
        </div>
      </div>
    );
  }

  // ================= CONNECTED / GAME VIEW =================
  const me = view?.me;
  const myTimeline = me?.timeline || [];
  const isPlacing =
    (view?.phase === PHASES.PLACING && view?.isActive) ||
    (view?.phase === PHASES.STEAL_PLACING && view?.isStealer);

  const canStealNow =
    view?.phase === PHASES.STEAL_WINDOW &&
    !view?.isActive &&
    !view?.isJudge &&
    (me?.tokens || 0) >= 1;

  return (
    <div className="phone-shell">
      {/* Sticky Top Header */}
      <div className="phone-header">
        <div className="player-ident">
          <span className="avatar-dot" style={{ background: me?.color || color }} />
          <span>{me?.name || name}</span>
          <span className={`status-dot ${status === 'connected' ? '' : 'offline'}`} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', fontSize: '0.9rem', fontWeight: 700 }}>
          {me && (
            <>
              <span>🎵 {myTimeline.length}/{view?.config?.cardsToWin}</span>
              <span>🪙 {me.tokens}</span>
            </>
          )}
          <button className="btn btn-sm" onClick={handleLeave} title="Leave room">
            <LogOut size={14} />
          </button>
        </div>
      </div>

      {/* Connection Banner */}
      {status !== 'connected' && (
        <div className="phone-card" style={{ borderColor: '#ffb800', textAlign: 'center' }}>
          <strong style={{ color: '#ffb800' }}>
            {status === 'not_found'
              ? `Room "${roomCode}" not found!`
              : 'Connecting to main screen host...'}
          </strong>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            <button className="btn btn-sm btn-gold" onClick={() => clientRef.current?.reconnect()}>
              <RefreshCw size={14} /> Retry
            </button>
            <button className="btn btn-sm" onClick={handleLeave}>
              Change Room
            </button>
          </div>
        </div>
      )}

      {/* LOBBY WAITING */}
      {view?.phase === PHASES.LOBBY && (
        <div className="phone-card" style={{ textAlign: 'center' }}>
          <Disc3 size={44} color="#00e5a0" style={{ margin: '0 auto' }} />
          <h2 style={{ margin: 0 }}>You're in Room {view.roomCode}!</h2>
          <p style={{ margin: 0, color: '#94a3b8' }}>
            Waiting for the host to start the game on the main screen. Keep your phone awake!
          </p>
          <div style={{ fontSize: '0.85rem', color: '#cbd5e1' }}>
            {view.players.length} player{view.players.length === 1 ? '' : 's'} connected
          </div>
        </div>
      )}

      {/* LOADING SONG */}
      {view?.phase === PHASES.LOADING_SONG && (
        <div className="phone-card" style={{ textAlign: 'center' }}>
          <h3 style={{ margin: 0 }}>Cueing up Round {view.round}...</h3>
          <p style={{ margin: 0, color: '#94a3b8' }}>Eyes on the main screen!</p>
        </div>
      )}

      {/* ================= JUDGE SCREEN ================= */}
      {view?.isJudge &&
        view.phase !== PHASES.LOBBY &&
        view.phase !== PHASES.LOADING_SONG &&
        view.phase !== PHASES.GAME_OVER && (
          <div className="phone-card" style={{ borderColor: '#a855f7' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem', color: '#d8b4fe', fontWeight: 800 }}>
              <Scale size={18} /> YOU ARE THE JUDGE — DON'T SHOW YOUR SCREEN!
            </div>

            {(view.secretCard || view.revealedCard) && (
              <div className="judge-secret">
                <div className="secret-year">{(view.secretCard || view.revealedCard).year}</div>
                <div className="secret-title">{(view.secretCard || view.revealedCard).title}</div>
                <div className="secret-artist">{(view.secretCard || view.revealedCard).artist}</div>
              </div>
            )}

            {view.phase === PHASES.LISTENING && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div style={{ textAlign: 'center', fontSize: '0.9rem', color: '#cbd5e1' }}>
                  Score <strong>{view.activePlayerName}</strong>'s guess:
                </div>
                <button
                  className="btn btn-mint btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'right' })}
                >
                  <Check size={20} /> Right (Title OR Artist)
                </button>
                <button
                  className="btn btn-gold btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'token' })}
                >
                  <Star size={20} /> Right + Token (Both / Exact Year)
                </button>
                <button
                  className="btn btn-danger btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'wrong' })}
                >
                  <X size={20} /> Wrong
                </button>
              </div>
            )}

            {view.phase === PHASES.PLACING && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <p style={{ textAlign: 'center', color: '#94a3b8', margin: 0 }}>
                  Waiting for <strong>{view.activePlayerName}</strong> to place the card on their timeline...
                </p>
                {view.config?.gameMode === 'traditional' && (
                  <button
                    className="btn btn-gold btn-lg"
                    disabled={view.bonusAwardedThisTurn}
                    onClick={() => send('AWARD_BONUS_TOKEN')}
                  >
                    <Star size={20} />
                    {view.bonusAwardedThisTurn
                      ? 'Bonus Token Awarded!'
                      : 'Award +1 Token (Named Song + Artist)'}
                  </button>
                )}
              </div>
            )}

            {view.phase === PHASES.STEAL_WINDOW && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <p style={{ textAlign: 'center', color: '#ffb800', margin: 0, fontWeight: 700 }}>
                  ⚡ {view.stealReason === 'TRADITIONAL_CHALLENGE' ? 'Challenge Window' : 'Steal Window'} open ({stealSecsLeft}s)...
                </p>
                {view.stealReason === 'TRADITIONAL_CHALLENGE' && (
                  <button
                    className="btn btn-primary"
                    onClick={() => send('SKIP_CHALLENGE_WINDOW')}
                  >
                    No Challenge — Reveal Now
                  </button>
                )}
              </div>
            )}

            {view.phase === PHASES.STEAL_JUDGING && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div style={{ textAlign: 'center', fontSize: '0.95rem', color: '#ffb800', fontWeight: 700 }}>
                  ⚡ {view.stealerName} buzzed in! Did they get Title or Artist?
                </div>
                <button
                  className="btn btn-mint btn-lg"
                  onClick={() => send('STEAL_JUDGE_DECISION', { decision: 'right' })}
                >
                  <Check size={20} /> Stealer Got It!
                </button>
                <button
                  className="btn btn-danger btn-lg"
                  onClick={() => send('STEAL_JUDGE_DECISION', { decision: 'wrong' })}
                >
                  <X size={20} /> Stealer Wrong
                </button>
              </div>
            )}

            {view.phase === PHASES.STEAL_PLACING && (
              <p style={{ textAlign: 'center', color: '#ffb800', margin: 0 }}>
                Waiting for <strong>{view.stealerName}</strong> to place the stolen card...
              </p>
            )}

            {view.phase === PHASES.REVEAL && (
              <button className="btn btn-primary btn-lg" onClick={() => send('NEXT_TURN')}>
                Next Turn <ArrowRight size={20} />
              </button>
            )}
          </div>
        )}

      {/* ================= ACTIVE PLAYER: LISTENING ================= */}
      {view?.isActive && view.phase === PHASES.LISTENING && (
        <div className="phone-card" style={{ borderColor: '#ff2d78', textAlign: 'center' }}>
          <div className="pill pill-active" style={{ alignSelf: 'center' }}>
            YOUR TURN
          </div>
          <h2 style={{ margin: 0 }}>🎧 Listen & Guess Aloud!</h2>
          <p style={{ margin: 0, color: '#94a3b8' }}>
            Name the <strong>Song Title</strong> or <strong>Artist</strong> to place the card. Get <strong>both</strong> (or exact year) for a bonus token!
          </p>

          <button
            className="btn"
            disabled={(me?.tokens || 0) < 1}
            onClick={() => send('SKIP_SONG')}
          >
            <SkipForward size={18} /> Skip / Redraw Song (1 🪙)
          </button>
        </div>
      )}

      {/* ================= PLACEMENT UI (ACTIVE OR STEALER) ================= */}
      {isPlacing && (
        <div className="phone-card" style={{ borderColor: '#00e5a0' }}>
          <h2 style={{ margin: 0, textAlign: 'center' }}>
            {view.isStealer ? '⚡ Place the Stolen Card!' : '🎯 Place Card in Your Timeline!'}
          </h2>
          <p style={{ margin: 0, textAlign: 'center', color: '#94a3b8', fontSize: '0.9rem' }}>
            {view.config?.gameMode === 'traditional' && !view.isStealer
              ? 'Listen & tap where this song belongs in time. Say Song + Artist aloud for a Bonus Token!'
              : 'Tap where this song belongs chronologically. Same-year ties count either way!'}
          </p>

          {view.config?.gameMode === 'traditional' && !view.isStealer && (
            <button
              className="btn btn-sm"
              disabled={(me?.tokens || 0) < 1}
              onClick={() => send('SKIP_SONG')}
            >
              <SkipForward size={16} /> Skip / Redraw Song (1 🪙)
            </button>
          )}

          <div className="placement-list">
            <button
              className={`slot-btn ${selectedSlot === 0 ? 'selected' : ''}`}
              onClick={() => handleSelectSlot(0)}
            >
              <Plus size={16} />
              {myTimeline.length === 0 ? 'Place First Card Here' : `Before ${myTimeline[0].year}`}
            </button>

            {myTimeline.map((card, idx) => (
              <React.Fragment key={`${card.id}-${idx}`}>
                <div className="mini-card-row">
                  <div className="mini-card-year">{card.year}</div>
                  <div style={{ overflow: 'hidden' }}>
                    <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {card.title}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: '#94a3b8' }}>{card.artist}</div>
                  </div>
                </div>

                <button
                  className={`slot-btn ${selectedSlot === idx + 1 ? 'selected' : ''}`}
                  onClick={() => handleSelectSlot(idx + 1)}
                >
                  <Plus size={16} />
                  {idx === myTimeline.length - 1
                    ? `After ${card.year}`
                    : `Between ${card.year} & ${myTimeline[idx + 1].year}`}
                </button>
              </React.Fragment>
            ))}
          </div>

          <div className="sticky-confirm">
            <button
              className="btn btn-mint btn-lg"
              style={{ width: '100%' }}
              disabled={selectedSlot === null}
              onClick={handleConfirmSlot}
            >
              <Check size={20} /> Lock In Placement
            </button>
          </div>
        </div>
      )}

      {/* ================= STEAL BUZZER (OTHER PLAYERS) ================= */}
      {view?.phase === PHASES.STEAL_WINDOW && !view.isJudge && (
        <div className="phone-card" style={{ borderColor: '#ffb800', textAlign: 'center' }}>
          {view.isActive ? (
            <p style={{ margin: 0, color: '#94a3b8' }}>
              Others have {stealSecsLeft}s to buzz in and steal!
            </p>
          ) : canStealNow ? (
            <>
              <div style={{ fontWeight: 800, color: '#ffb800' }}>
                {stealSecsLeft}s LEFT — FIRST TO TAP STEALS!
              </div>
              <button className="steal-buzzer" onClick={() => send('STEAL_BUZZ')}>
                <Zap size={26} style={{ verticalAlign: 'middle' }} /> STEAL! (1 🪙)
              </button>
              <p style={{ margin: 0, fontSize: '0.85rem', color: '#cbd5e1' }}>
                {view.stealReason === 'TRADITIONAL_CHALLENGE'
                  ? `Think ${view.activePlayerName} placed it wrong? Buzz in to place it on YOUR timeline!`
                  : view.stealReason === 'ORDER_WRONG'
                    ? 'You will jump straight to placing it on your timeline!'
                    : 'Guess Song/Artist aloud for the Judge, then place it!'}
              </p>
            </>
          ) : (
            <p style={{ margin: 0, color: '#94a3b8' }}>
              Steal Window open ({stealSecsLeft}s) — you need at least 1 🪙 token to steal.
            </p>
          )}
        </div>
      )}

      {/* ================= STEALER: GUESSING ALOUD ================= */}
      {view?.phase === PHASES.STEAL_JUDGING && view.isStealer && (
        <div className="phone-card" style={{ borderColor: '#ffb800', textAlign: 'center' }}>
          <h2 style={{ margin: 0, color: '#ffb800' }}>⚡ YOU BUZZED IN!</h2>
          <p style={{ margin: 0, color: '#cbd5e1' }}>
            Say the <strong>Song Title</strong> or <strong>Artist</strong> aloud now! Judge ({view.judgePlayerName}) will approve.
          </p>
        </div>
      )}

      {/* ================= NON-JUDGE SPECTATOR STATUS ================= */}
      {view &&
        !view.isJudge &&
        !isPlacing &&
        !(view.isActive && view.phase === PHASES.LISTENING) &&
        !(view.phase === PHASES.STEAL_WINDOW) &&
        !(view.phase === PHASES.STEAL_JUDGING && view.isStealer) &&
        view.phase !== PHASES.LOBBY &&
        view.phase !== PHASES.LOADING_SONG &&
        view.phase !== PHASES.GAME_OVER && (
          <div className="phone-card" style={{ textAlign: 'center' }}>
            {view.phase === PHASES.REVEAL && view.revealedCard ? (
              <>
                <div style={{ fontWeight: 800, color: '#00e5a0' }}>{view.lastOutcome?.message}</div>
                <div className="judge-secret" style={{ borderColor: '#ffb800' }}>
                  <div className="secret-year">{view.revealedCard.year}</div>
                  <div className="secret-title">{view.revealedCard.title}</div>
                  <div className="secret-artist">{view.revealedCard.artist}</div>
                </div>
                <p style={{ margin: 0, color: '#94a3b8', fontSize: '0.88rem' }}>
                  Waiting for next turn...
                </p>
              </>
            ) : (
              <>
                <h3 style={{ margin: 0 }}>
                  {view.phase === PHASES.LISTENING && `🎧 ${view.activePlayerName} is guessing...`}
                  {view.phase === PHASES.PLACING && `🎯 ${view.activePlayerName} is placing their card...`}
                  {view.phase === PHASES.STEAL_JUDGING && `⚡ ${view.stealerName} buzzed in!`}
                  {view.phase === PHASES.STEAL_PLACING && `⚡ ${view.stealerName} is placing the stolen card...`}
                </h3>
                <p style={{ margin: 0, color: '#94a3b8', fontSize: '0.9rem' }}>
                  Listen closely — if they miss, you can buzz in with 1 🪙 to steal!
                </p>
              </>
            )}
          </div>
        )}

      {/* ================= GAME OVER ================= */}
      {view?.phase === PHASES.GAME_OVER && (
        <div className="phone-card" style={{ borderColor: '#ffb800', textAlign: 'center' }}>
          <Trophy size={48} color="#ffb800" style={{ margin: '0 auto' }} />
          <h2 style={{ margin: 0 }}>
            {view.winnerId === me?.id
              ? 'YOU WON!'
              : `${view.players.find((p) => p.id === view.winnerId)?.name || 'Winner'} Wins!`}
          </h2>
          <p style={{ margin: 0, color: '#94a3b8' }}>Check the main screen for the full timelines!</p>
        </div>
      )}

      {/* ================= MY TIMELINE PREVIEW ================= */}
      {view && view.phase !== PHASES.LOBBY && !isPlacing && myTimeline.length > 0 && (
        <div className="phone-card">
          <span className="config-label" style={{ margin: 0 }}>
            Your Timeline ({myTimeline.length}/{view.config.cardsToWin})
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {myTimeline.map((card, i) => (
              <div key={`${card.id}-${i}`} className="mini-card-row">
                <div className="mini-card-year">{card.year}</div>
                <div style={{ overflow: 'hidden' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.92rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {card.title}
                  </div>
                  <div style={{ fontSize: '0.78rem', color: '#94a3b8' }}>{card.artist}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
