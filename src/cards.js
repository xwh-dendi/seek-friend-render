'use strict';
// 牌的静态规则：两副牌 108 张、主/级牌判定、牌力、连对阶梯。
// 主花色相关状态一律由 trump 参数即时推导（不写进牌对象），避免反主后标记失同步。

const SUITS = ['S', 'H', 'C', 'D'];       // ♠ ♥ ♣ ♦，权重依次 4,3,2,1
const JOKER = 'J';
const RANKS = [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const SMALL_JOKER = 16;
const BIG_JOKER = 17;
const TWO = 2;
const ACE = 14;

const SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦', J: '🃏' };
const SUIT_NAME = { S: '黑桃', H: '红心', C: '梅花', D: '方块', J: '王' };
const SUIT_WEIGHT = { S: 4, H: 3, C: 2, D: 1, J: 0 };
const RANK_DISPLAY = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王' };

const SIDE_STEPS = 12;   // 副牌环：A,3,4,…,K
const LEVEL_TWO = 12;
const MAIN_TWO = 13;
const LADDER_SMALL_JOKER = 14;
const LADDER_BIG_JOKER = 15;

let idSeq = 0;

function makeCard(suit, rank) {
  return { id: ++idSeq, suit: suit, rank: rank };
}

function newDeck() {
  const cards = [];
  for (let d = 0; d < 2; d++) {
    for (let s = 0; s < SUITS.length; s++) {
      for (let r = 0; r < RANKS.length; r++) {
        cards.push(makeCard(SUITS[s], RANKS[r]));
      }
    }
    cards.push(makeCard(JOKER, SMALL_JOKER));
    cards.push(makeCard(JOKER, BIG_JOKER));
  }
  return cards;
}

function shuffle(cards, rng) {
  const random = rng || Math.random;
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const tmp = cards[i]; cards[i] = cards[j]; cards[j] = tmp;
  }
  return cards;
}

function isJoker(c) { return c.suit === JOKER; }
// 「主花色 ∪ 大小王」，不含级牌
function isMainSuit(c, trump) { return !!trump && (c.suit === JOKER || c.suit === trump); }
// 三门非主花色的 2（级数恒为 2）
function isLevel(c, trump) { return !!trump && c.rank === TWO && c.suit !== JOKER && c.suit !== trump; }
// 主类 = 主花色 ∪ 王 ∪ 级牌
function isMain(c, trump) { return c.suit === JOKER || c.suit === trump || isLevel(c, trump); }
// 副牌（成环），任何 2 都是主类
function isSide(c, trump) { return c.rank !== TWO && !isMain(c, trump); }

function power(c, trump) {
  if (isJoker(c)) return 100 + c.rank;
  if (isMainSuit(c, trump) || isLevel(c, trump)) {
    if (c.rank === TWO) return isMainSuit(c, trump) ? 90 : 80;
    return 40 + c.rank;
  }
  return c.rank;
}

function mainLevel(c, trump) {
  if (c.rank === TWO) return isMainSuit(c, trump) ? 4 : 3;
  return 2;
}

// 与 Java Card.compareTo 等价的牌力比较
function compareCard(a, b, trump) {
  if (isJoker(a) && isJoker(b)) return a.rank - b.rank;
  if (isJoker(a)) return 1;
  if (isJoker(b)) return -1;
  const am = isMainSuit(a, trump) || isLevel(a, trump);
  const bm = isMainSuit(b, trump) || isLevel(b, trump);
  if (am !== bm) return am ? 1 : -1;
  if (am) {
    const la = mainLevel(a, trump), lb = mainLevel(b, trump);
    if (la !== lb) return la - lb;
    if (la === 2) return a.rank - b.rank;
    return 0;
  }
  if (a.suit !== b.suit) return SUIT_WEIGHT[a.suit] - SUIT_WEIGHT[b.suit];
  return a.rank - b.rank;
}

function scoreOf(c) {
  if (c.rank === 5) return 5;
  if (c.rank === 10 || c.rank === 13) return 10;
  return 0;
}

function rankText(rank) { return RANK_DISPLAY[rank] || String(rank); }
function suitText(suit) { return SUIT_SYMBOL[suit] || ''; }
function cardText(c) { return isJoker(c) ? rankText(c.rank) : suitText(c.suit) + rankText(c.rank); }

// 连对阶梯序号（越大越强）
function ladderIndexOf(c, trump) {
  if (isJoker(c)) return c.rank === BIG_JOKER ? LADDER_BIG_JOKER : LADDER_SMALL_JOKER;
  if (c.rank === TWO) return c.suit === trump ? MAIN_TWO : LEVEL_TWO;
  if (isMain(c, trump)) return c.rank - 3;              // 主3=0 … 主A=11
  if (c.rank === ACE) return 0;
  return c.rank - 2;                                     // 副牌 3→1 … K→11
}

// 连对大小：取较小那一端（副牌成环时取环上起点）
function ladderRankOf(levels, cyclic) {
  if (!levels.length) return -1;
  if (!cyclic) return Math.min.apply(null, levels);
  const present = {};
  levels.forEach(function (n) { present[n] = true; });
  for (let i = 0; i < levels.length; i++) {
    const prev = (levels[i] - 1 + SIDE_STEPS) % SIDE_STEPS;
    if (!present[prev]) return levels[i];
  }
  return Math.min.apply(null, levels);
}

function cardKey(c) { return c.suit + '_' + c.rank; }
function idsOf(cards) { const s = {}; cards.forEach(function (c) { s[c.id] = true; }); return s; }
function removeByIds(list, cards) {
  const ids = idsOf(cards);
  for (let i = list.length - 1; i >= 0; i--) if (ids[list[i].id]) list.splice(i, 1);
}
function holdsAll(hand, cards) {
  const ids = idsOf(hand);
  return cards.length > 0 && cards.every(function (c) { return ids[c.id]; });
}
function removeCards(hand, cards) { removeByIds(hand, cards); }

module.exports = {
  SUITS: SUITS, JOKER: JOKER, RANKS: RANKS, TWO: TWO, ACE: ACE,
  SMALL_JOKER: SMALL_JOKER, BIG_JOKER: BIG_JOKER,
  SUIT_SYMBOL: SUIT_SYMBOL, SUIT_NAME: SUIT_NAME, SUIT_WEIGHT: SUIT_WEIGHT,
  SIDE_STEPS: SIDE_STEPS,
  makeCard: makeCard, newDeck: newDeck, shuffle: shuffle,
  isJoker: isJoker, isMainSuit: isMainSuit, isLevel: isLevel, isMain: isMain, isSide: isSide,
  power: power, compareCard: compareCard, scoreOf: scoreOf,
  rankText: rankText, suitText: suitText, cardText: cardText,
  ladderIndexOf: ladderIndexOf, ladderRankOf: ladderRankOf,
  cardKey: cardKey, idsOf: idsOf, removeByIds: removeByIds, holdsAll: holdsAll, removeCards: removeCards
};
