'use strict';
// 记分牌：抓分先记在赢墩玩家名下，两侧总分由账本派生（隐藏队友改判时自动重算）。
const C = require('./cards');

const DEFENDER_WIN_SCORE = 80;
const BOTTOM_DOUBLE_MULTIPLIER = 2;

function create() {
  return {
    scoreBySeat: {}, penaltyBySeat: {},
    attackerExtra: 0, defenderExtra: 0,
    dealerSeat: -1, partnerSeat: -1,
    bottomScore: 0, bottomMultiplier: 1, bottomAwardedTo: null, bottomAwarded: 0
  };
}
function addScore(sb, seat, points) {
  if (!points) return;
  sb.scoreBySeat[seat] = (sb.scoreBySeat[seat] || 0) + points;
}
function addThrowPenalty(sb, seat, points) {
  if (points <= 0) return;
  sb.penaltyBySeat[seat] = (sb.penaltyBySeat[seat] || 0) + points;
}
function seatScore(sb, seat) { return sb.scoreBySeat[seat] || 0; }
function seatPenalty(sb, seat) { return sb.penaltyBySeat[seat] || 0; }
function setSides(sb, dealerSeat, partnerSeat) { sb.dealerSeat = dealerSeat; sb.partnerSeat = partnerSeat; }
function roundScore(cards) { return cards.reduce(function (s, c) { return s + C.scoreOf(c); }, 0); }
function bottomRawScore(cards) { return roundScore(cards); }

function defenderSidePenalty(sb) {
  let total = 0;
  Object.keys(sb.penaltyBySeat).forEach(function (k) { total += sb.penaltyBySeat[k]; });
  return total - seatPenalty(sb, sb.dealerSeat) - seatPenalty(sb, sb.partnerSeat);
}

function attackerScore(sb) {
  return sb.attackerExtra + seatScore(sb, sb.dealerSeat) + seatScore(sb, sb.partnerSeat)
    - seatPenalty(sb, sb.dealerSeat) - seatPenalty(sb, sb.partnerSeat)
    + defenderSidePenalty(sb);
}
function defenderScore(sb) {
  let captured = 0;
  Object.keys(sb.scoreBySeat).forEach(function (k) { captured += sb.scoreBySeat[k]; });
  return sb.defenderExtra + captured
    - (seatScore(sb, sb.dealerSeat) + seatScore(sb, sb.partnerSeat))
    + seatPenalty(sb, sb.dealerSeat) + seatPenalty(sb, sb.partnerSeat)
    - defenderSidePenalty(sb);
}
function defenderCaptured(sb) {
  return defenderScore(sb) - (sb.bottomAwardedTo === 'DEFENDER' ? sb.bottomAwarded : 0);
}

/** 终局抠底：底牌归最后一墩赢家，闲家抠底成功则 ×2。 */
function settleBottom(sb, bottomCards, defenderWonLastTrick) {
  sb.bottomScore = bottomRawScore(bottomCards);
  sb.bottomMultiplier = defenderWonLastTrick ? BOTTOM_DOUBLE_MULTIPLIER : 1;
  sb.bottomAwarded = sb.bottomScore * sb.bottomMultiplier;
  sb.bottomAwardedTo = defenderWonLastTrick ? 'DEFENDER' : 'ATTACKER';
  if (defenderWonLastTrick) sb.defenderExtra += sb.bottomAwarded;
  else sb.attackerExtra += sb.bottomAwarded;
  return sb.bottomAwarded;
}
function result(sb) { return defenderScore(sb) >= DEFENDER_WIN_SCORE ? 'DEFENDER_WIN' : 'ATTACKER_WIN'; }

module.exports = {
  DEFENDER_WIN_SCORE: DEFENDER_WIN_SCORE,
  create: create, addScore: addScore, addThrowPenalty: addThrowPenalty,
  seatScore: seatScore, seatPenalty: seatPenalty, setSides: setSides,
  roundScore: roundScore, attackerScore: attackerScore, defenderScore: defenderScore,
  defenderCaptured: defenderCaptured, settleBottom: settleBottom, result: result
};
