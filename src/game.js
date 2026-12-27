'use strict';
// 一局游戏的全部权威状态：房间 = 牌局，纯内存，无任何持久化。
// 状态机：WAITING → DEALING → BIDDING → DISCARDING_BOTTOM → CALLING_PARTNER
//         → PLAYING ⇄ ROUND_END → GAME_OVER
const C = require('./cards');
const J = require('./judge');
const SB = require('./scoreboard');

const MAX_PLAYERS = 5;
const HAND_SIZE = 20;
const BOTTOM_SIZE = 8;
const DEAL_INTERVAL_MS = 60;
const DECLARE_GRACE_MS = 15000;
const TURN_TIMEOUT_MS = 30000;
const IDLE_TIMEOUT_MS = 30000;
const BOT_NAMES = ['机器人甲', '机器人乙', '机器人丙', '机器人丁'];

function now() { return Date.now(); }

function makePlayer(id, name, bot) {
  return {
    id: id, name: name, bot: !!bot, ready: !!bot, hand: [],
    isDealer: false, isPartner: false, partnerRevealed: false,
    offline: false, hostedByAI: false,
    joinSeq: 0, disconnectedAt: 0, nextActionTime: 0
  };
}

class Game {
  constructor(code) {
    this.code = code;
    this.players = new Array(MAX_PLAYERS).fill(null);   // 下标 === 座位号，null = 空座
    this.hostId = null;
    this.nextJoinSeq = 0;
    this.createdAt = now();
    this.lastPlayerSeenTime = now();
    this.resetState();
  }

  resetState() {
    this.status = 'WAITING';
    this.bottomCards = [];
    this.trumpSuit = null;
    this.currentRound = 1;
    this.currentPlayerIndex = 0;
    this.scoreBoard = SB.create();
    this.roundCards = [];
    this.currentTrick = [];
    this.lastTrick = [];
    this.previousTrick = [];
    this.lastTrickWinner = -1;
    this.lastTrickScore = 0;
    this.lastPlayedCards = [];
    this.lastPlayedBy = -1;
    this.turnDeadline = 0;
    this.partnerSuit = null;
    this.partnerRank = null;
    this.partnerPlayerIndex = -1;
    this.partnerCardId = -1;
    this.partnerOutsideCount = 0;
    this.soloPlay = false;
    this.declareSeat = -1;
    this.trumpQueryIndex = -1;
    this.trumpTurnAnchor = -1;
    this.usedBidKeys = [];
    this.dealStack = [];
    this.dealtCardCount = 0;
    this.nextDealTime = 0;
    this.dealCompleteTime = 0;
    this.lastActionTime = now();
    this.result = null;
  }

  // ---------------- 座位 / 房间 ----------------
  isFull() { return this.players.every(function (p) { return !!p; }); }
  lowestEmptySeat() { return this.players.indexOf(null); }
  indexOf(userId) {
    for (let i = 0; i < this.players.length; i++) if (this.players[i] && this.players[i].id === userId) return i;
    return -1;
  }
  playerById(userId) { const i = this.indexOf(userId); return i < 0 ? null : this.players[i]; }
  dealerSeat() {
    for (let i = 0; i < this.players.length; i++) if (this.players[i] && this.players[i].isDealer) return i;
    return -1;
  }
  getDealer() { const i = this.dealerSeat(); return i < 0 ? null : this.players[i]; }
  setDealer(userId) {
    this.players.forEach(function (p) { if (p) p.isDealer = p.id === userId; });
  }
  isDealerSideInSecret(i) {
    return i >= 0 && i < MAX_PLAYERS && !!this.players[i]
      && (this.players[i].isDealer || i === this.partnerPlayerIndex);
  }
  campsRevealed() {
    if (this.status === 'GAME_OVER' || this.soloPlay) return true;
    return this.partnerPlayerIndex >= 0 && !!this.players[this.partnerPlayerIndex]
      && this.players[this.partnerPlayerIndex].partnerRevealed;
  }
  campOf(i) {
    if (i < 0 || i >= MAX_PLAYERS || !this.players[i]) return null;
    if (this.players[i].isDealer) return 'DEALER';
    if (!this.campsRevealed()) return null;
    return i === this.partnerPlayerIndex ? 'PARTNER' : 'DEFENDER';
  }
  addHuman(id, name) {
    if (this.isFull()) return null;
    const seat = this.lowestEmptySeat();
    const p = makePlayer(id, name, false);
    p.joinSeq = this.nextJoinSeq++;
    this.players[seat] = p;
    if (!this.hostId) this.hostId = id;
    return p;
  }
  addBot(seat) {
    if (this.status !== 'WAITING' || this.isFull() || seat < 0 || seat >= MAX_PLAYERS || this.players[seat]) return false;
    let n = 0;
    this.players.forEach(function (p) { if (p && p.bot) n++; });
    const p = makePlayer('BOT-' + (++Game.botSeq), n < BOT_NAMES.length ? BOT_NAMES[n] : '机器人' + (n + 1), true);
    p.joinSeq = this.nextJoinSeq++;
    this.players[seat] = p;
    if (!this.hostId) this.hostId = p.id;   // 正常不会发生（建房者必先入座）
    return true;
  }
  removeBot(seat) {
    if (this.status !== 'WAITING' || seat < 0 || seat >= MAX_PLAYERS) return false;
    const p = this.players[seat];
    if (!p || !p.bot) return false;
    this.players[seat] = null;
    this.refreshHost();
    return true;
  }
  removePlayer(userId) {
    const i = this.indexOf(userId);
    if (i < 0) return false;
    this.players[i] = null;
    this.refreshHost();
    return true;
  }
  refreshHost() {
    let best = null;
    for (let i = 0; i < this.players.length; i++) {
      const p = this.players[i];
      if (p && !p.bot && (!best || p.joinSeq < best.joinSeq)) best = p;
    }
    this.hostId = best ? best.id : null;
  }
  chooseSeat(userId, seat) {
    if (this.status !== 'WAITING' || seat < 0 || seat >= MAX_PLAYERS || this.players[seat]) return false;
    const from = this.indexOf(userId);
    if (from < 0) return false;
    const p = this.players[from];
    this.players[from] = null;
    p.ready = false;
    this.players[seat] = p;
    return true;
  }
  toggleReady(userId) {
    if (this.status !== 'WAITING') return false;
    const p = this.playerById(userId);
    if (!p) return false;
    p.ready = !p.ready;
    return true;
  }
  allReady() {
    let any = false;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (!this.players[i]) continue;
      any = true;
      if (!this.players[i].ready) return false;
    }
    return any;
  }
  restart() {
    if (this.status !== 'GAME_OVER') return false;
    this.resetState();
    this.players.forEach(function (p) {
      if (!p) return;
      p.hand = []; p.isDealer = false; p.isPartner = false; p.partnerRevealed = false;
      p.offline = false; p.hostedByAI = false; p.disconnectedAt = 0; p.nextActionTime = 0;
      p.ready = p.bot;   // 机器人保持 ready
    });
    return true;
  }

  // ---------------- 发牌 / 亮主 ----------------
  startDealing() {
    if (!this.isFull() || this.status !== 'WAITING') return false;
    this.resetState();
    this.dealStack = C.shuffle(C.newDeck());
    this.nextDealTime = now();
    this.status = 'DEALING';
    return true;
  }

  /** 节奏驱动：到点发一张，返回 {seat, card, count} 或 null。 */
  dealNextCard() {
    if (this.status !== 'DEALING' || this.nextDealTime > now() || !this.dealStack.length) return null;
    const card = this.dealStack.shift();
    const seat = this.dealtCardCount % MAX_PLAYERS;
    this.players[seat].hand.push(card);
    this.dealtCardCount++;
    this.nextDealTime = Math.max(now(), this.nextDealTime) + DEAL_INTERVAL_MS;
    this.lastActionTime = now();
    if (this.dealtCardCount >= MAX_PLAYERS * HAND_SIZE) {
      this.bottomCards = this.dealStack.slice();
      this.dealStack = [];
      this.finalizeDealing();
    }
    return { seat: seat, card: card, count: this.players[seat].hand.length };
  }

  isDealingComplete() { return this.dealtCardCount >= MAX_PLAYERS * HAND_SIZE; }

  finalizeDealing() {
    if (this.declareSeat < 0) {
      this.dealCompleteTime = now();
      this.lastActionTime = now();
      return;
    }
    this.enterBidding((this.declareSeat + 1) % MAX_PLAYERS);
  }

  determineTrumpSuit() {
    for (let i = 0; i < this.bottomCards.length; i++) {
      if (this.bottomCards[i].suit !== C.JOKER) return this.bottomCards[i].suit;
    }
    return 'S';
  }

  resolveDeclareTimeout() {
    if (this.status !== 'DEALING' || this.declareSeat >= 0 || this.dealCompleteTime <= 0) return false;
    if (now() - this.dealCompleteTime < DECLARE_GRACE_MS) return false;
    this.trumpSuit = this.determineTrumpSuit();
    this.setDealer(this.players[0].id);
    this.dealCompleteTime = 0;
    this.enterBidding(0);
    return true;
  }

  /** 抢亮主：用一张已到手的 2（非王）锁定主花色并成为庄家。 */
  declareTrump(userId, card) {
    if (this.status !== 'DEALING' || this.declareSeat >= 0) return false;
    if (!card || card.rank !== C.TWO || card.suit === C.JOKER) return false;
    const seat = this.indexOf(userId);
    if (seat < 0 || !C.holdsAll(this.players[seat].hand, [card])) return false;
    this.trumpSuit = card.suit;
    this.setDealer(userId);
    this.declareSeat = seat;
    this.lastActionTime = now();
    if (this.isDealingComplete()) {
      this.dealCompleteTime = 0;
      this.enterBidding((seat + 1) % MAX_PLAYERS);
    }
    return true;
  }

  // ---------------- 反主 ----------------
  enterBidding(startSeat) {
    this.status = 'BIDDING';
    this.trumpQueryIndex = startSeat;
    this.trumpTurnAnchor = startSeat;
    this.lastActionTime = now();
  }
  bidKeyOf(proofCards, suit) {
    if (!proofCards || proofCards.length !== 2) return null;
    const a = proofCards[0], b = proofCards[1];
    if (!a || !b || a.id === b.id) return null;
    if (a.suit === C.JOKER || b.suit === C.JOKER) {
      if (a.suit !== C.JOKER || b.suit !== C.JOKER) return null;
      if (a.rank !== b.rank) return null;
      if (a.rank !== C.BIG_JOKER && a.rank !== C.SMALL_JOKER) return null;
      return a.rank === C.BIG_JOKER ? 'BIG_JOKER' : 'SMALL_JOKER';
    }
    if (a.rank !== C.TWO || b.rank !== C.TWO) return null;
    if (a.suit !== suit || b.suit !== suit) return null;
    return suit;
  }
  bidTrump(userId, suit, proofCards) {
    if (this.status !== 'BIDDING') return null;
    const idx = this.indexOf(userId);
    if (idx < 0) return null;
    if (this.trumpQueryIndex >= 0 && this.trumpQueryIndex !== idx) return null;
    if (!suit || suit === C.JOKER || C.SUITS.indexOf(suit) < 0) return null;
    if (!C.holdsAll(this.players[idx].hand, proofCards)) return null;
    const key = this.bidKeyOf(proofCards, suit);
    if (!key || this.usedBidKeys.indexOf(key) >= 0) return null;
    this.usedBidKeys.push(key);
    this.trumpSuit = suit;
    this.setDealer(userId);
    this.trumpQueryIndex = (idx + 1) % MAX_PLAYERS;
    this.trumpTurnAnchor = this.trumpQueryIndex;
    this.lastActionTime = now();
    return { key: key, suit: suit, seat: idx, cards: proofCards.slice() };
  }
  passBid(userId) {
    if (this.status !== 'BIDDING') return false;
    const idx = this.indexOf(userId);
    if (idx < 0 || (this.trumpQueryIndex >= 0 && this.trumpQueryIndex !== idx)) return false;
    this.advanceTrumpQuery();
    return true;
  }
  advanceTrumpQuery() {
    const next = (this.trumpQueryIndex + 1) % MAX_PLAYERS;
    this.trumpQueryIndex = next;
    this.lastActionTime = now();
    if (next === this.trumpTurnAnchor) this.startDiscardingBottom();
  }
  forceEndBidding() {
    if (this.status === 'BIDDING') this.startDiscardingBottom();
  }

  // ---------------- 扣底 ----------------
  startDiscardingBottom() {
    if (this.status !== 'BIDDING') return;
    const dealer = this.getDealer();
    if (!dealer) return;
    dealer.hand.push.apply(dealer.hand, this.bottomCards);   // 20 + 8 = 28
    this.status = 'DISCARDING_BOTTOM';
    this.lastActionTime = now();
  }
  discardBottom(userId, cards) {
    if (this.status !== 'DISCARDING_BOTTOM') return false;
    const dealer = this.getDealer();
    if (!dealer || dealer.id !== userId) return false;
    if (!cards || cards.length !== BOTTOM_SIZE || !C.holdsAll(dealer.hand, cards)) return false;
    C.removeCards(dealer.hand, cards);
    this.bottomCards = cards.slice();
    this.status = 'CALLING_PARTNER';
    this.currentPlayerIndex = this.dealerSeat();
    this.lastActionTime = now();
    return true;
  }

  // ---------------- 叫朋友 ----------------
  callableRanks(suit) {
    const out = [];
    if (!suit || suit === C.JOKER || suit === this.trumpSuit) return out;
    const dealerIndex = this.dealerSeat();
    const outside = {};
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (i === dealerIndex || !this.players[i]) continue;
      this.players[i].hand.forEach(function (c) {
        if (c.suit === suit && c.rank !== C.SMALL_JOKER && c.rank !== C.BIG_JOKER) outside[c.rank] = true;
      });
    }
    const keys = Object.keys(outside).map(Number);
    if (!keys.length) return out;
    const onlyTwosLeft = keys.length === 1 && keys[0] === C.TWO;
    keys.forEach(function (r) { if (r === C.TWO && !onlyTwosLeft) return; out.push(r); });
    out.sort(function (a, b) { return b - a; });
    return out;
  }
  outsideCount(suit, rank) {
    const dealerIndex = this.dealerSeat();
    let count = 0;
    for (let i = 0; i < MAX_PLAYERS; i++) {
      if (i === dealerIndex || !this.players[i]) continue;
      this.players[i].hand.forEach(function (c) { if (c.suit === suit && c.rank === rank) count++; });
    }
    return count;
  }
  callableRanksView() {
    const view = {};
    const self = this;
    C.SUITS.forEach(function (s) {
      const ranks = self.callableRanks(s);
      if (!ranks.length) return;
      const counts = {};
      ranks.forEach(function (r) { counts[C.rankText(r)] = self.outsideCount(s, r); });
      view[s] = counts;
    });
    return view;
  }
  callPartner(userId, suit, rank) {
    if (this.status !== 'CALLING_PARTNER') return false;
    const dealer = this.getDealer();
    if (!dealer || dealer.id !== userId) return false;
    if (!suit || suit === C.JOKER || suit === this.trumpSuit) return false;
    const ranks = this.callableRanks(suit);
    const target = rank != null ? rank : (ranks.length ? ranks[0] : null);
    if (target == null || ranks.indexOf(target) < 0) return false;

    const dealerIndex = this.indexOf(userId);
    let partnerIndex = -1, partnerCardId = -1;
    for (let i = 0; i < MAX_PLAYERS && partnerIndex < 0; i++) {
      if (i === dealerIndex || !this.players[i]) continue;
      const hand = this.players[i].hand;
      for (let j = 0; j < hand.length; j++) {
        if (hand[j].suit === suit && hand[j].rank === target) {
          partnerIndex = i; partnerCardId = hand[j].id; break;
        }
      }
    }
    this.players.forEach(function (p) { if (p) { p.isPartner = false; p.partnerRevealed = false; } });
    this.soloPlay = false;
    this.partnerSuit = suit;
    this.partnerRank = target;
    this.partnerPlayerIndex = partnerIndex;
    this.partnerCardId = partnerCardId;
    this.partnerOutsideCount = this.outsideCount(suit, target);
    if (partnerIndex >= 0) this.players[partnerIndex].isPartner = true;
    SB.setSides(this.scoreBoard, dealerIndex, partnerIndex);
    this.beginPlayingWithDealerLead(dealerIndex);
    return true;
  }
  callNoPartner(userId) {
    if (this.status !== 'CALLING_PARTNER') return false;
    const dealer = this.getDealer();
    if (!dealer || dealer.id !== userId) return false;
    this.players.forEach(function (p) { if (p) { p.isPartner = false; p.partnerRevealed = false; } });
    this.soloPlay = true;
    this.partnerSuit = null;
    this.partnerRank = null;
    this.partnerPlayerIndex = -1;
    this.partnerCardId = -1;
    this.partnerOutsideCount = 0;
    const dealerIndex = this.indexOf(userId);
    SB.setSides(this.scoreBoard, dealerIndex, -1);
    this.beginPlayingWithDealerLead(dealerIndex);
    return true;
  }
  beginPlayingWithDealerLead(dealerIndex) {
    this.status = 'PLAYING';
    this.currentPlayerIndex = dealerIndex;
    this.beginTrick();
    this.armTurnTimer();
  }
  armTurnTimer() {
    const t = now();
    this.turnDeadline = t + TURN_TIMEOUT_MS;
    this.lastActionTime = t;
  }
  beginTrick() { this.currentTrick = []; this.lastPlayedCards = []; this.lastPlayedBy = -1; }
  clearLastTrick() { this.lastTrick = []; }
  displayTrick() { return this.currentTrick.length ? this.currentTrick : this.lastTrick; }
  cardsPlayedInTrick() {
    const out = [];
    this.currentTrick.forEach(function (p) { out.push.apply(out, p.cards); });
    return out;
  }
  opponentHands(selfIndex) {
    const out = [];
    for (let i = 0; i < MAX_PLAYERS; i++) if (i !== selfIndex && this.players[i] && this.players[i].hand.length) out.push(this.players[i].hand.slice());
    return out;
  }
  allHandsEmpty() {
    return this.players.every(function (p) { return !p || !p.hand.length; });
  }

  // ---------------- 出牌 ----------------
  /** @return {cards, throwFailed, partnerRevealed, trickEnded, gameOver} 或 null（非法） */
  playCards(userId, cards, auto) {
    if (this.status === 'ROUND_END' && !this.currentTrick.length) {
      this.status = 'PLAYING';
      this.clearLastTrick();
    }
    if (this.status !== 'PLAYING') return null;
    const idx = this.indexOf(userId);
    if (idx < 0 || idx !== this.currentPlayerIndex) return null;
    if (!cards || !cards.length) return null;
    const player = this.players[idx];
    if (!C.holdsAll(player.hand, cards)) return null;

    let actual = cards;
    let throwFailed = null;
    if (!this.currentTrick.length) {
      if (!J.isLegalLead(cards, this.trumpSuit)) return null;
      const tr = J.evaluateThrow(cards, this.trumpSuit, this.opponentHands(idx));
      if (tr) {
        actual = tr.played;
        SB.addThrowPenalty(this.scoreBoard, idx, tr.penalty);
        throwFailed = { played: tr.played.slice(), penalty: tr.penalty, original: cards.length };
      }
    } else {
      const lead = this.currentTrick[0].cards;
      if (cards.length !== lead.length) return null;
      if (!J.isLegalFollow(lead, cards, player.hand, this.trumpSuit)) return null;
    }

    C.removeCards(player.hand, actual);
    this.currentTrick.push({ seat: idx, cards: actual.slice(), auto: !!auto });
    this.roundCards.push.apply(this.roundCards, actual);
    this.lastPlayedCards = actual.slice();
    this.lastPlayedBy = idx;
    const partnerRevealed = this.revealPartnerIfNeeded(idx, actual);

    let trickEnded = false, gameOver = false;
    if (this.currentTrick.length >= MAX_PLAYERS) {
      this.endTrick();
      trickEnded = true;
      gameOver = this.status === 'GAME_OVER';
    } else {
      this.currentPlayerIndex = (this.currentPlayerIndex + 1) % MAX_PLAYERS;
      this.armTurnTimer();
    }
    return {
      seat: idx, cards: actual.slice(), throwFailed: throwFailed, partnerRevealed: partnerRevealed,
      trickEnded: trickEnded, gameOver: gameOver, auto: !!auto
    };
  }

  reassignPartner(newIndex, cardId) {
    this.players.forEach(function (p) { if (p) { p.isPartner = false; p.partnerRevealed = false; } });
    this.partnerPlayerIndex = newIndex;
    this.partnerCardId = cardId;
    if (newIndex >= 0 && this.players[newIndex]) this.players[newIndex].isPartner = true;
  }

  revealPartnerIfNeeded(playerIndex, cards) {
    const pi = this.partnerPlayerIndex;
    if (pi < 0 || this.partnerRank == null) return null;
    if (!this.players[pi] || this.players[pi].partnerRevealed) return null;
    if (playerIndex < 0 || this.players[playerIndex].isDealer) return null;
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i];
      if (card.suit !== this.partnerSuit || card.rank !== this.partnerRank) continue;
      if (playerIndex !== pi) {
        this.reassignPartner(playerIndex, card.id);
        SB.setSides(this.scoreBoard, this.dealerSeat(), playerIndex);
      }
      this.players[playerIndex].partnerRevealed = true;
      return { seat: playerIndex, reassigned: playerIndex !== pi };
    }
    return null;
  }

  decideTrickWinner(trick) {
    const lead = trick[0];
    const leadIsMain = C.isMain(lead.cards[0], this.trumpSuit);
    let winner = -1, winnerCards = null;
    for (let i = 0; i < trick.length; i++) {
      const play = trick[i];
      const isMain = C.isMain(play.cards[0], this.trumpSuit);
      const follows = play.cards[0].suit === lead.cards[0].suit;
      if (!isMain && (leadIsMain || !follows)) continue;
      if (winnerCards === null) { winner = play.seat; winnerCards = play.cards; continue; }
      if (J.compareCards(play.cards, winnerCards, this.trumpSuit) > 0) {
        winner = play.seat; winnerCards = play.cards;
      }
    }
    return winner;
  }

  endTrick() {
    const trick = this.currentTrick.slice();
    const winner = this.decideTrickWinner(trick);
    const points = SB.roundScore(this.cardsPlayedInTrick());
    SB.addScore(this.scoreBoard, winner, points);
    this.lastTrick = trick.slice();
    this.lastTrickWinner = winner;
    this.lastPlayedBy = winner;
    this.lastTrickScore = points;
    this.previousTrick = trick.slice();
    this.currentRound++;
    if (this.allHandsEmpty()) this.endGame(winner);
    else {
      this.beginTrick();
      this.currentPlayerIndex = winner;
      this.status = 'ROUND_END';
      this.armTurnTimer();
    }
  }

  endGame(lastWinner) {
    const defenderWonLastTrick = !this.isDealerSideInSecret(lastWinner);
    SB.settleBottom(this.scoreBoard, this.bottomCards, defenderWonLastTrick);
    this.status = 'GAME_OVER';
    this.result = SB.result(this.scoreBoard);
  }

  // ---------------- AI ----------------
  aiPlay() {
    if (this.status !== 'PLAYING' && this.status !== 'ROUND_END') return null;
    const idx = this.currentPlayerIndex;
    const player = this.players[idx];
    if (!player) return null;
    const lead = this.currentTrick.length ? this.currentTrick[0].cards : null;
    const move = J.minimalMove(player.hand, lead, this.trumpSuit, this.opponentHands(idx));
    if (!move.length) return null;
    return this.playCards(player.id, move, !player.bot);
  }
  aiDiscardBottom() {
    if (this.status !== 'DISCARDING_BOTTOM') return false;
    const dealer = this.getDealer();
    if (!dealer) return false;
    const trump = this.trumpSuit;
    const hand = dealer.hand.slice().sort(function (a, b) { return C.power(a, trump) - C.power(b, trump); });
    return this.discardBottom(dealer.id, hand.slice(0, Math.min(BOTTOM_SIZE, hand.length)));
  }
  aiCallPartner() {
    if (this.status !== 'CALLING_PARTNER') return false;
    const dealer = this.getDealer();
    if (!dealer) return false;
    for (let i = 0; i < C.SUITS.length; i++) {
      const s = C.SUITS[i];
      if (s === this.trumpSuit) continue;
      if (this.callableRanks(s).length) return this.callPartner(dealer.id, s, null);
    }
    return false;
  }

  // ---------------- 视图序列化（每玩家定向） ----------------
  stateFor(userId) {
    const g = this;
    const mySeat = this.indexOf(userId);
    const me = mySeat < 0 ? null : this.players[mySeat];
    const revealed = this.campsRevealed();
    const trickView = function (trick) {
      return (trick || []).map(function (p) {
        const player = g.players[p.seat];
        return { seat: p.seat, name: player ? player.name : '', cards: p.cards, auto: p.auto };
      });
    };
    const state = {
      code: this.code, status: this.status, mySeat: mySeat, myId: userId,
      isHost: this.hostId === userId, hostId: this.hostId,
      players: [], myCards: me ? me.hand : [],
      bottomCards: this.status === 'GAME_OVER' ? this.bottomCards : [],
      trumpSuit: this.trumpSuit, currentRound: this.currentRound,
      currentTurn: this.currentPlayerIndex,
      defenderScore: revealed ? SB.defenderScore(this.scoreBoard) : null,
      attackerScore: revealed ? SB.attackerScore(this.scoreBoard) : null,
      partnerSeat: revealed ? this.partnerPlayerIndex : -1,
      partnerRevealed: revealed, soloPlay: this.soloPlay,
      partnerSuit: this.partnerSuit,
      partnerRankText: this.partnerRank == null ? null : C.rankText(this.partnerRank),
      partnerOutside: this.partnerRank == null ? null : this.partnerOutsideCount,
      declareSeat: this.declareSeat,
      trumpQueryIndex: this.trumpQueryIndex,
      usedBidKeys: this.usedBidKeys.slice(),
      trick: trickView(this.displayTrick()),
      leadSeat: this.displayTrick().length ? this.displayTrick()[0].seat : -1,
      lastTrick: trickView(this.previousTrick),
      lastTrickWinner: this.lastTrickWinner,
      lastTrickScore: this.lastTrickScore,
      turnDeadline: this.turnDeadline, serverTime: now(),
      dealing: { dealt: this.dealtCardCount, total: MAX_PLAYERS * HAND_SIZE },
      result: this.result,
      scoreDetail: this.status === 'GAME_OVER' ? {
        defenderCaptured: SB.defenderCaptured(this.scoreBoard),
        bottomScore: this.scoreBoard.bottomScore,
        bottomMultiplier: this.scoreBoard.bottomMultiplier,
        bottomAwardedTo: this.scoreBoard.bottomAwardedTo,
        bottomAwarded: this.scoreBoard.bottomAwarded,
        defenderTotal: SB.defenderScore(this.scoreBoard),
        attackerTotal: SB.attackerScore(this.scoreBoard)
      } : null
    };
    for (let i = 0; i < MAX_PLAYERS; i++) {
      const p = this.players[i];
      if (!p) { state.players.push({ seat: i, empty: true }); continue; }
      state.players.push({
        seat: i, empty: false, name: p.name, cardCount: p.hand.length,
        score: SB.seatScore(this.scoreBoard, i), camp: this.campOf(i),
        isDealer: p.isDealer, isPartner: revealed && p.isPartner,
        offline: p.offline, hostedByAI: p.hostedByAI, ready: p.ready,
        bot: p.bot, isHost: this.hostId === p.id,
        isCurrentTurn: i === this.currentPlayerIndex
      });
    }
    if (me && me.isDealer && this.status === 'CALLING_PARTNER') state.callableRanks = this.callableRanksView();
    return state;
  }
}
Game.botSeq = 0;

module.exports = {
  Game: Game,
  MAX_PLAYERS: MAX_PLAYERS, HAND_SIZE: HAND_SIZE, BOTTOM_SIZE: BOTTOM_SIZE,
  DEAL_INTERVAL_MS: DEAL_INTERVAL_MS, DECLARE_GRACE_MS: DECLARE_GRACE_MS,
  TURN_TIMEOUT_MS: TURN_TIMEOUT_MS, IDLE_TIMEOUT_MS: IDLE_TIMEOUT_MS
};
