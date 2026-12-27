'use strict';
// 牌型与跟牌规则判定（等价移植自原项目 CardTypeJudge + PowerLadder）。
// 领出必须同类别（全主 或 同一副花色）；跟牌强制结构：连对 > 对子 > 单张，能凑出就必须凑出；
// 甩牌不是"剩余最大的组合"时判失败，降级出牌 + 罚分；主牌毙副牌时结构必须不细于首攻。

const C = require('./cards');

const SINGLE = 'SINGLE', PAIR = 'PAIR', TRACTOR = 'TRACTOR';
const PRIORITY = { SINGLE: 1, PAIR: 2, TRACTOR: 3 };
const THROW_PENALTY_PER_CARD = 10;
const KIND_ORD = { SINGLE: 0, PAIR: 1, TRACTOR: 2 };

function judgeCardType(cards, trump) {
  if (!cards || !cards.length) return null;
  if (cards.length === 1) return SINGLE;
  if (cards.length === 2) {
    const a = cards[0], b = cards[1];
    return (a.suit === b.suit && a.rank === b.rank) ? PAIR : SINGLE;
  }
  if (cards.length >= 4 && cards.length % 2 === 0) return judgeTractor(cards, trump);
  return SINGLE;
}

function judgeTractor(cards, trump) {
  const side = C.isSide(cards[0], trump);
  if (side) {
    const suit = cards[0].suit;
    if (cards.some(function (c) { return c.suit !== suit; })) return SINGLE;
  } else if (cards.some(function (c) { return !C.isMain(c, trump); })) {
    return SINGLE;
  }
  const groups = pairGroupsOf(cards, trump);
  if (groups.length * 2 !== cards.length) return SINGLE;
  const runs = maximalRuns(groups, side);
  return (runs.length === 1 && runs[0].length === groups.length) ? TRACTOR : SINGLE;
}

function compareCards(myCards, otherCards, trump) {
  const myType = judgeCardType(myCards, trump);
  const otherType = judgeCardType(otherCards, trump);
  const myIsMain = C.isMain(myCards[0], trump);
  const otherIsMain = C.isMain(otherCards[0], trump);

  if (myIsMain !== otherIsMain) {
    return (myIsMain && coversStructure(myCards, otherCards, trump)) ? 1 : -1;
  }
  if (PRIORITY[myType] !== PRIORITY[otherType]) return PRIORITY[myType] - PRIORITY[otherType];
  if (myType === SINGLE) return compareUnits(myCards, otherCards, trump);
  if (myType === TRACTOR && myCards.length !== otherCards.length) return myCards.length - otherCards.length;
  if (myType === TRACTOR && otherType === TRACTOR) {
    const cyclic = !myIsMain;
    return tractorRank(myCards, cyclic, trump) - tractorRank(otherCards, cyclic, trump);
  }
  if (myIsMain) return C.compareCard(myCards[0], otherCards[0], trump);
  return myCards[0].rank - otherCards[0].rank;
}

function canBeat(playedCards, lastCards, trump) {
  if (!lastCards || !lastCards.length) return true;
  return compareCards(playedCards, lastCards, trump) > 0;
}

function isLegalLead(cards, trump) {
  if (!cards || !cards.length) return false;
  if (cards.every(function (c) { return C.isMain(c, trump); })) return true;
  const suit = cards[0].suit;
  return cards.every(function (c) { return !C.isMain(c, trump) && c.suit === suit; });
}

// ------------------------------------------------------------------
// 组合甩牌：结构单元
// ------------------------------------------------------------------

function pairGroupsOf(cards, trump) {
  const byKey = {};
  const order = [];
  cards.forEach(function (c) {
    const k = C.cardKey(c);
    if (!byKey[k]) { byKey[k] = []; order.push(k); }
    byKey[k].push(c);
  });
  const groups = [];
  order.forEach(function (k) {
    const g = byKey[k];
    if (g.length >= 2) groups.push({ ladder: C.ladderIndexOf(g[0], trump), cards: [g[0], g[1]] });
  });
  groups.sort(function (a, b) { return a.ladder - b.ladder; });
  return groups;
}

function laddersOf(run) { return run.map(function (g) { return g.ladder; }); }
function rotated(ladder, gap) { return (ladder - gap - 1 + C.SIDE_STEPS) % C.SIDE_STEPS; }

function addRuns(ordered, key, runs) {
  let current = [];
  for (let i = 0; i < ordered.length; i++) {
    const g = ordered[i];
    if (!current.length) { current.push(g); continue; }
    const prev = key(current[current.length - 1]);
    const cur = key(g);
    if (cur === prev) continue;
    if (cur === prev + 1) current.push(g);
    else {
      if (current.length >= 2) runs.push(current);
      current = [g];
    }
  }
  if (current.length >= 2) runs.push(current);
}

function maximalRuns(groups, cyclic) {
  const runs = [];
  if (groups.length < 2) return runs;
  if (!cyclic) { addRuns(groups, function (g) { return g.ladder; }, runs); return runs; }
  const levels = {};
  groups.forEach(function (g) { levels[g.ladder] = true; });
  let gap = -1;
  for (let i = 0; i < C.SIDE_STEPS; i++) {
    if (!levels[i]) { gap = i; break; }
  }
  if (gap < 0) { runs.push(groups.slice()); return runs; }
  const ordered = groups.slice().sort(function (a, b) { return rotated(a.ladder, gap) - rotated(b.ladder, gap); });
  addRuns(ordered, function (g) { return rotated(g.ladder, gap); }, runs);
  return runs;
}

function tractorRank(tractor, cyclic, trump) {
  return C.ladderRankOf(laddersOf(pairGroupsOf(tractor, trump)), cyclic);
}

function decomposeThrow(cards, trump) {
  const cyclic = C.isSide(cards[0], trump);
  const units = [];
  const used = {};
  maximalRuns(pairGroupsOf(cards, trump), cyclic).forEach(function (run) {
    const unitCards = [];
    run.forEach(function (g) {
      g.cards.forEach(function (c) { unitCards.push(c); used[c.id] = true; });
    });
    units.push({ kind: TRACTOR, cards: unitCards, beaten: false });
  });
  const rest = {}, restOrder = [];
  cards.forEach(function (c) {
    if (used[c.id]) return;
    const k = C.cardKey(c);
    if (!rest[k]) { rest[k] = []; restOrder.push(k); }
    rest[k].push(c);
  });
  restOrder.forEach(function (k) {
    units.push({ kind: rest[k].length >= 2 ? PAIR : SINGLE, cards: rest[k].slice(), beaten: false });
  });
  return units;
}

function byStrictness(a, b) {
  return (KIND_ORD[b.kind] - KIND_ORD[a.kind]) || (b.cards.length - a.cards.length);
}
function structuralUnits(cards, trump) {
  return decomposeThrow(cards, trump).sort(byStrictness);
}
function maxPower(cards, trump) {
  let m = 0;
  cards.forEach(function (c) { m = Math.max(m, C.power(c, trump)); });
  return m;
}
function totalPower(cards, trump) {
  let s = 0;
  cards.forEach(function (c) { s += C.power(c, trump); });
  return s;
}
function unitStrength(unit, trump) {
  if (unit.kind === TRACTOR) {
    return tractorRank(unit.cards, C.isSide(unit.cards[0], trump), trump);
  }
  return maxPower(unit.cards, trump);
}
function unitOrder(a, b, trump) {
  const byKind = KIND_ORD[b.kind] - KIND_ORD[a.kind];
  if (byKind) return byKind;
  const bySize = b.cards.length - a.cards.length;
  if (bySize) return bySize;
  return unitStrength(b, trump) - unitStrength(a, trump);
}
function compareUnitStrength(mine, other, trump) {
  if (mine.kind === TRACTOR) {
    const cyclic = C.isSide(mine.cards[0], trump);
    return tractorRank(mine.cards, cyclic, trump) - tractorRank(other.cards, cyclic, trump);
  }
  return unitStrength(mine, trump) - unitStrength(other, trump);
}
function compareUnits(mine, others, trump) {
  const mu = structuralUnits(mine, trump).sort(function (a, b) { return unitOrder(a, b, trump); });
  const ou = structuralUnits(others, trump).sort(function (a, b) { return unitOrder(a, b, trump); });
  const shared = Math.min(mu.length, ou.length);
  for (let i = 0; i < shared; i++) {
    const byKind = KIND_ORD[mu[i].kind] - KIND_ORD[ou[i].kind];
    if (byKind) return byKind;
    const byStrength = compareUnitStrength(mu[i], ou[i], trump);
    if (byStrength) return byStrength;
  }
  return 0;
}

function coversStructure(played, lead, trump) {
  const remaining = played.slice();
  const units = structuralUnits(lead, trump);
  for (let i = 0; i < units.length; i++) {
    if (!takeUnit(remaining, units[i], trump, false)) return false;
  }
  return true;
}

// ------------------------------------------------------------------
// 结构单元的取牌（取最小牌力候选，便于 AI 复用）
// ------------------------------------------------------------------

function removeTaken(available, taken) { C.removeByIds(available, taken); }

function minNCards(n, cards, trump) {
  return cards.slice().sort(function (a, b) { return C.power(a, trump) - C.power(b, trump); }).slice(0, n);
}

function groupBySuitAndRank(cards) {
  const groups = {}, order = [];
  cards.forEach(function (c) {
    const k = C.cardKey(c);
    if (!groups[k]) { groups[k] = []; order.push(k); }
    groups[k].push(c);
  });
  return { groups: groups, order: order };
}

function takeSingles(available, n, trump) {
  if (available.length < n) return null;
  const taken = minNCards(n, available, trump);
  removeTaken(available, taken);
  return taken;
}

function takePairs(available, n, trump) {
  const g = groupBySuitAndRank(available);
  const candidates = [];
  g.order.forEach(function (k) {
    if (g.groups[k].length >= 2) candidates.push([g.groups[k][0], g.groups[k][1]]);
  });
  if (candidates.length < n) return null;
  candidates.sort(function (a, b) { return maxPower(a, trump) - maxPower(b, trump); });
  const taken = [];
  for (let i = 0; i < n; i++) taken.push.apply(taken, candidates[i]);
  removeTaken(available, taken);
  return taken;
}

function takeTractor(available, requiredPairs, cyclic, trump) {
  let best = null, bestPower = Infinity;
  maximalRuns(pairGroupsOf(available, trump), cyclic).forEach(function (run) {
    for (let i = 0; i + requiredPairs <= run.length; i++) {
      const cand = [];
      for (let r = i; r < i + requiredPairs; r++) cand.push.apply(cand, run[r].cards);
      const p = maxPower(cand, trump);
      if (p < bestPower) { bestPower = p; best = cand; }
    }
  });
  if (best) removeTaken(available, best);
  return best;
}

function takeUnit(available, unit, trump, allowDegenerate) {
  if (!available.length) return null;
  if (unit.kind === SINGLE) return takeSingles(available, 1, trump);
  if (unit.kind === PAIR) return takePairs(available, 1, trump);
  const pairs = unit.cards.length / 2;
  const cyclic = C.isSide(unit.cards[0], trump);
  const tractor = takeTractor(available, pairs, cyclic, trump);
  if (tractor || !allowDegenerate) return tractor;
  return takePairs(available, pairs, trump);
}

// ------------------------------------------------------------------
// 甩牌失败判定
// ------------------------------------------------------------------

function isNoHands(hands) {
  if (!hands) return true;
  return !hands.some(function (h) { return h && h.length; });
}

function categoryCards(hand, leadIsMain, leadSuit, trump) {
  return hand.filter(function (c) {
    return leadIsMain ? C.isMain(c, trump) : (!C.isMain(c, trump) && c.suit === leadSuit);
  });
}

function beatenInOneHand(unit, opponentHand, throwIsMain, throwSuit, trump) {
  const opp = categoryCards(opponentHand, throwIsMain, throwSuit, trump);
  if (!opp.length) return false;
  const unitPower = maxPower(unit.cards, trump);
  if (unit.kind === SINGLE) {
    return opp.some(function (c) { return C.power(c, trump) > unitPower; });
  }
  if (unit.kind === PAIR) {
    const g = groupBySuitAndRank(opp);
    for (let i = 0; i < g.order.length; i++) {
      const group = g.groups[g.order[i]];
      if (group.length >= 2 && C.power(group[0], trump) > unitPower) return true;
    }
    return false;
  }
  const k = unit.cards.length / 2;
  const cyclic = C.isSide(unit.cards[0], trump);
  const myRank = tractorRank(unit.cards, cyclic, trump);
  const runs = maximalRuns(pairGroupsOf(opp, trump), cyclic);
  for (let i = 0; i < runs.length; i++) {
    if (runs[i].length >= k && C.ladderRankOf(laddersOf(runs[i]), cyclic) > myRank) return true;
  }
  return false;
}

function isBeaten(unit, hands, throwIsMain, throwSuit, trump) {
  for (let i = 0; i < hands.length; i++) {
    if (hands[i] && beatenInOneHand(unit, hands[i], throwIsMain, throwSuit, trump)) return true;
  }
  return false;
}

/** 甩牌失败时返回 {played, penalty}，成功/非甩牌返回 null。 */
function evaluateThrow(cards, trump, opponentHands) {
  if (!cards || cards.length < 2 || isNoHands(opponentHands)) return null;
  if (!isLegalLead(cards, trump)) return null;
  const type = judgeCardType(cards, trump);
  if (type === PAIR || type === TRACTOR) return null;

  const throwIsMain = C.isMain(cards[0], trump);
  const throwSuit = cards[0].suit;
  const units = decomposeThrow(cards, trump);
  let anyBeaten = false;
  units.forEach(function (u) {
    u.beaten = isBeaten(u, opponentHands, throwIsMain, throwSuit, trump);
    anyBeaten = anyBeaten || u.beaten;
  });
  if (!anyBeaten) return null;

  let chosen = null;
  units.forEach(function (u) {
    if (!u.beaten) return;
    if (chosen === null || u.cards.length > chosen.cards.length
      || (u.cards.length === chosen.cards.length && maxPower(u.cards, trump) < maxPower(chosen.cards, trump))) {
      chosen = u;
    }
  });
  const ids = C.idsOf(chosen.cards);
  const played = cards.filter(function (c) { return ids[c.id]; });
  return { played: played, penalty: cards.length * THROW_PENALTY_PER_CARD };
}

// ------------------------------------------------------------------
// 跟牌合法性
// ------------------------------------------------------------------

function playedIsFullyInCategory(played, leadIsMain, leadSuit, trump) {
  return played.every(function (c) {
    return leadIsMain ? C.isMain(c, trump) : (!C.isMain(c, trump) && c.suit === leadSuit);
  });
}

function containsCardsById(played, mustHave) {
  const ids = C.idsOf(played);
  return mustHave.every(function (c) { return ids[c.id]; });
}

function matchesRequiredStructure(lead, played, hand, leadIsMain, leadSuit, trump) {
  const pool = categoryCards(hand, leadIsMain, leadSuit, trump);
  const playedInCategory = categoryCards(played, leadIsMain, leadSuit, trump);
  if (!pool.length || !playedInCategory.length) return true;
  const poolRemaining = pool.slice();
  const playedRemaining = playedInCategory.slice();
  const units = structuralUnits(lead, trump);
  for (let i = 0; i < units.length; i++) {
    if (!takeUnit(poolRemaining, units[i], trump, true)) continue;
    if (!takeUnit(playedRemaining, units[i], trump, true)) return false;
  }
  return true;
}

function isLegalFollow(lead, played, hand, trump) {
  if (!played || !played.length || !lead || !lead.length) return false;
  if (played.length !== lead.length) return false;
  const leadIsMain = C.isMain(lead[0], trump);
  const leadSuit = lead[0].suit;
  const followable = categoryCards(hand, leadIsMain, leadSuit, trump);
  if (followable.length >= played.length) {
    if (!playedIsFullyInCategory(played, leadIsMain, leadSuit, trump)) return false;
  } else if (!containsCardsById(played, followable)) {
    return false;
  }
  return matchesRequiredStructure(lead, played, hand, leadIsMain, leadSuit, trump);
}

// ------------------------------------------------------------------
// 合法着法生成 / AI 选牌
// ------------------------------------------------------------------

function allPairs(hand) {
  const g = groupBySuitAndRank(hand), out = [];
  g.order.forEach(function (k) {
    if (g.groups[k].length >= 2) out.push([g.groups[k][0], g.groups[k][1]]);
  });
  return out;
}

function tractorCombos(cards, trump, cyclic) {
  const out = [];
  maximalRuns(pairGroupsOf(cards, trump), cyclic).forEach(function (run) {
    for (let i = 0; i < run.length; i++) {
      for (let j = i + 2; j <= run.length; j++) {
        const t = [];
        for (let r = i; r < j; r++) t.push.apply(t, run[r].cards);
        out.push(t);
      }
    }
  });
  return out;
}

function allTractors(hand, trump) {
  const out = [];
  const bySuit = {}, mains = [], order = [];
  hand.forEach(function (c) {
    if (C.isMain(c, trump)) mains.push(c);
    else {
      if (!bySuit[c.suit]) { bySuit[c.suit] = []; order.push(c.suit); }
      bySuit[c.suit].push(c);
    }
  });
  order.forEach(function (s) { out.push.apply(out, tractorCombos(bySuit[s], trump, true)); });
  out.push.apply(out, tractorCombos(mains, trump, false));
  return out;
}

function fillUpTo(move, count, pool, hand, trump) {
  const result = move.slice();
  if (result.length >= count) return result;
  const used = C.idsOf(result);
  const filler = hand.filter(function (c) { return !used[c.id]; });
  filler.sort(function (a, b) {
    const pa = pool.indexOf(a) >= 0 ? 1 : 0, pb = pool.indexOf(b) >= 0 ? 1 : 0;
    return (pa - pb) || (C.power(a, trump) - C.power(b, trump));
  });
  for (let i = 0; i < filler.length && result.length < count; i++) result.push(filler[i]);
  return result;
}

/** 生成合法着法：领出枚举单张/对子/连对/同花色甩牌；跟牌构造履行结构义务的最小着法。 */
function generateLegalMoves(hand, lead, trump, opponentHands) {
  const moves = [];
  if (!hand || !hand.length) return moves;
  if (!lead || !lead.length) {
    hand.forEach(function (c) { moves.push([c]); });
    moves.push.apply(moves, allPairs(hand));
    moves.push.apply(moves, allTractors(hand, trump));
    const bySuit = {}, order = [];
    hand.forEach(function (c) {
      if (c.suit === C.JOKER) return;
      if (!bySuit[c.suit]) { bySuit[c.suit] = []; order.push(c.suit); }
      bySuit[c.suit].push(c);
    });
    order.forEach(function (s) { if (bySuit[s].length >= 2) moves.push(bySuit[s].slice()); });
    if (!isNoHands(opponentHands)) {
      return moves.filter(function (m) { return !evaluateThrow(m, trump, opponentHands); });
    }
    return moves;
  }

  const count = lead.length;
  const leadIsMain = C.isMain(lead[0], trump);
  const leadSuit = lead[0].suit;
  const followable = categoryCards(hand, leadIsMain, leadSuit, trump);
  const pool = followable.length ? followable : hand.slice();

  if (count === 1) {
    pool.forEach(function (c) { moves.push([c]); });
    return moves;
  }

  const obligatory = [];
  const poolRemaining = pool.slice();
  structuralUnits(lead, trump).forEach(function (unit) {
    const picked = takeUnit(poolRemaining, unit, trump, true);
    if (picked) obligatory.push.apply(obligatory, picked);
  });

  let move;
  if (pool.length >= count) {
    move = obligatory.slice();
    const need = count - move.length;
    if (need > 0) {
      const extra = minNCards(need, poolRemaining, trump);
      extra.forEach(function (c) { move.push(c); removeById(c, poolRemaining); });
    }
  } else {
    move = obligatory.slice();
    move.push.apply(move, poolRemaining);
    move = fillUpTo(move, count, pool, hand, trump);
  }
  moves.push(move);
  return moves.filter(function (m) { return m.length === count; });
}

function removeById(list, card) {
  for (let i = 0; i < list.length; i++) if (list[i].id === card.id) { list.splice(i, 1); return; }
}

function minimalMove(hand, lead, trump, opponentHands) {
  const moves = generateLegalMoves(hand, lead, trump, opponentHands);
  if (!moves.length) return [];
  let best = moves[0], bestPower = totalPower(moves[0], trump);
  for (let i = 1; i < moves.length; i++) {
    const p = totalPower(moves[i], trump);
    if (p < bestPower) { bestPower = p; best = moves[i]; }
  }
  return best;
}

/** 提示：能压过桌上最大一手的最小着法，否则最小着法。 */
function hintMove(hand, lead, bestSoFar, trump, opponentHands) {
  const moves = generateLegalMoves(hand, lead, trump, opponentHands);
  if (!moves.length) return [];
  const winning = moves.filter(function (m) { return !bestSoFar || !bestSoFar.length || compareCards(m, bestSoFar, trump) > 0; });
  const pool = winning.length ? winning : moves;
  let best = pool[0], bestPower = totalPower(pool[0], trump);
  for (let i = 1; i < pool.length; i++) {
    const p = totalPower(pool[i], trump);
    if (p < bestPower) { bestPower = p; best = pool[i]; }
  }
  return best;
}

module.exports = {
  SINGLE: SINGLE, PAIR: PAIR, TRACTOR: TRACTOR,
  THROW_PENALTY_PER_CARD: THROW_PENALTY_PER_CARD,
  judgeCardType: judgeCardType, compareCards: compareCards, canBeat: canBeat,
  isLegalLead: isLegalLead, evaluateThrow: evaluateThrow, isLegalFollow: isLegalFollow,
  generateLegalMoves: generateLegalMoves, minimalMove: minimalMove, hintMove: hintMove,
  pairGroupsOf: pairGroupsOf, maximalRuns: maximalRuns, tractorRank: tractorRank,
  structuralUnits: structuralUnits
};
