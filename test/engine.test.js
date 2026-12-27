'use strict';
const test = require('node:test');
const assert = require('node:assert');
const C = require('../src/cards');
const J = require('../src/judge');
const SB = require('../src/scoreboard');
const G = require('../src/game');

function card(suit, rank) { return C.makeCard(suit, rank); }
function cards(list) { return list.map(function (x) { return card(x[0], x[1]); }); }
function text(list) { return list.map(C.cardText).join(' '); }

test('牌堆：两副 108 张，每人 20 张 + 8 张底牌', function () {
  const deck = C.newDeck();
  assert.equal(deck.length, 108);
  assert.equal(new Set(deck.map(function (c) { return c.id; })).size, 108);
  assert.equal(deck.filter(function (c) { return c.suit === 'S' && c.rank === 14; }).length, 2);
  assert.equal(deck.filter(function (c) { return c.suit === C.JOKER; }).length, 4);
  assert.equal(deck.reduce(function (s, c) { return s + C.scoreOf(c); }, 0), 200);
});

test('主类判定与牌力：主2 > 级牌2 > 主A > 副A，王最大', function () {
  const trump = 'H';
  assert.equal(C.power(card('H', 2), trump), 90);
  assert.equal(C.power(card('S', 2), trump), 80);
  assert.equal(C.power(card('H', 14), trump), 54);
  assert.equal(C.power(card('S', 14), trump), 14);
  assert.equal(C.power(card(C.JOKER, C.BIG_JOKER), trump), 117);
  assert.ok(C.compareCard(card(C.JOKER, C.BIG_JOKER), card('H', 2), trump) > 0);
  assert.ok(C.compareCard(card('H', 2), card('S', 2), trump) > 0);
  assert.equal(C.compareCard(card('S', 2), card('C', 2), trump), 0);
  assert.ok(C.isMain(card('S', 2), trump));
  assert.ok(!C.isSide(card('S', 2), trump));
});

test('牌型判定：单张/对子/连对，副牌环 AA33 也是连对', function () {
  const trump = 'H';
  assert.equal(J.judgeCardType([card('S', 14)], trump), J.SINGLE);
  assert.equal(J.judgeCardType(cards([['S', 14], ['S', 14]]), trump), J.PAIR);
  assert.equal(J.judgeCardType(cards([['S', 14], ['S', 3], ['S', 14], ['S', 3]]), trump), J.TRACTOR);
  assert.equal(J.judgeCardType(cards([['S', 14], ['C', 14]]), trump), J.SINGLE);
  assert.equal(J.judgeCardType(cards([['S', 14], ['S', 13], ['S', 12]]), trump), J.SINGLE);
  assert.equal(C.ladderRankOf([0, 1], true), 0);   // AA33 是最小的连对
  assert.equal(C.ladderRankOf([11, 0], true), 11); // KKAA 最大
});

test('领出合法性：全主 或 同一副花色', function () {
  const trump = 'H';
  assert.ok(J.isLegalLead(cards([['H', 14], ['H', 13]]), trump));
  assert.ok(J.isLegalLead(cards([['S', 14], ['S', 13]]), trump));
  assert.ok(J.isLegalLead(cards([['H', 14], ['S', 2]]), trump)); // 级牌 2 属主类
  assert.ok(!J.isLegalLead(cards([['S', 14], ['C', 14]]), trump));
});

test('跟牌强制结构：首攻 ♠AAK 手里有 ♠QQ 必须跟出对子', function () {
  const trump = 'H';
  const lead = cards([['S', 14], ['S', 14], ['S', 13]]);
  const qq = cards([['S', 12], ['S', 12]]);
  const hand = qq.concat(cards([['S', 9], ['C', 5], ['C', 6]]));
  assert.ok(J.isLegalFollow(lead, qq.concat([card('S', 9)]), hand, trump));
  assert.ok(!J.isLegalFollow(lead, cards([['S', 9], ['S', 10], ['S', 11]]), hand, trump));
  const moves = J.generateLegalMoves(hand, lead, trump);
  assert.ok(moves.length > 0);
  moves.forEach(function (m) { assert.ok(J.isLegalFollow(lead, m, hand, trump)); });
});

test('甩牌失败：外面有更大的单张时降级出牌并罚分', function () {
  const trump = 'H';
  const lead = cards([['S', 14], ['S', 13]]);
  const opponent = [cards([['S', 14], ['C', 3]])];
  const tr = J.evaluateThrow(lead, trump, opponent);
  assert.ok(tr);
  assert.equal(tr.played.length, 1);
  assert.equal(tr.penalty, 2 * J.THROW_PENALTY_PER_CARD);
  assert.equal(J.evaluateThrow(cards([['S', 14], ['S', 14]]), trump, opponent), null);
});

test('主牌毙副牌：结构必须不细于首攻', function () {
  const trump = 'H';
  const lead = cards([['S', 14], ['S', 14]]);
  const trumpPair = cards([['H', 5], ['H', 5]]);
  const trumpSingles = cards([['H', 5], ['H', 6]]);
  assert.ok(J.compareCards(trumpPair, lead, trump) > 0);
  assert.ok(J.compareCards(trumpSingles, lead, trump) < 0);
});

test('记分：抠底闲家翻倍、总计守恒', function () {
  const sb = SB.create();
  SB.setSides(sb, 0, 1);
  SB.addScore(sb, 1, 25);
  SB.addScore(sb, 3, 40);
  SB.addThrowPenalty(sb, 0, 10);
  const bottom = cards([['S', 5], ['S', 13]]);
  SB.settleBottom(sb, bottom, true);
  assert.equal(sb.bottomScore, 15);
  assert.equal(sb.bottomMultiplier, 2);
  assert.equal(sb.bottomAwarded, 30);
  // 闲家 = 40 + 10(庄家方罚分转移) + 30(底牌) = 80；庄家方 = 25 - 10
  assert.equal(SB.defenderScore(sb), 80);
  assert.equal(SB.attackerScore(sb), 15);
  assert.equal(SB.result(sb), 'DEFENDER_WIN');
});

function newFullGame() {
  const g = new G.Game('TEST');
  for (let i = 0; i < G.MAX_PLAYERS; i++) g.addHuman('u' + i, '玩家' + i);
  g.players.forEach(function (p) { p.ready = true; });
  return g;
}
function dealAll(g) {
  assert.ok(g.startDealing());
  let guard = 0;
  while (g.status === 'DEALING' && g.dealtCardCount < 100 && guard++ < 200) {
    g.nextDealTime = 0;
    g.dealNextCard();
  }
  assert.equal(g.dealtCardCount, 100);
  g.players.forEach(function (p) { assert.equal(p.hand.length, 20); });
  assert.equal(g.bottomCards.length, 8);
}

test('完整流程：亮主 → 反主 → 扣底 → 叫朋友 → AI 打完全局', function () {
  const g = newFullGame();
  dealAll(g);
  assert.equal(g.status, 'DEALING');  // 发完牌进入等待亮主窗口

  // 亮主：找一张 2
  let two = null, seat = -1;
  for (let i = 0; i < 5 && !two; i++) {
    two = g.players[i].hand.find(function (c) { return c.rank === 2 && c.suit !== C.JOKER; });
    seat = i;
  }
  assert.ok(two, '牌局里必然有 2');
  assert.ok(g.declareTrump(g.players[seat].id, two));
  assert.equal(g.trumpSuit, two.suit);
  assert.equal(g.status, 'BIDDING');
  assert.equal(g.dealerSeat(), seat);

  // 反主：找一对未用过的凭据（级牌对 / 王对）
  const bidSeat = g.trumpQueryIndex;
  const p = g.players[bidSeat];
  let proof = null, suit = null;
  for (let s of C.SUITS) {
    const pair = p.hand.filter(function (c) { return c.suit === s && c.rank === 2; });
    if (pair.length >= 2 && g.usedBidKeys.indexOf(s) < 0) { proof = pair.slice(0, 2); suit = s; break; }
  }
  if (!proof) {
    for (let r of [C.BIG_JOKER, C.SMALL_JOKER]) {
      const pair = p.hand.filter(function (c) { return c.suit === C.JOKER && c.rank === r; });
      if (pair.length >= 2) { proof = pair; suit = 'S'; break; }
    }
  }
  if (proof) {
    const bid = g.bidTrump(p.id, suit, proof);
    assert.ok(bid);
    assert.equal(g.dealerSeat(), bidSeat);
    assert.equal(g.trumpSuit, suit);
    assert.ok(g.usedBidKeys.indexOf(bid.key) >= 0);
    assert.equal(g.bidTrump(p.id, suit, proof), null);  // 同一凭据不能再用
  }
  g.forceEndBidding();
  assert.equal(g.status, 'DISCARDING_BOTTOM');
  assert.equal(g.getDealer().hand.length, 28);
  assert.ok(g.aiDiscardBottom());
  assert.equal(g.getDealer().hand.length, 20);
  assert.equal(g.status, 'CALLING_PARTNER');
  assert.equal(g.bottomCards.length, 8);
  assert.ok(g.aiCallPartner() || g.callNoPartner(g.getDealer().id));
  assert.equal(g.status, 'PLAYING');
  assert.equal(g.currentPlayerIndex, g.dealerSeat());

  // 全部交给 AI 打完
  let guard = 0;
  while (g.status !== 'GAME_OVER' && guard++ < 5000) {
    const r = g.aiPlay();
    assert.ok(r, 'AI 每一回合都能出合法牌：' + g.status + ' seat=' + g.currentPlayerIndex + ' trick=' + g.currentTrick.length);
    assert.ok(g.currentTrick.length <= 5);
  }
  assert.equal(g.status, 'GAME_OVER');
  assert.ok(g.allHandsEmpty());
  assert.ok(g.result === 'DEFENDER_WIN' || g.result === 'ATTACKER_WIN');
  const detail = g.stateFor('u0').scoreDetail;
  assert.ok(detail);
  // 守恒：打出的 100 张分(200 - 底牌原始分) + 实际计入的底牌分（翻倍部分才是净增）
  assert.equal(detail.attackerTotal + detail.defenderTotal,
    200 - detail.bottomScore + detail.bottomAwarded);
  assert.equal(g.players.reduce(function (s, pl) { return s + pl.hand.length; }, 0), 0);
});

test('独打：1 vs 4，无隐藏队友，阵营与比分从开局公开', function () {
  const g = newFullGame();
  dealAll(g);
  const p = g.players.find(function (pl) { return pl.hand.some(function (c) { return c.rank === 2; }); });
  const two = p.hand.find(function (c) { return c.rank === 2; });
  assert.ok(g.declareTrump(p.id, two));
  g.forceEndBidding();
  assert.ok(g.aiDiscardBottom());
  assert.ok(g.callNoPartner(p.id));
  assert.equal(g.soloPlay, true);
  assert.ok(g.campsRevealed());
  let guard = 0;
  while (g.status !== 'GAME_OVER' && guard++ < 5000) assert.ok(g.aiPlay());
  assert.equal(g.status, 'GAME_OVER');
  assert.ok(g.stateFor('u0').scoreDetail);
});

test('亮主宽限期超时：底牌花色兜底定主，庄家为 0 号座', function () {
  const g = newFullGame();
  dealAll(g);
  g.dealCompleteTime = Date.now() - G.DECLARE_GRACE_MS - 1;
  assert.ok(g.resolveDeclareTimeout());
  assert.equal(g.status, 'BIDDING');
  assert.equal(g.dealerSeat(), 0);
  assert.ok(C.SUITS.indexOf(g.trumpSuit) >= 0);
});
