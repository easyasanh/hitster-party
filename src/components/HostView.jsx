import React, { useEffect, useMemo, useRef, useState } from 'react';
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
  SkipForward,
} from 'lucide-react';
import { DECADES, GENRES } from '../data/songs';
import { createAudioProvider } from '../audio/audioAdapter';
import {
  SPOTIFY_TOKENS_KEY,
  isSpotifyConnected,
  startSpotifyLogin,
  disconnectSpotify,
  saveSpotifyTokensPayload,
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
import { getT, resolveOutcome } from '../i18n';

export default function HostView({
  initialRoomCode = '',
  initialAudioSource = 'itunes',
  spotifyNotice = null,
  isEmbedded = false,
  lang = 'en',
  onLangChange,
  onBack,
}) {
  const embedded =
    isEmbedded ||
    (typeof window !== 'undefined' && window.location.search.includes('embed=1'));

  const [state, setState] = useState(() => {
    const base = createInitialGameState((initialRoomCode || generateRoomCode()).toUpperCase());
    return {
      ...base,
      config: { ...base.config, audioSource: initialAudioSource },
    };
  });
  const stateRef = useRef(state);
  stateRef.current = state;

  const langRef = useRef(lang);
  langRef.current = lang;

  const [qrUrl, setQrUrl] = useState('');
  const [peerStatus, setPeerStatus] = useState('connecting');
  const [showOverride, setShowOverride] = useState(false);
  const [stealRemainingMs, setStealRemainingMs] = useState(0);
  const [spotifyConnected, setSpotifyConnected] = useState(() => isSpotifyConnected());
  const [localSpotifyNotice, setLocalSpotifyNotice] = useState(spotifyNotice);

  const netRef = useRef(null);
  const audioRef = useRef(null);
  const stealTimerRef = useRef(null);
  const loadingTokenRef = useRef(0);
  const matchSeqRef = useRef(0);
  const awardedMatchRef = useRef(null);

  const t = getT(lang);

  useEffect(() => {
    if (spotifyNotice) setLocalSpotifyNotice(spotifyNotice);
  }, [spotifyNotice]);

  // Listen for Spotify OAuth popup completion via postMessage or localStorage sync
  useEffect(() => {
    const onMessage = (e) => {
      if (e.origin !== window.location.origin) return;
      if (e.data?.type !== 'HITSTER_SPOTIFY_AUTH') return;
      if (e.data.ok) {
        if (e.data.tokens) saveSpotifyTokensPayload(e.data.tokens);
        setSpotifyConnected(true);
        setLocalSpotifyNotice(getT(langRef.current).spotifyConnectedNotice);
        setState((prev) => ({
          ...prev,
          config: { ...prev.config, audioSource: 'spotify' },
        }));
      } else if (e.data.error) {
        setLocalSpotifyNotice(e.data.error);
      }
    };

    const onStorage = (e) => {
      if (e.key === SPOTIFY_TOKENS_KEY) {
        const connected = isSpotifyConnected();
        setSpotifyConnected(connected);
        if (connected) {
          setLocalSpotifyNotice(getT(langRef.current).spotifyConnectedNotice);
        }
      }
    };

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const joinLink =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}?room=${state.roomCode}`
      : '';

  // Load settings passed from Boardroom Arcade Lobby if present
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const autoStartedRef = useRef(false);
  const expectedPlayers = useMemo(() => {
    if (typeof window === 'undefined') return 0;
    return Number(new URLSearchParams(window.location.search).get('expected')) || 0;
  }, []);

  useEffect(() => {
    if (!initialRoomCode) {
      setSettingsLoaded(true);
      return;
    }
    loadLobbyLaunchSettings(initialRoomCode)
      .then((settings) => {
        if (settings) {
          setState((prev) => ({
            ...prev,
            config: {
              ...prev.config,
              ...(settings.gameMode ? { gameMode: settings.gameMode } : {}),
              ...(settings.winTarget ? { cardsToWin: Number(settings.winTarget) } : {}),
              ...(settings.audioSource ? { audioSource: settings.audioSource } : {}),
              ...(settings.themePack ? { themePack: settings.themePack } : {}),
              ...(Array.isArray(settings.decades) && settings.decades.length > 0
                ? { decades: settings.decades }
                : {}),
              ...(Array.isArray(settings.genres) && settings.genres.length > 0
                ? { genres: settings.genres }
                : {}),
            },
          }));
        }
        setSettingsLoaded(true);
      })
      .catch(() => setSettingsLoaded(true));
  }, [initialRoomCode]);

  // Auto-start when embedded from Lobby (unless Spotify Premium still needs login)
  useEffect(() => {
    if (!embedded || !settingsLoaded || autoStartedRef.current || state.phase !== PHASES.LOBBY) return undefined;
    if (state.config.audioSource === 'spotify' && !spotifyConnected) return undefined;
    const minNeeded = Math.max(2, expectedPlayers);
    if (state.players.length < minNeeded) return undefined;
    const timer = setTimeout(() => {
      if (autoStartedRef.current || stateRef.current.phase !== PHASES.LOBBY) return;
      if (stateRef.current.config.audioSource === 'spotify' && !spotifyConnected) return;
      autoStartedRef.current = true;
      matchSeqRef.current += 1;
      setState((prev) => startNewGame(prev));
    }, 850);
    return () => clearTimeout(timer);
  }, [embedded, settingsLoaded, expectedPlayers, state.phase, state.players.length, state.config.audioSource, spotifyConnected]);

  // Trophy Board Wiring: post HARIZ_AWARD_POINTS exactly once per completed match
  useEffect(() => {
    if (state.phase !== PHASES.GAME_OVER || state.players.length === 0) return;
    const matchId = `hitster-${state.roomCode}-${matchSeqRef.current || 1}`;
    if (awardedMatchRef.current === matchId) return;
    awardedMatchRef.current = matchId;

    const ranked = [...state.players].sort((a, b) => {
      if (a.id === state.winnerId) return -1;
      if (b.id === state.winnerId) return 1;
      return b.timeline.length - a.timeline.length || b.tokens - a.tokens;
    });

    const trophyScale = [3, 2, 1];
    const entries = ranked
      .map((p, idx) => ({
        name: p.name,
        color: p.color,
        points: trophyScale[idx] || 0,
        win: p.id === state.winnerId || idx === 0,
      }))
      .filter((e) => e.points > 0);

    if (typeof window !== 'undefined' && window.self !== window.top && entries.length > 0) {
      window.parent.postMessage({ type: 'HARIZ_AWARD_POINTS', matchId, entries }, '*');
    }
  }, [state.phase, state.roomCode, state.players, state.winnerId]);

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

  // Generate QR code (only when standalone, not embedded)
  useEffect(() => {
    if (!joinLink || embedded) return;
    QRCode.toDataURL(joinLink, {
      width: 240,
      margin: 1,
      color: { dark: '#111312', light: '#f4ebd9' },
    })
      .then(setQrUrl)
      .catch(() => {});
  }, [joinLink, embedded]);

  // Initialise Audio Provider whenever audioSource changes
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

  // Load a playable song whenever we enter LOADING_SONG or loadNonce increments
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
        deck: current.deck,
        usedSongIds: current.usedSongIds,
        audioState: {
          isPlaying: false,
          ended: false,
          progress: 0,
          loading: false,
          error: 'audioLoadError',
        },
      }));
    };

    loadPlayableSong();
  }, [state.phase, state.round, state.loadNonce]);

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
          const detailKey =
            prev.stealReason === 'ORDER_WRONG' ? 'noStealOrderDetail' : 'noStealSongDetail';
          const outT = getT(langRef.current).outcomes;
          return {
            ...prev,
            phase: PHASES.REVEAL,
            stealEndsAt: null,
            lastOutcome: {
              type: 'discarded',
              msgKey: 'noStealMsg',
              detailKey,
              message: outT.noStealMsg,
              detail: outT[detailKey],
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

  // Resolve Classic Hitster turn (after challenge window expires or challenger places)
  const resolveTraditionalTurn = (prev, challengerSlot) => {
    audioRef.current?.stop();
    const active = getActivePlayer(prev);
    const stealer = getStealerPlayer(prev);
    const activeOk = isValidPlacement(active.timeline, prev.activeLockedSlot, prev.currentCard.year);
    const outT = getT(langRef.current).outcomes;

    if (activeOk) {
      const newTimeline = insertCardIntoTimeline(active.timeline, prev.currentCard, prev.activeLockedSlot);
      const won = newTimeline.length >= prev.config.cardsToWin;
      if (won) sfx.playWin();
      else sfx.playCorrect();
      const params = { active: active.name, stealer: stealer?.name || '', year: prev.currentCard.year };
      const detailKey = stealer ? 'tradCorrectFailChallenge' : 'tradCorrectFit';
      return {
        ...prev,
        players: prev.players.map((p) => (p.id === active.id ? { ...p, timeline: newTimeline } : p)),
        phase: won ? PHASES.GAME_OVER : PHASES.REVEAL,
        winnerId: won ? active.id : null,
        previewSlot: null,
        stealEndsAt: null,
        lastOutcome: {
          type: 'correct',
          msgKey: 'tradCorrectMsg',
          detailKey,
          params,
          message: outT.tradCorrectMsg(params),
          detail: outT[detailKey](params),
        },
      };
    }

    // Active player was wrong: check if challenger succeeded
    if (stealer && typeof challengerSlot === 'number') {
      const stealOk = isValidPlacement(stealer.timeline, challengerSlot, prev.currentCard.year);
      const params = { active: active.name, stealer: stealer.name, year: prev.currentCard.year };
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
            msgKey: 'tradStolenMsg',
            detailKey: 'tradStolenDetail',
            params,
            message: outT.tradStolenMsg(params),
            detail: outT.tradStolenDetail(params),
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
          msgKey: 'tradBothMissedMsg',
          detailKey: 'tradBothMissedDetail',
          params,
          message: outT.tradBothMissedMsg(params),
          detail: outT.tradBothMissedDetail,
        },
      };
    }

    sfx.playWrong();
    const params = { active: active.name };
    return {
      ...prev,
      phase: PHASES.REVEAL,
      previewSlot: null,
      stealEndsAt: null,
      lastOutcome: {
        type: 'wrong',
        msgKey: 'tradMissedMsg',
        detailKey: 'tradMissedDetail',
        params,
        message: outT.tradMissedMsg(params),
        detail: outT.tradMissedDetail,
      },
    };
  };

  // Action Handlers (shared by remote phones AND host override)
  const handleGameAction = (playerId, action, payload = {}, isOverride = false) => {
    const s = stateRef.current;
    const active = getActivePlayer(s);
    const judge = getJudgePlayer(s);
    const stealer = getStealerPlayer(s);
    const outT = getT(langRef.current).outcomes;

    // 1. Skip / Redraw Song (active player spends 1 token, or host free redraw including during LOADING_SONG)
    if (action === 'SKIP_SONG') {
      const canSkipPhase =
        s.phase === PHASES.LISTENING ||
        (s.config.gameMode === 'traditional' && s.phase === PHASES.PLACING) ||
        (isOverride && (s.phase === PHASES.LOADING_SONG || s.phase === PHASES.PLACING));
      if (!canSkipPhase) return;
      if (!isOverride && playerId !== active?.id) return;
      if (!isOverride && (!active || active.tokens < 1)) return;

      audioRef.current?.stop();
      if (!isOverride) sfx.playStealBuzz();
      setState((prev) => {
        const nextPlayers = prev.players.map((p) =>
          p.id === active?.id && !isOverride ? { ...p, tokens: Math.max(0, p.tokens - 1) } : p
        );
        return {
          ...prev,
          players: nextPlayers,
          phase: PHASES.LOADING_SONG,
          loadNonce: (prev.loadNonce || 0) + 1,
          currentCard: null,
          previewSlot: null,
          activeLockedSlot: null,
          bonusAwardedThisTurn: false,
          audioState: { isPlaying: false, ended: false, progress: 0, loading: true, error: null },
        };
      });
      return;
    }

    // 1b. Classic Mode: Judge awards bonus token for naming Song + Artist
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

    // 1c. Classic Mode: Skip remaining challenge countdown & reveal immediately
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
          const params = { active: active?.name || '' };
          setState((prev) => {
            const detailKey =
              prev.players.length < 3 ? 'twoPlayerNoStealDetail' : 'noTokensToStealDetail';
            return {
              ...prev,
              phase: PHASES.REVEAL,
              lastOutcome: {
                type: 'wrong',
                msgKey: 'songMissedMsg',
                detailKey,
                params,
                message: outT.songMissedMsg(params),
                detail: outT[detailKey],
              },
            };
          });
        }
      } else {
        const earnedToken = decision === 'token';
        if (earnedToken) sfx.playToken();
        else sfx.playCorrect();
        const params = { active: active?.name || '' };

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
              ? {
                  type: 'bonus',
                  msgKey: 'bonusEarnedMsg',
                  params,
                  message: outT.bonusEarnedMsg(params),
                }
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
          const params = { active: active.name, year: s.currentCard.year };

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
              msgKey: 'andiaCorrectMsg',
              detailKey: 'andiaCorrectDetail',
              params,
              message: outT.andiaCorrectMsg(params),
              detail: outT.andiaCorrectDetail(params),
            },
          }));
        } else {
          sfx.playWrong();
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
            const params = { active: active.name };
            setState((prev) => ({
              ...prev,
              phase: PHASES.REVEAL,
              previewSlot: null,
              lastOutcome: {
                type: 'wrong',
                msgKey: 'andiaWrongSpotMsg',
                detailKey: 'andiaWrongSpotDetail',
                params,
                message: outT.andiaWrongSpotMsg(params),
                detail: outT.andiaWrongSpotDetail,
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
        const params = { stealer: stealer.name, year: s.currentCard.year };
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
              msgKey: 'andiaStolenMsg',
              detailKey: 'andiaStolenDetail',
              params,
              message: outT.andiaStolenMsg(params),
              detail: outT.andiaStolenDetail(params),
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
              msgKey: 'stealMissedTimelineMsg',
              detailKey: 'tokenSpentDiscarded',
              params,
              message: outT.stealMissedTimelineMsg(params),
              detail: outT.tokenSpentDiscarded,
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
        if (prev.phase !== PHASES.STEAL_WINDOW) return prev;
        const nextPlayers = prev.players.map((p) =>
          p.id === challenger.id ? { ...p, tokens: Math.max(0, p.tokens - 1) } : p
        );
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
        const params = { stealer: stealer?.name || '' };
        setState((prev) => ({
          ...prev,
          phase: PHASES.REVEAL,
          lastOutcome: {
            type: 'wrong',
            msgKey: 'stealGuessWrongMsg',
            detailKey: 'tokenSpentDiscarded',
            params,
            message: outT.stealGuessWrongMsg(params),
            detail: outT.tokenSpentDiscarded,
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

  // Initialise Host Network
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
              // Late joiner during active game: deal startingCards so they start on fair footing!
              let currentDeckState = prev;
              const starterTimeline = [];
              for (let i = 0; i < prev.config.startingCards; i++) {
                const drawn = drawNextCard(currentDeckState);
                if (drawn.card) {
                  starterTimeline.push(drawn.card);
                  currentDeckState = {
                    ...currentDeckState,
                    deck: drawn.deck,
                    usedSongIds: drawn.usedSongIds,
                  };
                }
              }
              starterTimeline.sort((a, b) => a.year - b.year);

              return {
                ...prev,
                deck: currentDeckState.deck,
                usedSongIds: currentDeckState.usedSongIds,
                players: [
                  ...prev.players,
                  {
                    id: msg.playerId,
                    name: msg.name || `Player ${prev.players.length + 1}`,
                    color: msg.color || AVATAR_COLORS[prev.players.length % AVATAR_COLORS.length],
                    tokens: Math.min(prev.config.startingTokens, prev.config.maxTokens),
                    timeline: starterTimeline,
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
                  tokens: Math.min(prev.config.startingTokens, prev.config.maxTokens),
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

  // Config Helpers (strictly enforcing startingTokens <= maxTokens)
  const updateConfig = (patch) => {
    setState((prev) => {
      const next = { ...prev.config, ...patch };
      if (next.startingTokens > next.maxTokens) {
        if ('maxTokens' in patch) {
          next.startingTokens = next.maxTokens;
        } else {
          next.startingTokens = next.maxTokens;
        }
      }
      return {
        ...prev,
        config: next,
      };
    });
  };

  const toggleFilter = (key, val) => {
    setState((prev) => {
      const list = prev.config[key];
      const exists = list.includes(val);
      if (exists && list.length === 1) return prev;
      return {
        ...prev,
        config: {
          ...prev.config,
          [key]: exists ? list.filter((x) => x !== val) : [...list, val],
        },
      };
    });
  };

  // Clamp activePlayerIndex & judgeIndex cleanly whenever a player is removed
  const kickPlayer = (id) => {
    netRef.current?.kickPlayer(id);
    setState((prev) => {
      const removedIdx = prev.players.findIndex((p) => p.id === id);
      if (removedIdx === -1) return prev;
      const nextPlayers = prev.players.filter((p) => p.id !== id);
      const count = nextPlayers.length;

      if (count === 0) {
        return {
          ...prev,
          players: [],
          activePlayerIndex: 0,
          judgeIndex: 0,
          stealerId: null,
          phase: PHASES.LOBBY,
        };
      }

      let nextActive = prev.activePlayerIndex;
      if (removedIdx < prev.activePlayerIndex) {
        nextActive = prev.activePlayerIndex - 1;
      }
      nextActive = Math.max(0, Math.min(nextActive, count - 1));

      let nextJudge = 0;
      if (count >= 2) {
        nextJudge = prev.judgeIndex;
        if (removedIdx < prev.judgeIndex) {
          nextJudge = prev.judgeIndex - 1;
        }
        nextJudge = Math.max(0, Math.min(nextJudge, count - 1));
        if (removedIdx === prev.judgeIndex || nextJudge === nextActive) {
          nextJudge = (nextActive - 1 + count) % count;
        }
      }

      const wasStealer = prev.stealerId === id;
      const nextPhase =
        prev.phase !== PHASES.LOBBY && count < 2
          ? PHASES.LOBBY
          : wasStealer && (prev.phase === PHASES.STEAL_JUDGING || prev.phase === PHASES.STEAL_PLACING)
            ? PHASES.REVEAL
            : prev.phase;

      return {
        ...prev,
        players: nextPlayers,
        activePlayerIndex: nextActive,
        judgeIndex: nextJudge,
        stealerId: wasStealer ? null : prev.stealerId,
        phase: nextPhase,
      };
    });
  };

  const handleStartGame = () => {
    if (state.players.length < 2) return;
    matchSeqRef.current += 1;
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

  const handleConnectSpotify = async () => {
    const res = await startSpotifyLogin();
    if (res?.blocked) {
      setLocalSpotifyNotice(t.spotifyPopupBlocked);
    }
  };

  const activePlayer = getActivePlayer(state);
  const judgePlayer = getJudgePlayer(state);
  const stealerPlayer = getStealerPlayer(state);
  const winnerPlayer = state.players.find((p) => p.id === state.winnerId);
  const resolvedOutcome = resolveOutcome(state.lastOutcome, lang);

  const audioErrorText =
    state.audioState.error === 'audioLoadError'
      ? t.audioLoadError
      : state.audioState.error || '';

  // Partition timelines: Featured (Stealer & Active) prominently on top; others in compact 2-column grid below
  const featuredPlayers = [];
  const otherPlayers = [];
  for (const p of state.players) {
    if ((stealerPlayer && p.id === stealerPlayer.id) || (activePlayer && p.id === activePlayer.id)) {
      featuredPlayers.push(p);
    } else {
      otherPlayers.push(p);
    }
  }
  featuredPlayers.sort((a, b) => {
    if (stealerPlayer && a.id === stealerPlayer.id) return -1;
    if (stealerPlayer && b.id === stealerPlayer.id) return 1;
    return 0;
  });

  const renderTimelineRow = (p, compact = false) => {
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
        className={`timeline-row ${isAct ? 'is-active' : ''} ${isStl ? 'is-stealing' : ''} ${compact ? 'is-compact' : ''}`}
      >
        <div className="player-meta">
          <div className="player-name-line">
            <span className="avatar-dot" style={{ background: p.color }} />
            <span className="player-name-text">{p.name}</span>
            <span className={`status-dot ${p.connected ? '' : 'offline'}`} />
          </div>
          <div className="role-pills">
            {isAct && <span className="pill pill-active">{t.roleActive}</span>}
            {isJdg && <span className="pill pill-judge">{t.roleJudge}</span>}
            {isStl && <span className="pill pill-steal">{t.roleStealing}</span>}
          </div>
          <div className="player-stats">
            <span>🎵 {p.timeline.length}/{state.config.cardsToWin}</span>
            <span>🪙 {p.tokens}</span>
          </div>
        </div>

        <div className="cards-strip">
          {p.timeline.length === 0 && !showLiveSlot && (
            <div className="empty-strip-hint">{t.noCardsYet}</div>
          )}

          {showLiveSlot && state.previewSlot === 0 && (
            <div className="song-card mystery-slot">
              <strong style={{ fontSize: '1.6rem' }}>?</strong>
              <span style={{ fontSize: '0.7rem' }}>{t.placingBadge}</span>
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
                  <strong style={{ fontSize: '1.6rem' }}>?</strong>
                  <span style={{ fontSize: '0.7rem' }}>{t.placingBadge}</span>
                </div>
              )}
            </React.Fragment>
          ))}
        </div>
      </div>
    );
  };

  return (
    <div className="host-shell">
      {/* Top Bar */}
      <div className="host-topbar">
        {!embedded && (
          <div className="logo-inline">
            <Disc3 size={28} color="#e59f3c" />
            <span>HITSTER PARTY</span>
          </div>
        )}

        <div className="host-topbar-actions">
          {!embedded && (
            <div className="room-pill">
              <span>{t.roomLabel}</span>
              <strong>{state.roomCode}</strong>
              <span
                className={`status-dot ${peerStatus === 'ready' ? '' : 'offline'}`}
                title={`${t.hostNetTitle}: ${peerStatus}`}
              />
            </div>
          )}

          {state.phase !== PHASES.LOBBY && (
            <>
              <button
                className="btn btn-sm"
                onClick={() => setShowOverride((v) => !v)}
                title={t.overrideTitle}
              >
                <ShieldAlert size={15} color="#e59f3c" />
                {t.overrideLabel}
              </button>
              {!embedded && (
                <button className="btn btn-sm" onClick={handleBackToLobby}>
                  {t.lobbyBtn}
                </button>
              )}
            </>
          )}

          {!embedded && (
            <>
              {state.phase === PHASES.LOBBY && (
                <button className="btn btn-sm" onClick={onBack}>
                  {t.exitBtn}
                </button>
              )}
              <button className="btn btn-sm" onClick={handleReturnToPartyHub}>
                {t.partyHubBtn}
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
        <div
          className={`lobby-grid ${embedded ? 'lobby-grid-embedded' : ''}`}
          style={embedded ? { gridTemplateColumns: '1fr', maxWidth: 680, margin: '0 auto', width: '100%' } : undefined}
        >
          {/* Left: Players (+ QR when standalone) */}
          <div className="panel panel-roster">
            <h3>
              <Users size={20} color="#2ec4b6" /> {t.joinPartyTitle}
            </h3>

            {!embedded && (
              <div className="qr-hero">
                <div className="qr-box">
                  {qrUrl ? <img src={qrUrl} alt="Join QR Code" /> : <div style={{ width: 150, height: 150 }} />}
                </div>
                <div>
                  <div className="qr-kicker">{t.scanQrLabel}</div>
                  <div className="room-code-big">{state.roomCode}</div>
                  <div className="join-url">{joinLink}</div>
                </div>
              </div>
            )}

            <div className="roster-header-row">
              <span className="config-label" style={{ margin: 0 }}>
                {t.playersConnected(state.players.length)}
              </span>
              {state.players.length === 2 && (
                <span className="two-player-note">{t.twoPlayerHint}</span>
              )}
            </div>

            <div className="player-roster">
              {state.players.length === 0 ? (
                <div className="roster-empty">
                  {embedded ? t.waitingPlayersEmbedded : t.waitingPlayers}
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
                      title={t.removePlayerTitle}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))
              )}
            </div>

            {embedded && state.config.audioSource === 'spotify' && !spotifyConnected && (
              <div className="spotify-box" style={{ marginBottom: 10 }}>
                <span className="spotify-prompt-text">{t.spotifyPrompt}</span>
                <button className="btn btn-sm btn-mint" onClick={handleConnectSpotify}>
                  <Music2 size={15} /> {t.spotifyConnectBtn}
                </button>
                {localSpotifyNotice && <div className="spotify-notice">{localSpotifyNotice}</div>}
              </div>
            )}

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
                ? t.connectSpotifyFirst
                : state.players.length < 2
                  ? t.needTwoPlayers
                  : t.startGameBtn(state.players.length)}
            </button>
          </div>

          {/* Right: Game Configuration (standalone only; Lobby already configures settings when embedded) */}
          {!embedded && (
          <div className="panel panel-settings">
            <h3>
              <Settings size={20} color="#e59f3c" /> {t.settingsTitle}
            </h3>

            <div className="config-group">
              <span className="config-label">{t.gameModeLabel}</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${state.config.gameMode === 'custom' ? 'active' : ''}`}
                  onClick={() => updateConfig({ gameMode: 'custom' })}
                >
                  <strong>{t.modeAndiaTitle}</strong>
                  <small>{t.modeAndiaDesc}</small>
                </button>
                <button
                  className={`seg-btn ${state.config.gameMode === 'traditional' ? 'active' : ''}`}
                  onClick={() => updateConfig({ gameMode: 'traditional' })}
                >
                  <strong>{t.modeClassicTitle}</strong>
                  <small>{t.modeClassicDesc}</small>
                </button>
              </div>
            </div>

            <div className="config-group">
              <span className="config-label">{t.audioSourceLabel}</span>
              <div className="segmented">
                <button
                  className={`seg-btn ${state.config.audioSource === 'itunes' ? 'active' : ''}`}
                  onClick={() => updateConfig({ audioSource: 'itunes' })}
                >
                  <strong>{t.itunesTitle}</strong>
                  <small>{t.itunesDesc}</small>
                </button>
                <button
                  className={`seg-btn ${state.config.audioSource === 'spotify' ? 'active' : ''}`}
                  onClick={() => updateConfig({ audioSource: 'spotify' })}
                >
                  <strong>{t.spotifyTitle}</strong>
                  <small>{t.spotifyDesc}</small>
                </button>
              </div>

              {state.config.audioSource === 'spotify' && (
                <div className="spotify-box">
                  {spotifyConnected ? (
                    <>
                      <span className="spotify-connected-text">
                        ✓ {t.spotifyConnectedLabel}
                      </span>
                      <button
                        className="btn btn-sm"
                        onClick={() => {
                          disconnectSpotify();
                          setSpotifyConnected(false);
                          setLocalSpotifyNotice(null);
                        }}
                      >
                        {t.spotifyDisconnect}
                      </button>
                    </>
                  ) : (
                    <>
                      <span className="spotify-prompt-text">{t.spotifyPrompt}</span>
                      <button
                        className="btn btn-sm btn-mint"
                        onClick={handleConnectSpotify}
                      >
                        <Music2 size={15} /> {t.spotifyConnectBtn}
                      </button>
                    </>
                  )}
                  {localSpotifyNotice && (
                    <div className="spotify-notice">{localSpotifyNotice}</div>
                  )}
                </div>
              )}
            </div>

            <div className="config-group">
              <span className="config-label">{t.rulesTokensLabel}</span>
              <div className="stepper-grid">
                {[
                  [t.startingCards, 'startingCards', 0, 3],
                  [t.cardsToWin, 'cardsToWin', 4, 15],
                  [t.startTokens, 'startingTokens', 0, Math.min(5, state.config.maxTokens)],
                  [t.maxTokens, 'maxTokens', 1, 10],
                  [t.stealTimer, 'stealSeconds', 5, 20],
                ].map(([label, key, min, max]) => (
                  <div key={key} className="stepper-card">
                    <span>{label}</span>
                    <div className="stepper-controls">
                      <button
                        disabled={state.config[key] <= min}
                        onClick={() => updateConfig({ [key]: Math.max(min, state.config[key] - 1) })}
                      >
                        -
                      </button>
                      <strong>{state.config[key]}</strong>
                      <button
                        disabled={state.config[key] >= max}
                        onClick={() => updateConfig({ [key]: Math.min(max, state.config[key] + 1) })}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="config-group">
              <span className="config-label">{t.decadesLabel}</span>
              <div className="chip-row">
                {DECADES.map((d) => (
                  <button
                    key={d}
                    className={`chip ${state.config.decades.includes(d) ? 'selected' : ''}`}
                    onClick={() => toggleFilter('decades', d)}
                  >
                    {t.decades[d] || d}
                  </button>
                ))}
              </div>
            </div>

            <div className="config-group" style={{ marginBottom: 0 }}>
              <span className="config-label">{t.genresLabel}</span>
              <div className="chip-row">
                {GENRES.map((g) => (
                  <button
                    key={g}
                    className={`chip ${state.config.genres.includes(g) ? 'selected' : ''}`}
                    onClick={() => toggleFilter('genres', g)}
                  >
                    {t.genres[g] || g}
                  </button>
                ))}
              </div>
            </div>
          </div>
          )}
        </div>
      ) : (
        /* ACTIVE MAIN SCREEN GAME BOARD */
        <div className="active-board">
          {/* Emergency Host Override Drawer (spoiler-free!) */}
          {showOverride && (
            <div className="override-drawer">
              <div className="override-title">{t.overrideHeader}</div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {(state.phase === PHASES.LOADING_SONG || state.phase === PHASES.PLACING) && (
                  <button className="btn btn-sm btn-gold" onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}>
                    <SkipForward size={14} /> {t.overrideFreeRedraw}
                  </button>
                )}
                {state.phase === PHASES.LISTENING && (
                  <>
                    <button className="btn btn-sm btn-danger" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'wrong' }, true)}>
                      {t.overrideWrong}
                    </button>
                    <button className="btn btn-sm btn-mint" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'right' }, true)}>
                      {t.overrideRight}
                    </button>
                    <button className="btn btn-sm btn-gold" onClick={() => handleGameAction(null, 'JUDGE_DECISION', { decision: 'token' }, true)}>
                      {t.overrideRightToken}
                    </button>
                    <button className="btn btn-sm" onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}>
                      {t.overrideFreeRedraw}
                    </button>
                  </>
                )}
                {state.phase === PHASES.STEAL_JUDGING && (
                  <>
                    <button className="btn btn-sm btn-mint" onClick={() => handleGameAction(null, 'STEAL_JUDGE_DECISION', { decision: 'right' }, true)}>
                      {t.overrideStealerRight}
                    </button>
                    <button className="btn btn-sm btn-danger" onClick={() => handleGameAction(null, 'STEAL_JUDGE_DECISION', { decision: 'wrong' }, true)}>
                      {t.overrideStealerWrong}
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
                          {t.overrideBonusToken}
                        </button>
                      )}
                      {state.phase === PHASES.STEAL_WINDOW && (
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => handleGameAction(null, 'SKIP_CHALLENGE_WINDOW', {}, true)}
                        >
                          {t.overrideRevealNow}
                        </button>
                      )}
                    </>
                  )}
                {state.phase === PHASES.REVEAL && (
                  <button className="btn btn-sm btn-primary" onClick={() => handleGameAction(null, 'NEXT_TURN', {}, true)}>
                    {t.overrideNextTurn}
                  </button>
                )}
              </div>
            </div>
          )}

          {/* Center Stage (Audio Player + Phase Banner, Zero Spoilers!) */}
          <div className={`stage-card ${state.phase === PHASES.STEAL_WINDOW ? 'steal-alert' : ''}`}>
            <div style={{ display: 'flex', alignItems: 'center' }}>
              <div className="vinyl-wrap">
                <div className={`vinyl ${state.audioState.isPlaying ? 'spinning' : ''}`}>
                  <Disc3 size={24} color="#f4ebd9" />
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
                {t.roundJudge(state.round, judgePlayer?.name)}
              </div>

              {state.phase === PHASES.LOADING_SONG && (
                <>
                  <h2 className="stage-headline">{t.loadingHeadline}</h2>
                  <p className="stage-sub">
                    {state.config.audioSource === 'spotify' ? t.loadingSpotify : t.loadingItunes}
                  </p>
                  {audioErrorText && (
                    <div className="audio-error-box">
                      <span>{audioErrorText}</span>
                      <button
                        className="btn btn-sm btn-gold"
                        onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}
                      >
                        <SkipForward size={15} /> {t.skipSongRedraw}
                      </button>
                    </div>
                  )}
                </>
              )}

              {state.phase === PHASES.LISTENING && (
                <>
                  <h2 className="stage-headline">
                    <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span>{' '}
                    {lang === 'fr' ? 'devine !' : 'is guessing!'}
                  </h2>
                  <p className="stage-sub">
                    {t.listeningSubPrefix} <strong>{t.songTitle}</strong> {t.andOr}{' '}
                    <strong>{t.artist}</strong> {t.listeningSubSuffix(judgePlayer?.name || '-')}
                  </p>
                  {audioErrorText && (
                    <div className="audio-error-box">
                      <span>{audioErrorText}</span>
                      <button
                        className="btn btn-sm btn-gold"
                        onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}
                      >
                        <SkipForward size={15} /> {t.skipSongRedraw}
                      </button>
                    </div>
                  )}
                </>
              )}

              {state.phase === PHASES.PLACING && (
                <>
                  <h2 className="stage-headline">
                    {state.config.gameMode === 'traditional' ? (
                      <>
                        <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span>{' '}
                        {lang === 'fr' ? "place l'année !" : 'is placing the year!'}
                      </>
                    ) : (
                      <>
                        {lang === 'fr' ? 'Bravo ! ' : 'Nice! '}
                        <span style={{ color: activePlayer?.color }}>{activePlayer?.name}</span>{' '}
                        {lang === 'fr' ? 'place la carte...' : 'is placing the card...'}
                      </>
                    )}
                  </h2>
                  <p className="stage-sub">
                    {state.config.gameMode === 'traditional'
                      ? state.bonusAwardedThisTurn
                        ? t.classicBonusEarned
                        : t.classicPlaceSub
                      : `${resolvedOutcome.message ? `★ ${resolvedOutcome.message} ` : ''}${t.andiaPlaceSub}`}
                  </p>
                </>
              )}

              {state.phase === PHASES.STEAL_WINDOW && (
                <>
                  <h2 className="stage-headline stage-headline-ochre">
                    <Zap size={24} style={{ verticalAlign: 'middle' }} />{' '}
                    {state.stealReason === 'TRADITIONAL_CHALLENGE'
                      ? t.challengeWindowTitle
                      : t.stealWindowTitle}
                  </h2>
                  <p className="stage-sub">
                    {state.stealReason === 'TRADITIONAL_CHALLENGE'
                      ? t.challengeWindowSub(activePlayer?.name || '')
                      : state.stealReason === 'ORDER_WRONG'
                        ? t.orderWrongSub
                        : t.songWrongSub}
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
                  <h2 className="stage-headline stage-headline-ochre">
                    {t.buzzedInTitle(stealerPlayer?.name || '')}
                  </h2>
                  <p className="stage-sub">
                    {t.buzzedInSub(judgePlayer?.name || '')}
                  </p>
                </>
              )}

              {state.phase === PHASES.STEAL_PLACING && (
                <>
                  <h2 className="stage-headline stage-headline-ochre">
                    {t.stealerPlacingTitle(stealerPlayer?.name || '')}
                  </h2>
                  <p className="stage-sub">{t.stealerPlacingSub}</p>
                </>
              )}

              {state.phase === PHASES.REVEAL && state.currentCard && (
                <>
                  <h2 className="stage-headline">{resolvedOutcome.message || t.trackRevealed}</h2>
                  <p className="stage-sub">{resolvedOutcome.detail}</p>
                  <div className="reveal-card">
                    <div className="reveal-year">{state.currentCard.year}</div>
                    <div>
                      <div className="reveal-title">{state.currentCard.title}</div>
                      <div className="reveal-meta">
                        {state.currentCard.artist} • {t.genres[state.currentCard.genre] || state.currentCard.genre}
                      </div>
                    </div>
                  </div>
                </>
              )}

              {state.phase === PHASES.GAME_OVER && (
                <>
                  <h2 className="stage-headline stage-headline-ochre">
                    <Trophy size={26} style={{ verticalAlign: 'middle' }} />{' '}
                    {t.playerWins(winnerPlayer?.name || '')}
                  </h2>
                  <p className="stage-sub">{t.gameOverSub(state.config.cardsToWin)}</p>
                  {state.currentCard && (
                    <div className="reveal-card">
                      <div className="reveal-year">{state.currentCard.year}</div>
                      <div>
                        <div className="reveal-title">{state.currentCard.title}</div>
                        <div className="reveal-meta">{state.currentCard.artist}</div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>

            {/* Right Controls: Clean Play Button, Skip on Load Error, OR Next Turn */}
            <div className="audio-controls">
              {state.phase === PHASES.REVEAL ? (
                <button
                  className="btn btn-primary btn-lg"
                  onClick={() => handleGameAction(null, 'NEXT_TURN', {}, true)}
                >
                  {t.nextTurnBtn} <ArrowRight size={18} />
                </button>
              ) : state.phase === PHASES.GAME_OVER ? (
                <button className="btn btn-gold btn-lg" onClick={handleStartGame}>
                  {t.playAgainBtn}
                </button>
              ) : state.phase === PHASES.LOADING_SONG && audioErrorText ? (
                <button
                  className="btn btn-gold btn-lg"
                  onClick={() => handleGameAction(null, 'SKIP_SONG', {}, true)}
                >
                  <SkipForward size={18} /> {t.skipSongRedraw}
                </button>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: '0.45rem' }}>
                    <button
                      className="btn btn-primary btn-lg"
                      disabled={state.audioState.loading || state.phase === PHASES.LOADING_SONG}
                      onClick={togglePlay}
                    >
                      {state.audioState.isPlaying ? <Pause size={20} /> : <Play size={20} />}
                      {state.audioState.isPlaying ? t.pauseBtn : t.playBtn}
                    </button>
                    <button
                      className="btn"
                      disabled={state.audioState.loading || state.phase === PHASES.LOADING_SONG}
                      onClick={async () => {
                        try {
                          await audioRef.current?.replay();
                        } catch {
                          if (state.currentCard && audioRef.current) {
                            try {
                              await audioRef.current.loadTrack(state.currentCard);
                              await audioRef.current.play();
                            } catch {}
                          }
                        }
                      }}
                      title={t.replayTitle}
                    >
                      <RotateCcw size={17} />
                    </button>
                    {state.config.audioSource === 'spotify' && (
                      <button
                        className="btn"
                        disabled={!state.audioState.isPlaying}
                        onClick={() => audioRef.current?.skipForward(30000).catch(() => {})}
                        title={t.skipAheadTitle}
                      >
                        <FastForward size={17} /> +30s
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

          {/* All Players' Chronological Timelines: Active/Stealer prominent on top, others compact 2-col grid below */}
          <div className="timelines-list">
            {featuredPlayers.map((p) => renderTimelineRow(p, false))}
            {otherPlayers.length > 0 && (
              <div className={`timelines-others-grid ${otherPlayers.length === 1 ? 'single-other' : ''}`}>
                {otherPlayers.map((p) => renderTimelineRow(p, true))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
