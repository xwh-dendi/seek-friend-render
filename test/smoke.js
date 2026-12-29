'use strict';
// 端到端冒烟：真实启动服务，5 个 WebSocket 客户端（1 真人 + 4 机器人）打完一整局。
// 运行：npm run smoke / npm run smoke bot
// 远端模式：SMOKE_URL=wss://xxx.trycloudflare.com/ws npm run smoke bot
//   —— 不启动本地服务，连公网隧道打完整局（1 真人 + 4 机器人）
const { spawn } = require('child_process');
const http = require('http');
const WebSocket = require('ws');
const assert = require('assert');

const REMOTE_WS = process.env.SMOKE_URL || '';
const HUMAN_COUNT = REMOTE_WS ? 1 : (process.argv[2] === 'bot' ? 1 : 5);  // 默认 5 真人；'bot' 模式 = 1 真人 + 4 机器人
const PORT = 18765;
const BASE = 'http://127.0.0.1:' + PORT;
const WS = REMOTE_WS || ('ws://127.0.0.1:' + PORT + '/ws');
const child = REMOTE_WS ? null : spawn(process.execPath, ['src/server.js'], {
  cwd: require('path').join(__dirname, '..'),
  env: Object.assign({}, process.env, { PORT: String(PORT), HOST: '127.0.0.1', BOT_THINK_MS: '60' }),
  stdio: ['ignore', 'pipe', 'pipe']
});
if (child) child.stderr.on('data', function (d) { process.stderr.write('[server] ' + d); });

let finished = false;
const deadline = setTimeout(function () { fail('整体超时（' + (REMOTE_WS ? 240 : 180) + 's）'); }, REMOTE_WS ? 240000 : 180000);

function fail(msg) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  console.error('SMOKE FAIL: ' + msg);
  try { if (child) child.kill(); } catch (e) {}
  process.exit(1);
}
function done(msg) {
  if (finished) return;
  finished = true;
  clearTimeout(deadline);
  console.log('SMOKE PASS: ' + msg);
  try { if (child) child.kill(); } catch (e) {}
  process.exit(0);
}
function waitHealth(cb, n) {
  n = n || 0;
  http.get(BASE + '/healthz', function (res) {
    let body = '';
    res.on('data', function (d) { body += d; });
    res.on('end', function () {
      if (res.statusCode === 200 && body.indexOf('"ok"') >= 0) return cb();
      retry();
    });
  }).on('error', retry);
  function retry() {
    if (n > 50) return fail('服务未启动');
    setTimeout(function () { waitHealth(cb, n + 1); }, 100);
  }
}

const clients = [];
let declared = false, gameOverSeen = false, restarted = false, restartSent = false, hintPending = {};
const counters = { state: 0, play: 0, trickEnd: 0, partner: 0, throwFailed: 0, bid: 0, trump: 0, restart: 0 };

function findProof(hand, used) {
  const suits = ['S', 'H', 'C', 'D'];
  for (let i = 0; i < suits.length; i++) {
    const pair = hand.filter(function (c) { return c.rank === 2 && c.suit === suits[i]; });
    if (pair.length >= 2 && used.indexOf(suits[i]) < 0) return { suit: suits[i], ids: [pair[0].id, pair[1].id] };
  }
  const jokers = [{ rank: 17, key: 'BIG_JOKER' }, { rank: 16, key: 'SMALL_JOKER' }];
  for (let i = 0; i < jokers.length; i++) {
    const pair = hand.filter(function (c) { return c.suit === 'J' && c.rank === jokers[i].rank; });
    if (pair.length >= 2 && used.indexOf(jokers[i].key) < 0) return { suit: 'S', ids: [pair[0].id, pair[1].id] };
  }
  return null;
}

let verbose = 0;
function send(c, t, d) {
  if (process.env.VERBOSE && verbose++ < 40) console.log('  >> ' + c.name + ' ' + t + ' ' + JSON.stringify(d || {}));
  if (c.ws.readyState === 1) c.ws.send(JSON.stringify({ t: t, d: d || {} }));
}
// 状态签名：同一状态只决策一次，避免自动客户端把"翻转语义"的动作反复发送
function sigOf(st) {
  const p = st.players.map(function (x) {
    return x.empty ? '-' : [x.ready ? 1 : 0, x.cardCount, x.isDealer ? 1 : 0, x.offline ? 1 : 0].join('');
  }).join('|');
  return [st.status, st.mySeat, st.currentTurn, st.trumpQueryIndex, st.declareSeat,
    (st.dealing && st.dealing.dealt) || 0, st.currentRound, (st.trick || []).length,
    st.lastTrickWinner, st.result, p, st.myCards.map(function (c) { return c.id; }).join(','),
    JSON.stringify(st.callableRanks || {}), (st.usedBidKeys || []).join(',')].join('/');
}
function dealerSeat(st) {
  let s = -1;
  st.players.forEach(function (p) { if (!p.empty && p.isDealer) s = p.seat; });
  return s;
}
function decide(c, st) {
  if (c.paused) return;
  const s = st.status;
  if (s === 'WAITING') {
    const me = st.players[st.mySeat];
    // ready 是翻转语义，自动客户端每人只发一次，避免旧状态消息造成来回震荡
    if (me && !me.ready && !c.readySent && !c.restartedOnce) { c.readySent = true; send(c, 'ready'); }
    if (HUMAN_COUNT === 1 && st.isHost && st.players.filter(function (p) { return !p.empty; }).length < 5) {
      const seat = st.players.find(function (p) { return p.empty; }).seat;
      if (c.lastBotSeat !== seat) { c.lastBotSeat = seat; send(c, 'bot', { seat: seat }); }
    }
    if (st.isHost && !c.startSent && !c.restartedOnce && Date.now() >= (c.startRetryAt || 0)) {
      const full = st.players.every(function (p) { return !p.empty; });
      const ready = st.players.every(function (p) { return p.empty || p.ready; });
      if (full && ready) { c.startSent = true; send(c, 'start'); }
    }
    if (c.restartedOnce && st.isHost) { restarted = true; return done('完整一局 + 再来一局均通过'); }
    return;
  }
  if (s === 'DEALING') {
    if (!declared && st.declareSeat < 0 && !c.declareSent) {
      const two = st.myCards.find(function (x) { return x.rank === 2 && x.suit !== 'J'; });
      if (two) { declared = true; c.declareSent = true; send(c, 'declare', { cardIds: [two.id] }); }
    }
    return;
  }
  if (s === 'BIDDING') {
    const qkey = st.trumpQueryIndex + ':' + (st.usedBidKeys || []).length;
    if (st.trumpQueryIndex === st.mySeat && c.lastBidKey !== qkey) {
      c.lastBidKey = qkey;
      const proof = findProof(st.myCards, st.usedBidKeys || []);
      if (proof) { counters.bid++; send(c, 'bid', { suit: proof.suit, cardIds: proof.ids }); }
      else send(c, 'bidpass');
    }
    return;
  }
  if (s === 'DISCARDING_BOTTOM') {
    if (dealerSeat(st) === st.mySeat && !c.discardSent) {
      c.discardSent = true;
      send(c, 'discard', { cardIds: st.myCards.slice(0, 8).map(function (x) { return x.id; }) });
    }
    return;
  }
  if (s === 'CALLING_PARTNER') {
    if (dealerSeat(st) === st.mySeat && !c.partnerSent) {
      c.partnerSent = true;
      const view = st.callableRanks || {};
      const suit = Object.keys(view)[0];
      const rank = suit ? Object.keys(view[suit])[0] : null;
      if (suit && rank) send(c, 'partner', { suit: suit, rank: rank });
      else send(c, 'solo');
    }
    return;
  }
  if (s === 'PLAYING' || s === 'ROUND_END') {
    if (st.currentTurn === st.mySeat && !hintPending[c.name]) {
      hintPending[c.name] = true;
      send(c, 'hint');
    }
    return;
  }
  if (s === 'GAME_OVER') {
    if (!gameOverSeen) {
      gameOverSeen = true;
      const d = st.scoreDetail;
      assert.ok(d, '缺少结算明细');
      assert.equal(d.attackerTotal + d.defenderTotal, 200 - d.bottomScore + d.bottomAwarded, '记分不守恒');
      assert.ok(st.result === 'DEFENDER_WIN' || st.result === 'ATTACKER_WIN');
      console.log('  result=' + st.result + ' 墩数=' + (st.currentRound - 1)
        + ' 闲家=' + d.defenderTotal + ' 庄家=' + d.attackerTotal
        + ' 底牌=' + d.bottomScore + 'x' + d.bottomMultiplier);
      console.log('  协议覆盖 ' + JSON.stringify(counters));
    }
    // 房主再来一局
    if (st.isHost && !restartSent) { restartSent = true; c.restartedOnce = true; send(c, 'restart'); }
    return;
  }
}

function tryJoin(c, n) {
  n = n || 0;
  if (global.roomCode) { send(c, 'join', { code: global.roomCode }); return; }
  if (n > 60) return fail(c.name + ' 等不到房间号');
  setTimeout(function () { tryJoin(c, n + 1); }, 100);
}

function makeClient(name, token) {
  const c = { name: name, token: token, ws: null, started: false, paused: false };
  c.ws = new WebSocket(WS);
  c.ws.on('open', function () { send(c, 'hello', { token: token, name: name }); });
  c.ws.on('message', function (raw) {
    let m; try { m = JSON.parse(raw); } catch (e) { return; }
    if (process.env.VERBOSE && verbose++ < 40) console.log('  << ' + name + ' ' + m.t + (m.d && m.d.status ? ' ' + m.d.status : ''));
    if (m.t === 'lobby') {
      if (name === 'p0') send(c, 'create');
      else tryJoin(c);
      return;
    }
    if (m.t === 'state') {
      counters.state++;
      if (name === 'p0' && !global.roomCode) global.roomCode = m.d.code;
      const sig = sigOf(m.d);
      if (c.lastSig !== sig) { c.lastSig = sig; decide(c, m.d); }
      return;
    }
    if (m.t === 'hint') {
      hintPending[c.name] = false;
      counters.play++;
      send(c, 'play', { cardIds: m.d.cardIds });
      return;
    }
    if (m.t === 'event') {
      if (m.d.kind === 'trick_end') counters.trickEnd++;
      if (m.d.kind === 'partner') counters.partner++;
      if (m.d.kind === 'throw_failed') counters.throwFailed++;
      if (m.d.kind === 'trump') counters.trump++;
      if (m.d.kind === 'restart') counters.restart++;
      return;
    }
    if (m.t === 'error') {
      // 出牌被拒时重试提示，避免卡住
      if (/还有玩家未准备/.test(String(m.d))) { c.startSent = false; c.startRetryAt = Date.now() + 800; c.lastSig = null; }
      if (/出牌不合法/.test(String(m.d))) { hintPending[c.name] = false; c.lastSig = null; }
      else console.log('  [error] ' + name + ': ' + m.d);
      return;
    }
  });
  c.ws.on('error', function (e) { fail(name + ' WebSocket 错误: ' + e.message); });
  clients.push(c);
  return c;
}

function start() {
  if (REMOTE_WS) console.log('  远端模式 → ' + WS);
  for (let i = 0; i < HUMAN_COUNT; i++) makeClient('p' + i, 'smoke-p' + i);
  // 'bot' 模式下其余 4 席由机器人补位：p0 建房后由 decide 自动 addBot
  setTimeout(function () {
    if (!global.roomCode) fail('房主未收到房间状态');
  }, 5000);
  // 每 2 秒检查是否卡住（出牌/提示重试）
  setInterval(function () {
    Object.keys(hintPending).forEach(function (k) { if (hintPending[k]) hintPending[k] = false; });
  }, 2000);
  setTimeout(function () {
    if (!gameOverSeen) console.log('  进度：state=' + counters.state + ' 出牌=' + counters.play + ' 墩=' + counters.trickEnd);
  }, 30000);
}

if (REMOTE_WS) start();
else waitHealth(start);
