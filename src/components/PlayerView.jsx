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
import { getT, resolveOutcome } from '../i18n';

export default function PlayerView({
  initialRoomCode,
  initialPid = '',
  initialName = '',
  initialColor = '',
  fromLobby = false,
  isEmbedded = false,
  lang = 'en',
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
  const [notice, setNotice] = useState(null);

  const clientRef = useRef(null);
  const t = getT(lang);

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
    setNotice(null);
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
        if (isEmbedded || window.location.search.includes('embed=1') || window.parent !== window) {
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
        setNotice('kickedNotice');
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
              <Disc3 size={24} color="#e59f3c" />
              <span>{t.joinPartyHeader}</span>
            </div>
            {!isEmbedded && (
              <button className="btn btn-sm" onClick={onBack}>
                {t.backBtn}
              </button>
            )}
          </div>

          {notice && (
            <div className="inline-notice-banner">
              <span>{notice === 'kickedNotice' ? t.kickedNotice : notice}</span>
              <button type="button" className="btn btn-sm" onClick={() => setNotice(null)}>
                {t.dismissBtn}
              </button>
            </div>
          )}

          <form onSubmit={handleJoinSubmit} style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <label className="config-label">{t.roomCodeInputLabel}</label>
              <input
                className="input-field code-input"
                maxLength={4}
                value={roomCode}
                onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                required
              />
            </div>

            <div>
              <label className="config-label">{t.yourNameLabel}</label>
              <input
                className="input-field"
                maxLength={18}
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />
            </div>

            <div>
              <label className="config-label">{t.pickColourLabel}</label>
              <div className="color-swatches">
                {AVATAR_COLORS.slice(0, 7).map((c) => (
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
              {t.joinRoomBtn}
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

  const resolvedOutcome = resolveOutcome(view?.lastOutcome, lang);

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
          <button className="btn btn-sm" onClick={handleLeave} title={t.leaveRoomTitle}>
            <LogOut size={14} />
          </button>
        </div>
      </div>

      {/* Connection Banner */}
      {status !== 'connected' && (
        <div className="phone-card phone-card-ochre" style={{ textAlign: 'center' }}>
          <strong className="text-ochre">
            {status === 'not_found'
              ? t.roomNotFound(roomCode)
              : t.connectingHost}
          </strong>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center' }}>
            <button className="btn btn-sm btn-gold" onClick={() => clientRef.current?.reconnect()}>
              <RefreshCw size={14} /> {t.retryBtn}
            </button>
            <button className="btn btn-sm" onClick={handleLeave}>
              {t.changeRoomBtn}
            </button>
          </div>
        </div>
      )}

      {/* LOBBY WAITING */}
      {view?.phase === PHASES.LOBBY && (
        <div className="phone-card" style={{ textAlign: 'center' }}>
          <Disc3 size={44} color="#2ec4b6" style={{ margin: '0 auto' }} />
          <h2 style={{ margin: 0 }}>{t.inRoomTitle(view.roomCode)}</h2>
          <p className="muted-copy" style={{ margin: 0 }}>
            {t.waitingHostStart}
          </p>
          <div className="soft-copy" style={{ fontSize: '0.85rem' }}>
            {t.playersConnectedCount(view.players.length)}
          </div>
        </div>
      )}

      {/* LOADING SONG */}
      {view?.phase === PHASES.LOADING_SONG && (
        <div className="phone-card" style={{ textAlign: 'center' }}>
          <h3 style={{ margin: 0 }}>{t.cueingRound(view.round)}</h3>
          <p className="muted-copy" style={{ margin: 0 }}>{t.eyesOnMainScreen}</p>
        </div>
      )}

      {/* ================= JUDGE SCREEN ================= */}
      {view?.isJudge &&
        view.phase !== PHASES.LOBBY &&
        view.phase !== PHASES.LOADING_SONG &&
        view.phase !== PHASES.GAME_OVER && (
          <div className="phone-card phone-card-ochre">
            <div className="judge-banner-line">
              <Scale size={18} /> {t.judgeBanner}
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
                <div className="soft-copy" style={{ textAlign: 'center', fontSize: '0.92rem' }}>
                  {t.scoreGuessPrompt(view.activePlayerName)}
                </div>
                <button
                  className="btn btn-mint btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'right' })}
                >
                  <Check size={20} /> {t.judgeRightBtn}
                </button>
                <button
                  className="btn btn-gold btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'token' })}
                >
                  <Star size={20} /> {t.judgeRightTokenBtn}
                </button>
                <button
                  className="btn btn-danger btn-lg"
                  onClick={() => send('JUDGE_DECISION', { decision: 'wrong' })}
                >
                  <X size={20} /> {t.judgeWrongBtn}
                </button>
              </div>
            )}

            {view.phase === PHASES.PLACING && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <p className="muted-copy" style={{ textAlign: 'center', margin: 0 }}>
                  {t.waitingActivePlace(view.activePlayerName)}
                </p>
                {view.config?.gameMode === 'traditional' && (
                  <button
                    className="btn btn-gold btn-lg"
                    disabled={view.bonusAwardedThisTurn}
                    onClick={() => send('AWARD_BONUS_TOKEN')}
                  >
                    <Star size={20} />
                    {view.bonusAwardedThisTurn ? t.bonusTokenAwarded : t.awardBonusTokenBtn}
                  </button>
                )}
              </div>
            )}

            {view.phase === PHASES.STEAL_WINDOW && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <p className="text-ochre" style={{ textAlign: 'center', margin: 0, fontWeight: 700 }}>
                  {view.stealReason === 'TRADITIONAL_CHALLENGE'
                    ? t.challengeWindowOpen(stealSecsLeft)
                    : t.stealWindowOpen(stealSecsLeft)}
                </p>
                {view.stealReason === 'TRADITIONAL_CHALLENGE' && (
                  <button
                    className="btn btn-primary"
                    onClick={() => send('SKIP_CHALLENGE_WINDOW')}
                  >
                    {t.noChallengeRevealBtn}
                  </button>
                )}
              </div>
            )}

            {view.phase === PHASES.STEAL_JUDGING && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                <div className="text-ochre" style={{ textAlign: 'center', fontSize: '0.95rem', fontWeight: 700 }}>
                  {t.stealerBuzzedJudgePrompt(view.stealerName)}
                </div>
                <button
                  className="btn btn-mint btn-lg"
                  onClick={() => send('STEAL_JUDGE_DECISION', { decision: 'right' })}
                >
                  <Check size={20} /> {t.stealerGotItBtn}
                </button>
                <button
                  className="btn btn-danger btn-lg"
                  onClick={() => send('STEAL_JUDGE_DECISION', { decision: 'wrong' })}
                >
                  <X size={20} /> {t.stealerWrongBtn}
                </button>
              </div>
            )}

            {view.phase === PHASES.STEAL_PLACING && (
              <p className="text-ochre" style={{ textAlign: 'center', margin: 0 }}>
                {t.waitingStealerPlace(view.stealerName)}
              </p>
            )}

            {view.phase === PHASES.REVEAL && (
              <button className="btn btn-primary btn-lg" onClick={() => send('NEXT_TURN')}>
                {t.nextTurnBtn} <ArrowRight size={20} />
              </button>
            )}
          </div>
        )}

      {/* ================= ACTIVE PLAYER: LISTENING ================= */}
      {view?.isActive && view.phase === PHASES.LISTENING && (
        <div className="phone-card phone-card-ochre" style={{ textAlign: 'center' }}>
          <div className="pill pill-active" style={{ alignSelf: 'center' }}>
            {t.yourTurnPill}
          </div>
          <h2 style={{ margin: 0 }}>{t.listenGuessTitle}</h2>
          <p className="muted-copy" style={{ margin: 0 }}>
            {t.listenGuessDesc}
          </p>

          <button
            className="btn"
            disabled={(me?.tokens || 0) < 1}
            onClick={() => send('SKIP_SONG')}
          >
            <SkipForward size={18} /> {t.skipRedrawTokenBtn}
          </button>
        </div>
      )}

      {/* ================= PLACEMENT UI (ACTIVE OR STEALER) ================= */}
      {isPlacing && (
        <div className="phone-card phone-card-mint">
          <h2 style={{ margin: 0, textAlign: 'center' }}>
            {view.isStealer ? t.placeStolenCardTitle : t.placeCardTitle}
          </h2>
          <p className="muted-copy" style={{ margin: 0, textAlign: 'center', fontSize: '0.9rem' }}>
            {view.config?.gameMode === 'traditional' && !view.isStealer
              ? t.classicPlacePhoneDesc
              : t.andiaPlacePhoneDesc}
          </p>

          {view.config?.gameMode === 'traditional' && !view.isStealer && (
            <button
              className="btn btn-sm"
              disabled={(me?.tokens || 0) < 1}
              onClick={() => send('SKIP_SONG')}
            >
              <SkipForward size={16} /> {t.skipRedrawTokenBtn}
            </button>
          )}

          <div className="placement-list">
            <button
              className={`slot-btn ${selectedSlot === 0 ? 'selected' : ''}`}
              onClick={() => handleSelectSlot(0)}
            >
              <Plus size={16} />
              {myTimeline.length === 0 ? t.placeFirstCard : t.beforeYear(myTimeline[0].year)}
            </button>

            {myTimeline.map((card, idx) => (
              <React.Fragment key={`${card.id}-${idx}`}>
                <div className="mini-card-row">
                  <div className="mini-card-year">{card.year}</div>
                  <div style={{ overflow: 'hidden' }}>
                    <div style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {card.title}
                    </div>
                    <div className="muted-copy" style={{ fontSize: '0.82rem' }}>{card.artist}</div>
                  </div>
                </div>

                <button
                  className={`slot-btn ${selectedSlot === idx + 1 ? 'selected' : ''}`}
                  onClick={() => handleSelectSlot(idx + 1)}
                >
                  <Plus size={16} />
                  {idx === myTimeline.length - 1
                    ? t.afterYear(card.year)
                    : t.betweenYears(card.year, myTimeline[idx + 1].year)}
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
              <Check size={20} /> {t.lockInPlacementBtn}
            </button>
          </div>
        </div>
      )}

      {/* ================= STEAL BUZZER (OTHER PLAYERS) ================= */}
      {view?.phase === PHASES.STEAL_WINDOW && !view.isJudge && (
        <div className="phone-card phone-card-ochre" style={{ textAlign: 'center' }}>
          {view.isActive ? (
            <p className="muted-copy" style={{ margin: 0 }}>
              {t.othersStealWait(stealSecsLeft)}
            </p>
          ) : canStealNow ? (
            <>
              <div className="text-ochre" style={{ fontWeight: 800 }}>
                {t.firstToTapSteals(stealSecsLeft)}
              </div>
              <button className="steal-buzzer" onClick={() => send('STEAL_BUZZ')}>
                <Zap size={26} style={{ verticalAlign: 'middle' }} /> {t.stealBuzzerBtn}
              </button>
              <p className="soft-copy" style={{ margin: 0, fontSize: '0.85rem' }}>
                {view.stealReason === 'TRADITIONAL_CHALLENGE'
                  ? t.stealChallengeHint(view.activePlayerName)
                  : view.stealReason === 'ORDER_WRONG'
                    ? t.stealOrderHint
                    : t.stealSongHint}
              </p>
            </>
          ) : (
            <p className="muted-copy" style={{ margin: 0 }}>
              {t.needTokenToSteal(stealSecsLeft)}
            </p>
          )}
        </div>
      )}

      {/* ================= STEALER: GUESSING ALOUD ================= */}
      {view?.phase === PHASES.STEAL_JUDGING && view.isStealer && (
        <div className="phone-card phone-card-ochre" style={{ textAlign: 'center' }}>
          <h2 className="text-ochre" style={{ margin: 0 }}>{t.youBuzzedInTitle}</h2>
          <p className="soft-copy" style={{ margin: 0 }}>
            {t.youBuzzedInDesc(view.judgePlayerName)}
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
                <div className="text-mint" style={{ fontWeight: 800 }}>{resolvedOutcome.message}</div>
                <div className="judge-secret">
                  <div className="secret-year">{view.revealedCard.year}</div>
                  <div className="secret-title">{view.revealedCard.title}</div>
                  <div className="secret-artist">{view.revealedCard.artist}</div>
                </div>
                <p className="muted-copy" style={{ margin: 0, fontSize: '0.88rem' }}>
                  {t.waitingNextTurn}
                </p>
              </>
            ) : (
              <>
                <h3 style={{ margin: 0 }}>
                  {view.phase === PHASES.LISTENING && t.specListening(view.activePlayerName)}
                  {view.phase === PHASES.PLACING && t.specPlacing(view.activePlayerName)}
                  {view.phase === PHASES.STEAL_JUDGING && t.specStealJudging(view.stealerName)}
                  {view.phase === PHASES.STEAL_PLACING && t.specStealPlacing(view.stealerName)}
                </h3>
                <p className="muted-copy" style={{ margin: 0, fontSize: '0.9rem' }}>
                  {t.specListenHint}
                </p>
              </>
            )}
          </div>
        )}

      {/* ================= GAME OVER ================= */}
      {view?.phase === PHASES.GAME_OVER && (
        <div className="phone-card phone-card-ochre" style={{ textAlign: 'center' }}>
          <Trophy size={48} color="#e59f3c" style={{ margin: '0 auto' }} />
          <h2 style={{ margin: 0 }}>
            {view.winnerId === me?.id
              ? t.youWonTitle
              : t.otherWonTitle(view.players.find((p) => p.id === view.winnerId)?.name || '')}
          </h2>
          <p className="muted-copy" style={{ margin: 0 }}>{t.checkMainScreenTimelines}</p>
        </div>
      )}

      {/* ================= MY TIMELINE PREVIEW ================= */}
      {view && view.phase !== PHASES.LOBBY && !isPlacing && myTimeline.length > 0 && (
        <div className="phone-card">
          <span className="config-label" style={{ margin: 0 }}>
            {t.yourTimelineTitle(myTimeline.length, view.config.cardsToWin)}
          </span>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
            {myTimeline.map((card, i) => (
              <div key={`${card.id}-${i}`} className="mini-card-row">
                <div className="mini-card-year">{card.year}</div>
                <div style={{ overflow: 'hidden' }}>
                  <div style={{ fontWeight: 700, fontSize: '0.92rem', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {card.title}
                  </div>
                  <div className="muted-copy" style={{ fontSize: '0.78rem' }}>{card.artist}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
