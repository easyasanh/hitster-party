import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Disc3,
  Play,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
  Users,
  Settings,
  ShieldAlert,
  Sparkles,
  Trophy,
  Zap,
  ArrowRight,
  Trash2,
  FastForward,
  Music2,
} from 'lucide-react';
import { DECADES, GENRES } from '../data/songs';
import { createAudioProvider } from '../audio/audioAdapter';
import {
  isSpotifyConnected,
  startSpotifyLogin,
  disconnectSpotify,
} from '../audio/spotifyAuth';
import { sfx } from '../audio/sfx';
import { HostNetwork, generateRoomCode } from '../net/peerHost';
import { loadLobbyLaunchSettings, clearLobbyLaunch, LOBBY_URL } from '../net/lobbyHandoff';
import {
  PHASES,
  AVATAR_COLORS,
  createInitialGameState,
  startNewGame,
  advanceToNextTurn,
  drawNextCard,
  getActivePlayer,
  getJudgePlayer,
  getStealerPlayer,
  isValidPlacement,
  insertCardIntoTimeline,
  canAnyoneSteal,
  buildClientView,
} from '../game/engine';

export default function HostView({
  initialRoomCode = '',
  initialAudioSource = 'itunes',
  spotifyNotice = null,
  lang = 'en',
  onLangChange,
  onBack,
}) {
  const [state, setState] = useState(() => {
    const base = createInitialGameState((initialRoomCode || generateRoomCode()).toUpperCase());
    return {
      ...base,
      config: { ...base.config, audioSource: initialAudioSource },
    };
  });
  const stateRef = useRef(state);
  stateRef.current = state;

  const [qrUrl, setQrUrl] = useState('');
  const [peerStatus, setPeerStatus] = useState('connecting');
  const [showOverride, setShowOverride] = useState(false);
  const [stealRemainingMs, setStealRemainingMs] = useState(0);
  const [spotifyConnected, setSpotifyConnected] = useState(() => isSpotifyConnected());

  const netRef = useRef(null);
  const audioRef = useRef(null);
  const stealTimerRef = useRef(null);
  const loadingTokenRef = useRef(0);

  const joinLink =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}?room=${state.roomCode}`
      : '';

  // Load settings passed from hariz.co.uk Party Lobby if present
  useEffect(() => {
    if (!initialRoomCode) return;
    loadLobbyLaunchSettings(initialRoomCode).then((settings) => {
      if (!settings) return;
      setState((prev) => ({
        ...prev,
        config: {
          ...prev.config,
          ...(settings.gameMode ? { gameMode: settings.gameMode } : {}),
          ...(settings.winTarget ? { cardsToWin: Number(settings.winTarget) } : {}),
          ...(settings.audioSource ? { audioSource: settings.audioSource } : {}),
        },
      }));
    });
  }, [initialRoomCode]);

  const handleReturnToPartyHub = async () => {
    audioRef.current?.stop();
    const current = stateRef.current;
    await clearLobbyLaunch(current.roomCode);
    await netRef.current?.returnAllToLobby(current.players.map((p) => p.id));
    if (window.self !== window.top) {
      window.parent.postMessage({ type: 'HARIZ_RETURN_LOBBY' }, '*');
      return;
    }
    setTimeout(() => {
      window.location.href = `${LOBBY_URL}/?host=1&room=${encodeURIComponent(current.roomCode)}&lang=${encodeURIComponent(lang)}`;
    }, 400);
  };

  // Broadcast tailored state to every connected player whenever game state changes
  useEffect(() => {
    const net = netRef.current;
    if (!net) return;
    for (const p of state.players) {
      net.sendToPlayer(p.id, {
        type: 'STATE',
        state: buildClientView(state, p.id),
      });
    }
  }, [state]);

  // Sync SFX setting
  useEffect(() => {
    sfx.setEnabled(state.config.sfxEnabled);
  }, [state.config.sfxEnabled]);

  // Generate QR code
  useEffect(() => {
    if (!joinLink) return;
    QRCode.toDataURL(joinLink, {
      width: 240,
      margin: 1,
      color: { dark: '#090a14', light: '#ffffff' },
    })
      .then(setQrUrl)
      .catch(() => {});
  }, [joinLink]);

  // Initialize Audio Provider whenever audioSource changes
  useEffect(() => {
    const provider = createAudioProvider(state.config.audioSource);
    provider.setListeners({
      onStateChange: ({ isPlaying, ended }) => {
        setState((prev) => ({
          ...prev,
          audioState: { ...prev.audioState, isPlaying, ended },
        }));
      },
      onProgress: ({ progress }) => {
        setState((prev) => ({
          ...prev,
          audioState: { ...prev.audioState, progress },
        }));
      },
    });
    audioRef.current = provider;
    return () => provider.destroy();
  }, [state.config.audioSource]);

  // Load a playable song whenever we enter LOADING_SONG
  useEffect(() => {
    if (state.phase !== PHASES.LOADING_SONG) return;
    const token = ++loadingTokenRef.current;

    const loadPlayableSong = async () => {
      audioRef.current?.stop();
      setState((prev) => ({
        ...prev,
        audioState: { isPlaying: false, ended: false, progress: 0, loading: true, error: null },
      }));

      let attempts = 0;
      let current = stateRef.current;

      while (attempts < 8) {
        if (loadingTokenRef.current !== token) return;
        attempts++;
        const drawn = drawNextCard(current);
        if (!drawn.card) break;

        current = {
          ...current,
          deck: drawn.deck,
          usedSongIds: drawn.usedSongIds,
          currentCard: drawn.card,
        };

        try {
          await audioRef.current.loadTrack(drawn.card);
          if (loadingTokenRef.current !== token) return;

          setState((prev) => ({
            ...prev,
            deck: current.deck,
            usedSongIds: current.usedSongIds,
            currentCard: drawn.card,
            activeLockedSlot: null,
            bonusAwardedThisTurn: false,
            phase: prev.config.gameMode === 'traditional' ? PHASES.PLACING : PHASES.LISTENING,
            audioState: { isPlaying: false, ended: false, progress: 0, loading: false, error: null },
          }));
          return;
        } catch {
          // Silently try next song in deck if preview unavailable
        }
      }

      if (loadingTokenRef.current !== token) return;
      setState((prev) => ({
        ...prev,
        audioState: {
          isPlaying: false,
          ended: false,
          progress: 0,
          loading: false,
          error: 'Could not load audio preview. Check internet connection and try Skip.',
        },
      }));
    };

    loadPlayableSong();
  }, [state.phase, state.round]);

  // Steal Window Countdown Timer
  useEffect(() => {
    if (stealTimerRef.current) {
      clearInterval(stealTimerRef.current);
      stealTimerRef.current = null;
    }

    if (state.phase !== PHASES.STEAL_WINDOW || !state.stealEndsAt) {
      setStealRemainingMs(0);
      return;
    }

    let lastWholeSec = -1;
    const tick = () => {
      const rem = Math.max(0, state.stealEndsAt - Date.now());
      setStealRemainingMs(rem);
      const sec = Math.ceil(rem / 1000);
      if (sec <= 3 && sec > 0 && sec !== lastWholeSec) {
        lastWholeSec = sec;
        sfx.playTick();
      }
      if (rem <= 0) {
        clearInterval(stealTimerRef.current);
        stealTimerRef.current = null;
        setState((prev) => {
          if (prev.phase !== PHASES.STEAL_WINDOW) return prev;
          if (prev.stealReason === 'TRADITIONAL_CHALLENGE') {
            return resolveTraditionalTurn(prev, null);
          }
          return {
            ...prev,
            phase: PHASES.REVEAL,
            stealEndsAt: null,
            lastOutcome: {
              type: 'discarded',
              message: 'No one stole it. Card discarded!',
              detail:
                prev.stealReason === 'ORDER_WRONG'
                  ? 'Active player missed the timeline order, and nobody buzzed in.'
                  : 'Song was missed and nobody buzzed in.',
            },
          };
        });
      }
    };

    tick();
    stealTimerRef.current = setInterval(tick, 100);
    return () => {
      if (stealTimerRef.current) clearInterval(stealTimerRef.current);
    };
  }, [state.phase, state.stealEndsAt]);

  // Resolve Traditional Hitster turn (after challenge window expires or challenger places)
  const resolveTraditionalTurn = (prev, challengerSlot) => {
    audioRef.current?.stop();
    const active = getActivePlayer(prev);
    const stealer = getStealerPlayer(prev);
    const activeOk = isValidPlacement(active.timeline, prev.activeLockedSlot, prev.currentCard.year);

    if (activeOk) {
      const newTimeline = insertCardIntoTimeline(active.timeline, prev.currentCard, prev.activeLockedSlot);
      const won = newTimeline.length >= prev.config.cardsToWin;
      if (won) sfx.playWin();
      else sfx.playCorrect();
      return {
        ...prev,
        players: prev.players.map((p) => (p.id === active.id ? { ...p, timeline: newTimeline } : p)),
        phase: won ? PHASES.GAME_OVER : PHASES.REVEAL,
        winnerId: won ? active.id : null,
        previewSlot: null,
        stealEndsAt: null,
        lastOutcome: {
          type: 'correct',
          message: `${active.name} nailed the year placement!`,
          detail: stealer
            ? `${stealer.name}'s challenge failed (token spent).`
            : `${prev.currentCard.year} fits right into their timeline.`,
        },
      };
    }

    // Active player was wrong — check if challenger succeeded
    if (stealer && typeof challengerSlot === 'number') {
      const stealOk = isValidPlacement(stealer.timeline, challengerSlot, prev.currentCard.year);
      if (stealOk) {
        const newTimeline = insertCardIntoTimeline(stealer.timeline, prev.currentCard, challengerSlot);
        const won = newTimeline.length >= prev.config.cardsToWin;
        if (won) sfx.playWin();
        else sfx.playToken();
        return {
          ...prev,
          players: prev.players.map((p) => (p.id === stealer.id ? { ...p, timeline: newTimeline } : p)),
          phase: won ? PHASES.GAME_OVER : PHASES.REVEAL,
          winnerId: won ? stealer.id : null,
          previewSlot: null,
          stealEndsAt: null,
          lastOutcome: {
            type: 'stolen',
            message: `⚡ ${stealer.name} CHALLENGED & STOLE IT!`,
            detail: `${active.name} missed the order, and ${stealer.name} placed ${prev.currentCard.year} correctly.`,
          },
        };
      }
      sfx.playWrong();
      return {
        ...prev,
        phase: PHASES.REVEAL,
        previewSlot: null,
        stealEndsAt: null,
        lastOutcome: {
          type: 'wrong',
          message: `Both ${active.name} and ${stealer.name} missed!`,
          detail: 'Challenger spent 1 token. Card discarded.',
        },
      };
    }

    sfx.playWrong();
    return {
      ...prev,
      phase: PHASES.REVEAL,
      previewSlot: null,
      stealEndsAt: null,
      lastOutcome: {
        type: 'wrong',
        message: `${active.name} missed the timeline order!`,
        detail: 'No challenger stepped in. Card discarded.',
      },
    };
  };

  // Action Handlers (shared by remote phones AND host override)
  const handleGameAction = (playerId, action, payload = {}, isOverride = false) => {
    const s = stateRef.current;
    const active = getActivePlayer(s);
    const judge = getJudgePlayer(s);
    const stealer = getStealerPlayer(s);

    // 1. Active player spends 1 token to Skip / Redraw Song
    if (action === 'SKIP_SONG') {
      const canSkipPhase =
        s.phase === PHASES.LISTENING ||
        (s.config.gameMode === 'traditional' && s.phase === PHASES.PLACING);
      if (!canSkipPhase) return;
      if (!isOverride && playerId !== active?.id) return;
      if (!isOverride && (!active || active.tokens < 1)) return;

      audioRef.current?.stop();
      sfx.playStealBuzz();
      setState((prev) => {
        const nextPlayers = prev.players.map((p) =>
          p.id === active?.id && !isOverride ? { ...p, tokens: Math.max(0, p.tokens - 1) } : p
        );
        return {
          ...prev,
          players: nextPlayers,
          phase: PHASES.LOADING_SONG,
          round: prev.round,
          currentCard: null,
          previewSlot: null,
          activeLockedSlot: null,
          bonusAwardedThisTurn: false,
        };
      });
      return;
    }

    // 1b. Traditional Mode: Judge awards bonus token for naming Song + Artist
    if (action === 'AWARD_BONUS_TOKEN') {
      if (s.config.gameMode !== 'traditional') return;
      if (!isOverride && playerId !== judge?.id) return;
      if (s.bonusAwardedThisTurn) return;
      if (![PHASES.PLACING, PHASES.STEAL_WINDOW, PHASES.STEAL_PLACING, PHASES.REVEAL].includes(s.phase)) return;

      sfx.playToken();
      setState((prev) => ({
        ...prev,
        bonusAwardedThisTurn: true,
        players: prev.players.map((p) =>
          p.id === active?.id
            ? { ...p, tokens: Math.min(prev.config.maxTokens, p.tokens + 1) }
            : p
        ),
      }));
      return;
    }

    // 1c. Traditional Mode: Skip remaining challenge countdown & reveal immediately
    if (action === 'SKIP_CHALLENGE_WINDOW') {
      if (s.phase !== PHASES.STEAL_WINDOW || s.stealReason !== 'TRADITIONAL_CHALLENGE') return;
      if (!isOverride && playerId !== judge?.id) return;
      setState((prev) => resolveTraditionalTurn(prev, null));
      return;
    }

    // 2. Judge decides on Active Player's Song/Artist guess
    if (action === 'JUDGE_DECISION') {
      if (s.phase !== PHASES.LISTENING) return;
      if (!isOverride && playerId !== judge?.id) return;

      const decision = payload.decision; // 'wrong' | 'right' | 'token'
      if (decision === 'wrong') {
        sfx.playWrong();
        if (canAnyoneSteal(s)) {
          setState((prev) => ({
            ...prev,
            phase: PHASES.STEAL_WINDOW,
            stealReason: 'SONG_WRONG',
            stealEndsAt: Date.now() + prev.config.stealSeconds * 1000,
          }));
        } else {
          audioRef.current?.stop();
          setState((prev) => ({
            ...prev,
            phase: PHASES.REVEAL,
            lastOutcome: {
              type: 'wrong',
              message: `${active?.name} missed it!`,
              detail:
                prev.players.length < 3
                  ? 'Stealing is disabled in 2-player mode.'
                  : 'No other players had tokens to steal.',
            },
          }));
        }
      } else {
        const earnedToken = decision === 'token';
        if (earnedToken) sfx.playToken();
        else sfx.playCorrect();

        setState((prev) => {
          const players = prev.players.map((p) => {
            if (p.id !== active?.id) return p;
            const nextTokens = earnedToken
              ? Math.min(prev.config.maxTokens, p.tokens + 1)
              : p.tokens;
            return { ...p, tokens: nextTokens };
          });
          return {
            ...prev,
            players,
            phase: PHASES.PLACING,
            previewSlot: null,
            lastOutcome: earnedToken
              ? { type: 'bonus', message: `${active?.name} earned a Bonus Token!` }
              : null,
          };
        });
      }
      return;
    }

    // 3. Live slot preview while placing
    if (action === 'PREVIEW_SLOT') {
      const canPlace =
        (s.phase === PHASES.PLACING && playerId === active?.id) ||
        (s.phase === PHASES.STEAL_PLACING && playerId === stealer?.id);
      if (!canPlace) return;
      setState((prev) => ({ ...prev, previewSlot: payload.slotIndex }));
      return;
    }

    // 4. Confirm Timeline Placement (Active Player OR Stealer)
    if (action === 'CONFIRM_SLOT') {
      const slotIndex = payload.slotIndex;
      if (typeof slotIndex !== 'number') return;

      if (s.phase === PHASES.PLACING && (isOverride || playerId === active?.id)) {
        // Traditional Hitster: lock in placement, then open Challenge/Steal window BEFORE revealing!
        if (s.config.gameMode === 'traditional') {
          if (canAnyoneSteal(s)) {
            sfx.playTick();
            setState((prev) => ({
              ...prev,
              activeLockedSlot: slotIndex,
              previewSlot: slotIndex,
              phase: PHASES.STEAL_WINDOW,
              stealReason: 'TRADITIONAL_CHALLENGE',
              stealEndsAt: Date.now() + prev.config.stealSeconds * 1000,
            }));
          } else {
            setState((prev) => resolveTraditionalTurn({ ...prev, activeLockedSlot: slotIndex }, null));
          }
          return;
        }

        const ok = isValidPlacement(active.timeline, slotIndex, s.currentCard.year);
        if (ok) {
          audioRef.current?.stop();
          const newTimeline = insertCardIntoTimeline(active.timeline, s.currentCard, slotIndex);
          const won = newTimeline.length >= s.config.cardsToWin;
          if (won) sfx.playWin();
          else sfx.playCorrect();

          setState((prev) => ({
            ...prev,
            players: prev.players.map((p) =>
              p.id === active.id ? { ...p, timeline: newTimeline } : p
            ),
            phase: won ? PHASES.GAME_OVER : PHASES.REVEAL,
            winnerId: won ? active.id : null,
            previewSlot: null,
            lastOutcome: {
              type: 'correct',
              message: `${active.name} nailed the timeline!`,
              detail: `${s.currentCard.year} fits right into their collection.`,
            },
          }));
        } else {
          sfx.playWrong();
          // Wrong timeline spot! Keep exact year HIDDEN if someone can steal!
          if (canAnyoneSteal(s)) {
            setState((prev) => ({
              ...prev,
              phase: PHASES.STEAL_WINDOW,
              stealReason: 'ORDER_WRONG',
              previewSlot: null,
              stealEndsAt: Date.now() + prev.config.stealSeconds * 1000,
            }));
          } else {
            audioRef.current?.stop();
            setState((prev) => ({
              ...prev,
              phase: PHASES.REVEAL,
              previewSlot: null,
              lastOutcome: {
                type: 'wrong',
                message: `Wrong timeline spot for ${active.name}!`,
                detail: 'Card discarded. No one available to steal.',
              },
            }));
          }
        }
        return;
      }

      if (s.phase === PHASES.STEAL_PLACING && (isOverride || playerId === stealer?.id)) {
        if (s.config.gameMode === 'traditional') {
          setState((prev) => resolveTraditionalTurn(prev, slotIndex));
          return;
        }
        audioRef.current?.stop();
        const ok = isValidPlacement(stealer.timeline, slotIndex, s.currentCard.year);
        if (ok) {
          const newTimeline = insertCardIntoTimeline(stealer.timeline, s.currentCard, slotIndex);
          const won = newTimeline.length >= s.config.cardsToWin;
          if (won) sfx.playWin();
          else sfx.playToken();

          setState((prev) => ({
            ...prev,
            players: prev.players.map((p) =>
              p.id === stealer.id ? { ...p, timeline: newTimeline } : p
            ),
            phase: won ? PHASES.GAME_OVER : PHASES.REVEAL,
            winnerId: won ? stealer.id : null,
            previewSlot: null,
            lastOutcome: {
              type: 'stolen',
              message: `⚡ ${stealer.name} STOLE THE CARD!`,
              detail: `Placed ${s.currentCard.year} in the exact right spot.`,
            },
          }));
        } else {
          sfx.playWrong();
          setState((prev) => ({
            ...prev,
            phase: PHASES.REVEAL,
            previewSlot: null,
            lastOutcome: {
              type: 'wrong',
              message: `${stealer.name}'s steal missed the timeline!`,
              detail: 'Token spent. Card discarded.',
            },
          }));
        }
        return;
      }
    }

    // 5. First-to-Buzz-In Steal!
    if (action === 'STEAL_BUZZ') {
      if (s.phase !== PHASES.STEAL_WINDOW) return;
      if (playerId === active?.id || playerId === judge?.id) return;
      const challenger = s.players.find((p) => p.id === playerId);
      if (!challenger || challenger.tokens < 1) return;

      sfx.playStealBuzz();
      setState((prev) => {
        if (prev.phase !== PHASES.STEAL_WINDOW) return prev; // strict first-to-buzz lock
        const nextPlayers = prev.players.map((p) =>
          p.id === challenger.id ? { ...p, tokens: Math.max(0, p.tokens - 1) } : p
        );
        // Two-path stealing:
        // If active player missed SONG/ARTIST -> stealer must guess song/artist first (STEAL_JUDGING).
        // If active player only missed ORDER -> stealer skips straight to timeline placement (STEAL_PLACING).
        const nextPhase =
          prev.stealReason === 'ORDER_WRONG' || prev.stealReason === 'TRADITIONAL_CHALLENGE'
            ? PHASES.STEAL_PLACING
            : PHASES.STEAL_JUDGING;

        return {
          ...prev,
          players: nextPlayers,
          stealerId: challenger.id,
          stealEndsAt: null,
          previewSlot: null,
          phase: nextPhase,
        };
      });
      return;
    }

    // 6. Judge decides on Stealer's Song/Artist guess
    if (action === 'STEAL_JUDGE_DECISION') {
      if (s.phase !== PHASES.STEAL_JUDGING) return;
      if (!isOverride && playerId !== judge?.id) return;

      if (payload.decision === 'right') {
        sfx.playCorrect();
        setState((prev) => ({
          ...prev,
          phase: PHASES.STEAL_PLACING,
          previewSlot: null,
        }));
      } else {
        audioRef.current?.stop();
        sfx.playWrong();
        setState((prev) => ({
          ...prev,
          phase: PHASES.REVEAL,
          lastOutcome: {
            type: 'wrong',
            message: `${stealer?.name}'s steal guess was wrong!`,
            detail: 'Token spent. Card discarded.',
          },
        }));
      }
      return;
    }

    // 7. Next Turn (from Judge phone OR Main Screen)
    if (action === 'NEXT_TURN') {
      if (s.phase !== PHASES.REVEAL) return;
      if (!isOverride && playerId !== judge?.id) return;
      audioRef.current?.stop();
      setState((prev) => advanceToNextTurn(prev));
    }
  };

  // Initialize PeerJS Host Network
  useEffect(() => {
    const net = new HostNetwork({
      roomCode: state.roomCode,
      onReady: () => setPeerStatus('ready'),
      onError: () => setPeerStatus('error'),
      onPlayerMessage: (playerId, msg) => {
        if (msg.type === 'JOIN') {
          setState((prev) => {
            const existing = prev.players.find((p) => p.id === msg.playerId);
            if (existing) {
              // Seamless reconnect!
              return {
                ...prev,
                players: prev.players.map((p) =>
                  p.id === msg.playerId
                    ? { ...p, connected: true, name: msg.name || p.name, color: msg.color || p.color }
                    : p
                ),
              };
            }
            if (prev.phase !== PHASES.LOBBY) {
              // Late joiner during game: add with starting setup so they can play!
              return {
                ...prev,
                players: [
                  ...prev.players,
                  {
                    id: msg.playerId,
                    name: msg.name || `Player ${prev.players.length + 1}`,
                    color: msg.color || AVATAR_COLORS[prev.players.length % AVATAR_COLORS.length],
                    tokens: prev.config.startingTokens,
                    timeline: [],
                    connected: true,
                  },
                ],
              };
            }
            return {
              ...prev,
              players: [
                ...prev.players,
                {
                  id: msg.playerId,
                  name: msg.name || `Player ${prev.players.length + 1}`,
                  color: msg.color || AVATAR_COLORS[prev.players.length % AVATAR_COLORS.length],
                  tokens: prev.config.startingTokens,
                  timeline: [],
                  connected: true,
                },
              ],
            };
          });
        } else if (msg.type === 'ACTION') {
          handleGameAction(playerId, msg.action, msg.payload, false);
        }
      },
      onPlayerDisconnect: (playerId) => {
        setState((prev) => ({
          ...prev,
          players: prev.players.map((p) =>
            p.id === playerId ? { ...p, connected: false } : p
          ),
        }));
      },
    });

    netRef.current = net;
    return () => net.destroy();
  }, [state.roomCode]);

  // Config Helpers
  const updateConfig = (patch) => {
    setState((prev) => ({
      ...prev,
      config: { ...prev.config, ...patch },
    }));
  };

  const toggleFilter = (key, val) => {
    setState((prev) => {
      const list = prev.config[key];
      const exists = list.includes(val);
      if (exists && list.length === 1) return prev; // keep at least 1 selected
      return {
        ...prev,
        config: {
          ...prev.config,
          [key]: exists ? list.filter((x) => x !== val) : [...list, val],
        },
      };
    });
  };

  const kickPlayer = (id) => {
    netRef.current?.kickPlayer(id);
    setState((prev) => ({
      ...prev,
      players: prev.players.filter((p) => p.id !== id),
    }));
  };

  const handleStartGame = () => {
    if (state.players.length < 2) return;
    setState((prev) => startNewGame(prev));
  };

  const handleBackToLobby = () => {
    audioRef.current?.stop();
    setShowOverride(false);
    setState((prev) => ({
      ...prev,
      phase: PHASES.LOBBY,
      currentCard: null,
      stealerId: null,
      stealEndsAt: null,
      winnerId: null,
      lastOutcome: null,
    }));
  };

  const togglePlay = () => {
    if (state.audioState.isPlaying) {
      audioRef.current?.pause();
    } else {
      audioRef.current?.play().catch(() => {});
    }
  };

  const activePlayer = getActivePlayer(state);
  const judgePlayer = getJudgePlayer(state);
  const stealerPlayer = getStealerPlayer(state);
  const winnerPlayer = state.players.find((p) => p.id === state.winnerId);

  return (
    <div className="host-shell">
      {/* Top Bar */}
      <div className="host-topbar">
        <div className="logo-inline">
          <Disc3 size={28} color="#ff2d78" />
          <span>HITSTER PARTY</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', flexWrap: 'wrap' }}>
          <div className="room-pill">
            <span>ROOM</span>
            <strong>{state.roomCode}</strong>
            <span
              className={`status-dot ${peerStatus === 'ready' ? '' : 'offline'}`}
              title={`Host network: ${peerStatus}`}
            />
          </div>

          <button
            className="btn btn-sm"
            onClick={() => updateConfig({ sfxEnabled: !state.config.sfxEnabled })}
            title="Toggle sound effects"
          >
            {state.config.sfxEnabled ? <Volume2 size={16} /> : <VolumeX size={16} />}
            SFX
          </button>

          {state.phase !== PHASES.LOBBY && (
            <>
              <button
                className="btn btn-sm"
                onClick={() => setShowOverride((v) => !v)}
                title="Emergency Host Override"
              >
                <ShieldAlert size={16} color="#ffb800" />
                Override
              </button>
              <button className="btn btn-sm" onClick={handleBackToLobby}>
                Lobby
              </button>
            </>
          )}

          {!window.location.search.includes('embed=1') && (
            <>
              {state.phase === PHASES.LOBBY && (
                <button className="btn btn-sm" onClick={onBack}>
                  {lang === 'fr' ? 'Quitter' : 'Exit'}
                </button>
              )}
              <button className="btn btn-sm" onClick={handleReturnToPartyHub}>
                {lang === 'fr' ? 'Salon Party' : 'Party Hub'}
              </button>
              {onLangChange && (
                <button
                  className="btn btn-sm"
                  onClick={() => onLangChange(lang === 'en' ? 'fr' : 'en')}
                >
                  {lang === 'en' ? 'FR' : 'EN'}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* LOBBY VIEW */}
      {state.phase === PHASES.LOBBY ? (
        <div className="lobby-grid">
          {/* Left: QR + Players */}
          <div className="panel">
            <h3>
              <Users size={20} color="#00e5a0" /> Join the Party
            </h3>

            <div className="qr-hero">
              <div className="qr-box">
                {qrUrl ? <img src={qrUrl} alt="Join QR Code" /> : <div style={{ width: 170, height: 170 }} />}
              </div>
              <div>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8', fontWeight: 700 }}>
                  SCAN QR OR ENTER CODE
                </div>
                <div className="room-code-big">{state.roomCode}</div>
                <div className="join-url">{joinLink}</div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
              <span className="config-label" style={{ margin: 0 }}>
                Players Connected ({state.players.length})
              </span>
              {state.players.length === 2 && (
                <span style={{ fontSize: '0.78rem', color: '#ffb800' }}>
                  2-player mode: stealing disabled (other player is Judge)
                </span>
              )}
            </div>

            <div className="player-roster">
              {state.players.length === 0 ? (
                <div style={{ color: '#94a3b8', padding: '1rem', textAlign: 'center', background: 'rgba(255,255,255,0.03)', borderRadius: 12 }}>
                  Waiting for players to scan the QR code on their phones...
                </div>
              ) : (
                state.players.map((p) => (
                  <div key={p.id} className="roster-item">
                    <div className="player-ident">
                      <span className="avatar-dot" style={{ background: p.color }} />
                      <span>{p.name}</span>
                      <span className={`status-dot ${p.connected ? '' : 'offline'}`} />
                    </div>
                    <button
                      className="btn btn-sm"
                      onClick={() => kickPlayer(p.id)}
                      title="Remove player"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>

            <button
              className="btn btn-primary btn-lg"
              style={{ width: '100%' }}
              disabled={
                state.players.length < 2 ||
                (state.config.audioSource === 'spotify' && !spotifyConnected)
              }
              onClick={handleStartGame}
            >
              <Sparkles size={20} />
              {state.config.audioSource === 'spotify' && !spotifyConnected
                ? 'Connect Spotify Premium first'
                : state.players.length < 2
                  ? 'Need at least 2 players to start'
                  : `Start Game (${state.players.length} Players)`}
            </button>
          </div>

          {/* Right: Game Configuration */}
          <div className="panel">
            <h3>
              <Settings size={20} color="#ff2d78" /> Game Settings
            </h3>

            <div className="config-group">
              <span className="config-label">Game Mode</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${state.config.gameMode === 'custom' ? 'active' : ''}`}
                  onClick={() => updateConfig({ gameMode: 'custom' })}
                >
                  <strong>Andia</strong>
                  <small>Guess song/artist → place → buzz-in steal</small>
                </button>
                <button
                  className={`seg-btn ${state.config.gameMode === 'traditional' ? 'active' : ''}`}
                  onClick={() => updateConfig({ gameMode: 'traditional' })}
                >
                  <strong>Classic</strong>
                  <small>Place year first → challenge → +token for song+artist</small>
                </button>
              </div>
            </div>

            <div className="config-group">
              <span className="config-label">Audio Source</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${state.config.audioSource === 'itunes' ? 'active' : ''}`}
                  onClick={() => updateConfig({ audioSource: 'itunes' })}
                >
                  <strong>iTunes 30s Previews</strong>
                  <small>Zero login, spoiler-free</small>
                </button>
                <button
                  className={`seg-btn ${state.config.audioSource === 'spotify' ? 'active' : ''}`}
                  onClick={() => updateConfig({ audioSource: 'spotify' })}
                >
                  <strong>Spotify Web Playback</strong>
                  <small>Full tracks (Premium)</small>
                </button>
              </div>

              {state.config.audioSource === 'spotify' && (
                <div
                  style={{
                    marginTop: '0.65rem',
                    padding: '0.75rem 0.9rem',
                    borderRadius: 12,
                    background: 'rgba(29, 185, 84, 0.12)',
                    border: '1px solid rgba(29, 185, 84, 0.4)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.75rem',
                    flexWrap: 'wrap',
                  }}
                >
                  {spotifyConnected ? (
                    <>
                      <span style={{ fontSize: '0.88rem', fontWeight: 700, color: '#4ade80' }}>
                        ✓ Spotify Premium Connected (Spoiler-Free)
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          disconnectSpotify();
                          setSpotifyConnected(false);
                        }}
                      >
                        Disconnect
                      </button>
                    </>
                  ) : (
                    <>
                      <span style={{ fontSize: '0.84rem', color: '#cbd5e1' }}>
                        Sign in with Spotify Premium to play full songs on the main screen.
                      </span>
                      <button
                        className="btn btn-sm"
                        style={{ background: '#1db954', color: '#04140a', border: 'none' }}
                        onClick={() => startSpotifyLogin()}
                      >
                        <Music2 size={15} /> Connect Spotify
                      </button>
                    </>
                  )}
                  {spotifyNotice && (
                    <div style={{ width: '100%', fontSize: '0.8rem', color: '#fde68a' }}>
                      {spotifyNotice}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="config-group">
              <span className="config-label">Rules & Tokens</span>
              <div className="stepper-grid">
                {[
                  ['Starting Cards', 'startingCards', 0, 3],
                  ['Cards to Win', 'cardsToWin', 4, 15],
                  ['Start Tokens', 'startingTokens', 0, 5],
                  ['Max Tokens', 'maxTokens', 1, 10],
                  ['Steal Timer (s)', 'stealSeconds', 5, 20],
                ].map(([label, key, min, max]) => (
                  <div key={key} className="stepper-card">
                    <span>{label}</span>
                    <div className="stepper-controls">
                      <button onClick={() => updateConfig({ [key]: Math.max(min, state.config[key] - 1) })}>−</button>
                      <strong>{state.config[key]}</strong>
                      <button onClick={() => updateConfig({ [key]: Math.min(max, state.config[key] + 1) })}>+</button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="config-group">
              <span className="config-label">Decades</span>
              <div className="chip-row">
                {DECADES.map((d) => (
                  <button
                    key={d}
                    className={`chip ${state.config.decades.includes(d) ? 'selected' : ''}`}
                    onClick={() => toggleFilter('decades', d)}
                  >
                    {d}
                  </button>
                ))}
              </div>
            </div>

            <div className="config-group" style={{ marginBottom: 0 }}>
              <span className="config-label">Genres</span>
              <div className="chip-row">
                {GENRES.map((g) => (
                  <button
                    key={g}
                    className={`chip ${state.config.genres.includes(g) ? 'selected' : ''}`}
                    onClick={() => toggleFilter('genres', g)}
                  >
                    {g}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* ACTIVE PROJECTOR GAME BOARD */
        <div>
          {/* Emergency Host Override Drawer (spoiler-free!) */}
          {showOverride && (
            <div className="override-drawer">
              <div style={{ fontSize: '0.88rem', fontWeight: 700, color: '#fca5a5' }}>
                Emergency Host Override (if Judge phone disconnects):
              </div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {state.phase === PHASES.LISTENING && (
                  <>
                    <button className="btn btn-sm btn-danger" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'wrong' }, true)}>
                      Wrong
                    </button>
                    <button className="btn btn-sm btn-mint" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'right' }, true)}>
                      Right
                    </button>
                    <button className="btn btn-sm btn-gold" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'token' }, true)}>
                      Right + Token
                    </button>
                    <button className="btn btn-sm" onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}>
                      Free Redraw
                    </button>
                  </>
                )}
                {state.phase === PHASES.STEAL_JUDGING && (
                  <>
                    <button className="btn btn-sm btn-mint" onClick={() => handleGameAction(null, 'STEAL_JUDGE_DECISION', { decision: 'right' }, true)}>
                      Stealer Right
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => handleGameAction(null, 'STEAL_JUDGE_DECISION', { decision: 'wrong' }, true)}>
                      Stealer Wrong
                    </button>
                  </>
                )}
                {state.config.gameMode === 'traditional' &&
                  [PHASES.PLACING, PHASES.STEAL_WINDOW, PHASES.REVEAL].includes(state.phase) && (
                    <>
                      {!state.bonusAwardedThisTurn && (
                        <button
                          className="btn btn-sm btn-gold"
                          onClick={() => handleGameAction(null, 'AWARD_BONUS_TOKEN', {}, true)}
                        >
                          ★ Bonus Token (Song+Artist)
                        </button>
                      )}
                      {state.phase === PHASES.STEAL_WINDOW && (
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => handleGameAction(null, 'SKIP_CHALLENGE_WINDOW', {}, true)}
                        >
                          Reveal Now
                        </button>
                      )}
                    </>
                  )}
                {state.phase === PHASES.REVEAL && (
                  <button className="btn btn-sm btn-primary" onClick={() => handleGameAction(null, 'NEXT_TURN', {}, true)}>
                    Next Turn
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Center Stage (Audio Player + Phase Banner — Zero Spoilers!) */}
          <div className={`stage-card ${state.phase === PHASES.STEAL_WINDOW ? 'steal-alert' : ''}`}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <div className="vinyl-wrap">
                <div className={`vinyl ${state.audioState.isPlaying ? 'spinning' : ''}`}>
                  <Disc3 size={28} color="#fff" />
                </div>
              </div>
              <div className={`eq-bars ${state.audioState.isPlaying ? 'active' : ''}`}>
                <span />
                <span />
                <span />
                <span />
              </div>
            </div>

            {/* Phase Info */}
            <div>
              <div className="phase-kicker">
                Round {state.round} • Judge: {judgePlayer?.name || '-'}
              </div>

              {state.phase === PHASES.LOADING_SONG && (
                <>
                  <h2 className="stage-headline">Cueing up the next track...</h2>
                  <p className="stage-sub">
                    {state.config.audioSource === 'spotify'
                      ? 'Fetching a spoiler-free full track from Spotify...'
                      : 'Fetching a spoiler-free preview from iTunes...'}
                  </p>
                </>
              )}

              {state.phase === PHASES.LISTENING && (
                <>
                  <h2 className="stage-headline">
                    <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span> is guessing!
                  </h2>
                  <p className="stage-sub">
                    Guess the <strong>Song Title</strong> and/or <strong>Artist</strong> aloud. Judge ({judgePlayer?.name}) scores on their phone.
                  </p>
                  {state.audioState.error && (
                    <p style={{ color: '#f87171', marginTop: '0.5rem', fontSize: '0.9rem' }}>
                      {state.audioState.error}
                    </p>
                  )}
                </>
              )}

              {state.phase === PHASES.PLACING && (
                <>
                  <h2 className="stage-headline">
                    {state.config.gameMode === 'traditional' ? (
                      <>
                        <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span> is placing the year!
                      </>
                    ) : (
                      <>
                        Nice! <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span> is placing the card...
                      </>
                    )}
                  </h2>
                  <p className="stage-sub">
                    {state.config.gameMode === 'traditional'
                      ? state.bonusAwardedThisTurn
                        ? '★ Bonus Token earned for naming Song + Artist! Lock in your timeline spot.'
                        : 'Place the card in chronological order! Name Song + Artist aloud for a Bonus Token.'
                      : `${state.lastOutcome?.message ? `★ ${state.lastOutcome.message} ` : ''}Watch their timeline below as they pick a year slot!`}
                  </p>
                </>
              )}

              {state.phase === PHASES.STEAL_WINDOW && (
                <>
                  <h2 className="stage-headline" style={{ color: '#ffb800' }}>
                    <Zap size={28} style={{ verticalAlign: 'middle' }} />{' '}
                    {state.stealReason === 'TRADITIONAL_CHALLENGE'
                      ? 'CHALLENGE / STEAL WINDOW!'
                      : 'STEAL WINDOW OPEN!'}
                  </h2>
                  <p className="stage-sub">
                    {state.stealReason === 'TRADITIONAL_CHALLENGE'
                      ? `${activePlayer?.name} locked in their spot! Think they're wrong? Buzz in with 1 Token to challenge!`
                      : state.stealReason === 'ORDER_WRONG'
                        ? 'Wrong timeline spot! (Year still hidden!) First player with a token to buzz in places it!'
                        : 'Missed Song/Artist! First player with a token to buzz in guesses & places it!'}
                  </p>
                  <div className="steal-bar-wrap">
                    <div className="steal-bar-track">
                      <div
                        className="steal-bar-fill"
                        style={{
                          width: `${Math.min(100, (stealRemainingMs / (state.config.stealSeconds * 1000)) * 100)}%`,
                        }}
                      />
                    </div>
                  </div>
                </>
              )}

              {state.phase === PHASES.STEAL_JUDGING && (
                <>
                  <h2 className="stage-headline" style={{ color: '#ffb800' }}>
                    ⚡ {stealerPlayer?.name} BUZZED IN!
                  </h2>
                  <p className="stage-sub">
                    Guess the Song Title or Artist aloud for Judge <strong>{judgePlayer?.name}</strong>!
                  </p>
                </>
              )}

              {state.phase === PHASES.STEAL_PLACING && (
                <>
                  <h2 className="stage-headline" style={{ color: '#ffb800' }}>
                    ⚡ {stealerPlayer?.name} is placing the stolen card!
                  </h2>
                  <p className="stage-sub">Get the chronological order right to keep it!</p>
                </>
              )}

              {state.phase === PHASES.REVEAL && state.currentCard && (
                <>
                  <h2 className="stage-headline">{state.lastOutcome?.message || 'Track Revealed!'}</h2>
                  <p className="stage-sub">{state.lastOutcome?.detail}</p>
                  <div className="reveal-card">
                    <div className="reveal-year">{state.currentCard.year}</div>
                    <div>
                      <div style={{ fontSize: '1.25rem', fontWeight: 800 }}>{state.currentCard.title}</div>
                      <div style={{ color: '#cbd5e1', fontSize: '0.95rem' }}>
                        {state.currentCard.artist} • {state.currentCard.genre}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {state.phase === PHASES.GAME_OVER && (
                <>
                  <h2 className="stage-headline" style={{ color: '#ffb800' }}>
                    <Trophy size={30} style={{ verticalAlign: 'middle' }} /> {winnerPlayer?.name} WINS!
                  </h2>
                  <p className="stage-sub">
                    Reached {state.config.cardsToWin} cards in chronological order!
                  </p>
                  {state.currentCard && (
                    <div className="reveal-card">
                      <div className="reveal-year">{state.currentCard.year}</div>
                      <div>
                        <div style={{ fontSize: '1.15rem', fontWeight: 800 }}>{state.currentCard.title}</div>
                        <div style={{ color: '#cbd5e1', fontSize: '0.9rem' }}>{state.currentCard.artist}</div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Right Controls: Clean Play Button OR Next Turn */}
            <div className="audio-controls">
              {state.phase === PHASES.REVEAL ? (
                <button
                  className="btn btn-primary btn-lg"
                  onClick={() => handleGameAction(null, 'NEXT_TURN', {}, true)}
                >
                  Next Turn <ArrowRight size={20} />
                </button>
              ) : state.phase === PHASES.GAME_OVER ? (
                <button className="btn btn-gold btn-lg" onClick={handleStartGame}>
                  Play Again
                </button>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button
                      className="btn btn-primary btn-lg"
                      disabled={state.audioState.loading || state.phase === PHASES.LOADING_SONG}
                      onClick={togglePlay}
                    >
                      {state.audioState.isPlaying ? <Pause size={22} /> : <Play size={22} />}
                      {state.audioState.isPlaying ? 'Pause' : 'Play'}
                    </button>
                    <button
                      className="btn"
                      disabled={state.audioState.loading || state.phase === PHASES.LOADING_SONG}
                      onClick={() => audioRef.current?.replay().catch(() => {})}
                      title="Replay from start"
                    >
                      <RotateCcw size={18} />
                    </button>
                    {state.config.audioSource === 'spotify' && (
                      <button
                        className="btn"
                        disabled={!state.audioState.isPlaying}
                        onClick={() => audioRef.current?.skipForward(30000).catch(() => {})}
                        title="Skip ahead 30 seconds"
                      >
                        <FastForward size={18} /> +30s
                      </button>
                    )}
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{ width: `${Math.round((state.audioState.progress || 0) * 100)}%` }}
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          {/* All Players' Chronological Timelines (Stealer & Active Player pinned to top) */}
          <div className="timelines-list">
            {[...state.players]
              .sort((a, b) => {
                const rank = (pl) => {
                  if (stealerPlayer?.id && pl.id === stealerPlayer.id) return 0;
                  if (activePlayer?.id && pl.id === activePlayer.id) return 1;
                  return 2;
                };
                return rank(a) - rank(b);
              })
              .map((p) => {
              const isAct = p.id === activePlayer?.id;
              const isJdg = p.id === judgePlayer?.id;
              const isStl = p.id === stealerPlayer?.id;
              const showLiveSlot =
                ((state.phase === PHASES.PLACING ||
                  (state.phase === PHASES.STEAL_WINDOW &&
                    state.stealReason === 'TRADITIONAL_CHALLENGE')) &&
                  isAct) ||
                (state.phase === PHASES.STEAL_PLACING && isStl);

              return (
                <div
                  key={p.id}
                  className={`timeline-row ${isAct ? 'is-active' : ''} ${isStl ? 'is-stealing' : ''}`}
                >
                  <div className="player-meta">
                    <div className="player-name-line">
                      <span className="avatar-dot" style={{ background: p.color }} />
                      <span>{p.name}</span>
                      <span className={`status-dot ${p.connected ? '' : 'offline'}`} />
                    </div>
                    <div className="role-pills">
                      {isAct && <span className="pill pill-active">Active</span>}
                      {isJdg && <span className="pill pill-judge">Judge</span>}
                      {isStl && <span className="pill pill-steal">Stealing</span>}
                    </div>
                    <div className="player-stats">
                      <span>🎵 {p.timeline.length}/{state.config.cardsToWin}</span>
                      <span>🪙 {p.tokens}</span>
                    </div>
                  </div>

                  <div className="cards-strip">
                    {p.timeline.length === 0 && !showLiveSlot && (
                      <div style={{ color: '#64748b', fontSize: '0.9rem', padding: '0.5rem 0' }}>
                        No cards yet
                      </div>
                    )}

                    {showLiveSlot && state.previewSlot === 0 && (
                      <div className="song-card mystery-slot">
                        <strong style={{ fontSize: '1.8rem' }}>?</strong>
                        <span style={{ fontSize: '0.72rem' }}>PLACING</span>
                      </div>
                    )}

                    {p.timeline.map((card, idx) => (
                      <React.Fragment key={`${card.id}-${idx}`}>
                        <div className={`song-card dec-${card.decade}`}>
                          <div className="card-year">{card.year}</div>
                          <div>
                            <div className="card-title">{card.title}</div>
                            <div className="card-artist">{card.artist}</div>
                          </div>
                        </div>
                        {showLiveSlot && state.previewSlot === idx + 1 && (
                          <div className="song-card mystery-slot">
                            <strong style={{ fontSize: '1.8rem' }}>?</strong>
                            <span style={{ fontSize: '0.72rem' }}>PLACING</span>
                          </div>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
