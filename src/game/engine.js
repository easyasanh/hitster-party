import { DECADES, GENRES, getFilteredDeck, recordPlayedSong } from '../data/songs.js';

export const PHASES = {
  LOBBY: 'LOBBY',
  LOADING_SONG: 'LOADING_SONG',
  LISTENING: 'LISTENING',
  PLACING: 'PLACING',
  STEAL_WINDOW: 'STEAL_WINDOW',
  STEAL_JUDGING: 'STEAL_JUDGING',
  STEAL_PLACING: 'STEAL_PLACING',
  REVEAL: 'REVEAL',
  GAME_OVER: 'GAME_OVER',
};

export const AVATAR_COLORS = [
  '#ff4d7d',
  '#ffb800',
  '#00d4aa',
  '#3b82f6',
  '#a855f7',
  '#f97316',
  '#ec4899',
  '#22c55e',
];

export const DEFAULT_CONFIG = {
  gameMode: 'custom', // 'custom' | 'traditional'
  audioSource: 'itunes', // 'itunes' | 'spotify'
  startingCards: 1,
  cardsToWin: 10,
  startingTokens: 2,
  maxTokens: 5,
  stealSeconds: 10,
  decades: [...DECADES],
  genres: [...GENRES],
  themePack: 'all',
  sfxEnabled: true,
};

export function createInitialGameState(roomCode) {
  return {
    roomCode,
    phase: PHASES.LOBBY,
    config: { ...DEFAULT_CONFIG },
    players: [], // { id, name, color, tokens, timeline: [card], connected }
    deck: [],
    usedSongIds: [],
    round: 0,
    loadNonce: 0,
    activePlayerIndex: 0,
    judgeIndex: 0,
    currentCard: null, // NEVER sent to non-judge clients until REVEAL/GAME_OVER
    previewSlot: null, // live slot index while active/stealer is picking
    activeLockedSlot: null, // Traditional mode: active player's locked-in slot before challenge/reveal
    bonusAwardedThisTurn: false, // Traditional mode: prevents double-tapping bonus token
    stealReason: null, // 'SONG_WRONG' | 'ORDER_WRONG' | 'TRADITIONAL_CHALLENGE'
    stealerId: null,
    stealEndsAt: null,
    lastOutcome: null, // { type, message, detail, winnerName, earnedToken, cardPlacedBy }
    winnerId: null,
    audioState: {
      isPlaying: false,
      ended: false,
      progress: 0,
      loading: false,
      error: null,
    },
  };
}

export function getActivePlayer(state) {
  return state.players[state.activePlayerIndex] || null;
}

export function getJudgePlayer(state) {
  if (state.players.length < 2) return null;
  return state.players[state.judgeIndex] || null;
}

export function getStealerPlayer(state) {
  if (!state.stealerId) return null;
  return state.players.find((p) => p.id === state.stealerId) || null;
}

export function isValidPlacement(timeline, slotIndex, year) {
  if (slotIndex < 0 || slotIndex > timeline.length) return false;
  const leftYear = slotIndex > 0 ? timeline[slotIndex - 1].year : -Infinity;
  const rightYear = slotIndex < timeline.length ? timeline[slotIndex].year : Infinity;
  // Same-year ties are allowed on either side
  return leftYear <= year && year <= rightYear;
}

export function insertCardIntoTimeline(timeline, card, slotIndex) {
  const next = [...timeline];
  next.splice(slotIndex, 0, card);
  // Keep strictly sorted in case of any tie
  return next.sort((a, b) => a.year - b.year);
}

export function canAnyoneSteal(state) {
  if (state.players.length < 3) return false;
  const active = getActivePlayer(state);
  const judge = getJudgePlayer(state);
  return state.players.some(
    (p) => p.id !== active?.id && p.id !== judge?.id && p.tokens >= 1
  );
}

export function drawNextCard(state) {
  let deck = [...state.deck];
  let usedSongIds = [...state.usedSongIds];

  if (deck.length === 0) {
    // First try unused songs in this game, respecting persistent cooldown order
    let fresh = getFilteredDeck(state.config.decades, state.config.genres, usedSongIds, state.config.themePack);
    if (fresh.length === 0) {
      // Every song in the filter has been played this game: reset game used list,
      // but STILL order by persistent cooldown (oldest-played first) so recent songs don't repeat!
      usedSongIds = [];
      fresh = getFilteredDeck(state.config.decades, state.config.genres, [], state.config.themePack);
    }
    deck = fresh;
  }

  const card = deck.shift();
  if (card) {
    usedSongIds.push(card.id);
    recordPlayedSong(card.id);
  }
  return { card, deck, usedSongIds };
}

export function startNewGame(state) {
  const deck = getFilteredDeck(state.config.decades, state.config.genres, [], state.config.themePack);
  const usedSongIds = [];

  const players = state.players.map((p) => {
    const timeline = [];
    for (let i = 0; i < state.config.startingCards; i++) {
      if (deck.length > 0) {
        const card = deck.shift();
        usedSongIds.push(card.id);
        recordPlayedSong(card.id);
        timeline.push(card);
      }
    }
    timeline.sort((a, b) => a.year - b.year);
    return {
      ...p,
      tokens: state.config.startingTokens,
      timeline,
    };
  });

  const activePlayerIndex = 0;
  const judgeIndex = players.length > 1 ? players.length - 1 : 0;

  return {
    ...state,
    phase: PHASES.LOADING_SONG,
    players,
    deck,
    usedSongIds,
    round: 1,
    loadNonce: (state.loadNonce || 0) + 1,
    activePlayerIndex,
    judgeIndex,
    currentCard: null,
    previewSlot: null,
    activeLockedSlot: null,
    bonusAwardedThisTurn: false,
    stealReason: null,
    stealerId: null,
    stealEndsAt: null,
    lastOutcome: null,
    winnerId: null,
  };
}

export function advanceToNextTurn(state) {
  // Check win condition first
  const winner = state.players.find((p) => p.timeline.length >= state.config.cardsToWin);
  if (winner) {
    return {
      ...state,
      phase: PHASES.GAME_OVER,
      winnerId: winner.id,
      previewSlot: null,
      stealerId: null,
      stealEndsAt: null,
    };
  }

  const n = state.players.length;
  const nextActive = (state.activePlayerIndex + 1) % n;
  const nextJudge = (nextActive - 1 + n) % n;

  return {
    ...state,
    phase: PHASES.LOADING_SONG,
    round: state.round + 1,
    loadNonce: (state.loadNonce || 0) + 1,
    activePlayerIndex: nextActive,
    judgeIndex: nextJudge,
    currentCard: null,
    previewSlot: null,
    activeLockedSlot: null,
    bonusAwardedThisTurn: false,
    stealReason: null,
    stealerId: null,
    stealEndsAt: null,
    lastOutcome: null,
  };
}

/**
 * Produces a spoiler-free state snapshot tailored to a specific player's phone.
 * Only the Judge receives `secretCard` before REVEAL / GAME_OVER.
 */
export function buildClientView(state, playerId) {
  const active = getActivePlayer(state);
  const judge = getJudgePlayer(state);
  const stealer = getStealerPlayer(state);
  const me = state.players.find((p) => p.id === playerId) || null;

  const isJudge = Boolean(judge && judge.id === playerId);
  const isActive = Boolean(active && active.id === playerId);
  const isStealer = Boolean(stealer && stealer.id === playerId);

  const isRevealed =
    state.phase === PHASES.REVEAL || state.phase === PHASES.GAME_OVER;

  return {
    roomCode: state.roomCode,
    phase: state.phase,
    round: state.round,
    config: {
      cardsToWin: state.config.cardsToWin,
      maxTokens: state.config.maxTokens,
      stealSeconds: state.config.stealSeconds,
      gameMode: state.config.gameMode,
    },
    me,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      tokens: p.tokens,
      cardCount: p.timeline.length,
      connected: p.connected,
    })),
    activePlayerId: active?.id || null,
    activePlayerName: active?.name || '',
    judgePlayerId: judge?.id || null,
    judgePlayerName: judge?.name || '',
    stealerId: stealer?.id || null,
    stealerName: stealer?.name || '',
    stealReason: state.stealReason,
    stealEndsAt: state.stealEndsAt,
    activeLockedSlot: state.activeLockedSlot,
    bonusAwardedThisTurn: state.bonusAwardedThisTurn,
    isJudge,
    isActive,
    isStealer,
    // Anti-spoiler: only Judge sees the card while active; everyone sees it on REVEAL
    secretCard: isJudge && !isRevealed ? state.currentCard : null,
    revealedCard: isRevealed ? state.currentCard : null,
    lastOutcome: state.lastOutcome,
    winnerId: state.winnerId,
    audioPlaying: state.audioState?.isPlaying || false,
  };
}
