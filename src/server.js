'use strict';
// 单进程 Web 服务：静态页面 + REST 健康检查 + WebSocket 实时对局。
// 房间/用户/牌局全部在内存，无任何数据库；Render 免费层单实例直接运行。
const express = require('express');
const http = require('http');
const path = require('path');
const WebSocket = require('ws');
const C = require('./cards');
const J = require('./judge');
const G = require('./game');

const PORT = process.env.PORT || 10000;
const HOST = process.env.HOST || '0.0.0.0';
const BOT_THINK_MS = Number(process.env.BOT_THINK_MS) || 700;
const DISCONNECT_GRACE_MS = 30000;
const IDLE_WAITING_TTL_MS = 30 * 60 * 1000;
const IDLE_ACTIVE_TTL_MS = 10 * 60 * 1000;
const TICK_MS = 100;

const rooms = new Map();      // code -> Game
const sessions = new Map();   // token -> client
const clients = new Set();    // 所有 ws 客户端

const app = express();
app.get('/healthz', function (req, res) {
  res.json({ status: 'ok', rooms: rooms.size, players: sessions.size, uptime: Math.floor(process.uptime()) });
});
app.get('/api/rooms', function (req, res) {
  const list = [];
  rooms.forEach(function (g) {
    let humans = 0;
    g.players.forEach(function (p) { if (p && !p.bot && !p.offline) humans++; });
    list.push({ code: g.code, status: g.status, humans: humans, seats: g.players.filter(Boolean).length });
  });
  res.json({ rooms: list });
});
app.use(express.static(path.join(__dirname, '..', 'public'), { index: 'index.html' }));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server: server, maxPayload: 32 * 1024 });

function send(client, obj) {
  if (!client || !client.ws || client.ws.readyState !== WebSocket.OPEN) return;
  try { client.ws.send(JSON.stringify(obj)); } catch (e) { /* 断开中的连接忽略 */ }
}
function error(client, text) { send(client, { t: 'error', d: text }); }
function roomOf(client) { return client && client.roomCode ? rooms.get(client.roomCode) : null; }
function playerOf(g, client) { return g ? g.playerById(client.id) : null; }

function lobby(client) { send(client, { t: 'lobby', d: { rooms: roomList() } }); }
function roomList() {
  const list = [];
  rooms.forEach(function (g) {
    if (g.status !== 'WAITING') return;
    const taken = g.players.filter(Boolean).length;
    if (taken >= G.MAX_PLAYERS) return;
    list.push({ code: g.code, taken: taken });
  });
  return list;
}

function syncOne(g, player) {
  if (!player || player.bot) return;
  const client = sessions.get(player.id);
  if (client && !player.offline) send(client, { t: 'state', d: g.stateFor(player.id) });
}
function sync(g) {
  if (!g) return;
  g.players.forEach(function (p) { syncOne(g, p); });
}
function broadcast(g, event) {
  if (!g) return;
  const msg = { t: 'event', d: event };
  g.players.forEach(function (p) {
    if (p && !p.bot && !p.offline) {
      const client = sessions.get(p.id);
      if (client) send(client, msg);
    }
  });
}

function newCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function resolveCards(hand, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 30) return null;
  const seen = {}, out = [];
  for (let i = 0; i < ids.length; i++) {
    const id = String(ids[i]);
    if (seen[id]) return null;
    seen[id] = true;
    let found = null;
    for (let j = 0; j < hand.length; j++) if (String(hand[j].id) === id) { found = hand[j]; break; }
    if (!found) return null;
    out.push(found);
  }
  return out;
}
function resolveRank(v) {
  if (typeof v === 'number') return v;
  if (v == null) return null;
  const display = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王' };
  for (let r = 2; r <= 17; r++) if ((display[r] || String(r)) === String(v)) return r;
  return null;
}

function requirePlayer(client, g) {
  const p = playerOf(g, client);
  if (!p) { error(client, '你不在这个房间里'); return null; }
  return p;
}
function requireSeatPhase(g, client, status) {
  if (!g) { error(client, '房间不存在'); return false; }
  if (status && g.status !== status) { error(client, '当前阶段不能这样操作'); return false; }
  return true;
}

// ------------------------------------------------------------------
// 入站消息
// ------------------------------------------------------------------
function handle(client, raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  if (!msg || typeof msg.t !== 'string') return;
  const d = msg.d || {};

  if (msg.t === 'hello') {
    const token = String(d.token || '').slice(0, 64);
    if (!token) { error(client, '缺少身份标识'); return; }
    const old = sessions.get(token);
    if (old && old !== client) { old.detached = true; old.roomCode = null; old.ws.close(); }
    client.id = token;
    client.name = String(d.name || '玩家').slice(0, 12) || '玩家';
    sessions.set(token, client);
    // 重连：恢复原座位
    let found = null;
    rooms.forEach(function (g) { if (!found && g.playerById(token)) found = g; });
    if (found) {
      const p = found.playerById(token);
      p.offline = false; p.disconnectedAt = 0; p.hostedByAI = false;
      if (p.name !== client.name) p.name = client.name;
      client.roomCode = found.code;
      found.lastPlayerSeenTime = Date.now();
      send(client, { t: 'state', d: found.stateFor(token) });
      broadcast(found, { kind: 'info', text: p.name + ' 已重连' });
    } else {
      lobby(client);
    }
    return;
  }
  if (msg.t === 'ping') { send(client, { t: 'pong', d: Date.now() }); return; }
  if (!client.id) { error(client, '请先连接'); return; }

  switch (msg.t) {
    case 'lobby': lobby(client); return;
    case 'create': return doCreate(client);
    case 'join': return doJoin(client, String(d.code || '').toUpperCase());
    case 'leave': return doLeave(client);
    case 'sit': return doSit(client, Number(d.seat));
    case 'ready': return doReady(client);
    case 'bot': return doBot(client, Number(d.seat), true);
    case 'kickbot': return doBot(client, Number(d.seat), false);
    case 'start': return doStart(client);
    case 'declare': return doDeclare(client, d.cardIds);
    case 'bid': return doBid(client, d);
    case 'bidpass': return doBidPass(client);
    case 'biddone': return doBidDone(client);
    case 'discard': return doDiscard(client, d.cardIds);
    case 'partner': return doPartner(client, d);
    case 'solo': return doSolo(client);
    case 'play': return doPlay(client, d.cardIds);
    case 'hint': return doHint(client);
    case 'restart': return doRestart(client);
    default: error(client, '未知消息：' + msg.t);
  }
}

function doCreate(client) {
  if (roomOf(client)) { error(client, '请先离开当前房间'); return; }
  const code = newCode();
  const g = new G.Game(code);
  rooms.set(code, g);
  g.addHuman(client.id, client.name);
  g.lastPlayerSeenTime = Date.now();
  client.roomCode = code;
  broadcast(g, { kind: 'info', text: '房间 ' + code + ' 已创建' });
  sync(g);
}
function doJoin(client, code) {
  if (roomOf(client)) { error(client, '请先离开当前房间'); return; }
  const g = rooms.get(code);
  if (!g) { error(client, '房间 ' + code + ' 不存在'); return; }
  const existing = g.playerById(client.id);
  if (existing) { // 曾经在这个房间（掉线）
    existing.offline = false; existing.disconnectedAt = 0;
    client.roomCode = code;
    sync(g);
    return;
  }
  if (g.status !== 'WAITING') { error(client, '牌局已开始，无法加入'); return; }
  if (!g.addHuman(client.id, client.name)) { error(client, '房间已满'); return; }
  client.roomCode = code;
  g.lastPlayerSeenTime = Date.now();
  broadcast(g, { kind: 'info', text: client.name + ' 加入了房间' });
  sync(g);
}
function doLeave(client) {
  const g = roomOf(client);
  if (!g) { client.roomCode = null; lobby(client); return; }
  const p = playerOf(g, client);
  if (p) {
    if (g.status === 'WAITING' || g.status === 'GAME_OVER') g.removePlayer(client.id);
    else { p.offline = true; p.disconnectedAt = Date.now(); p.hostedByAI = true; }
  }
  client.roomCode = null;
  if (g.players.every(function (x) { return !x; })) rooms.delete(g.code);
  else { broadcast(g, { kind: 'info', text: (p ? p.name : '玩家') + ' 离开了座位' }); sync(g); }
  lobby(client);
}
function doSit(client, seat) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'WAITING')) return;
  if (!g.chooseSeat(client.id, seat)) { error(client, '该座位不可用'); return; }
  sync(g);
}
function doReady(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'WAITING')) return;
  if (!g.toggleReady(client.id)) { error(client, '无法切换准备状态'); return; }
  sync(g);
}
function doBot(client, seat, add) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'WAITING')) return;
  if (g.hostId !== client.id) { error(client, '只有房主可以增减机器人'); return; }
  const ok = add ? g.addBot(seat) : g.removeBot(seat);
  if (!ok) { error(client, '该座位无法' + (add ? '放置' : '移除') + '机器人'); return; }
  sync(g);
}
function doStart(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'WAITING')) return;
  if (g.hostId !== client.id) { error(client, '只有房主可以开始游戏'); return; }
  if (!g.isFull()) { error(client, '需要 5 位玩家（可用机器人补位）'); return; }
  if (!g.allReady()) { error(client, '还有玩家未准备'); return; }
  if (!g.startDealing()) { error(client, '无法开始发牌'); return; }
  broadcast(g, { kind: 'info', text: '开始发牌，抢亮主！' });
  sync(g);
}
function doDeclare(client, cardIds) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'DEALING')) return;
  const p = requirePlayer(client, g); if (!p) return;
  const cards = resolveCards(p.hand, cardIds);
  if (!cards || cards.length !== 1) { error(client, '亮主需选一张自己手里的 2'); return; }
  if (!g.declareTrump(client.id, cards[0])) { error(client, '亮主失败：只能用已到手的 2，且每人仅首次有效'); return; }
  broadcast(g, { kind: 'trump', suit: g.trumpSuit, seat: g.indexOf(client.id), cards: cards.slice(), text: p.name + ' 亮主 ' + C.SUIT_SYMBOL[g.trumpSuit] });
  sync(g);
}
function doBid(client, d) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'BIDDING')) return;
  const p = requirePlayer(client, g); if (!p) return;
  const cards = resolveCards(p.hand, d.cardIds);
  if (!cards || cards.length !== 2) { error(client, '反主需出示两张凭据牌'); return; }
  const bid = g.bidTrump(client.id, d.suit, cards);
  if (!bid) { error(client, '反主失败：轮次/凭据/主花色不合法，或凭据已用'); return; }
  p.nextActionTime = 0;
  broadcast(g, {
    kind: 'trump', suit: bid.suit, seat: bid.seat, cards: bid.cards, bid: true, key: bid.key,
    text: p.name + ' 反主为 ' + C.SUIT_SYMBOL[bid.suit] + '（' + bid.cards.map(C.cardText).join(' ') + '）'
  });
  sync(g);
}
function doBidPass(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'BIDDING')) return;
  if (!g.passBid(client.id)) { error(client, '现在不该你反主'); return; }
  afterAction(g, { kind: 'bid_pass', text: '不反主' });
}
function doBidDone(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'BIDDING')) return;
  if (g.dealerSeat() !== g.indexOf(client.id)) { error(client, '只有庄家可以结束反主'); return; }
  g.forceEndBidding();
  afterAction(g, { kind: 'info', text: '反主结束，庄家收底牌' });
}
function doDiscard(client, cardIds) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'DISCARDING_BOTTOM')) return;
  const p = requirePlayer(client, g); if (!p) return;
  const cards = resolveCards(p.hand, cardIds);
  if (!cards || cards.length !== G.BOTTOM_SIZE) { error(client, '必须选 8 张牌扣底'); return; }
  if (!g.discardBottom(client.id, cards)) { error(client, '扣底失败：牌不在手牌中或你不是庄家'); return; }
  const text = g.status === 'CALLING_PARTNER' ? '庄家已扣底，请叫朋友牌' : '';
  afterAction(g, { kind: 'discard', seat: g.indexOf(client.id), text: text });
}
function doPartner(client, d) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'CALLING_PARTNER')) return;
  const p = requirePlayer(client, g); if (!p) return;
  const rank = d.rank == null ? null : resolveRank(d.rank);
  if (!g.callPartner(client.id, d.suit, rank)) { error(client, '不能叫这张牌：需为其他玩家手里的合法点数'); return; }
  afterAction(g, {
    kind: 'partner', suit: g.partnerSuit, rank: C.rankText(g.partnerRank),
    outside: g.partnerOutsideCount,
    text: '庄家叫朋友：' + C.SUIT_SYMBOL[g.partnerSuit] + C.rankText(g.partnerRank) + '（外置 ' + g.partnerOutsideCount + ' 张）'
  });
}
function doSolo(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'CALLING_PARTNER')) return;
  if (!g.callNoPartner(client.id)) { error(client, '只有庄家可以独打'); return; }
  afterAction(g, { kind: 'solo', text: '庄家选择独打：1 对 4' });
}
function doPlay(client, cardIds) {
  const g = roomOf(client);
  if (!g || (g.status !== 'PLAYING' && g.status !== 'ROUND_END')) { error(client, '当前不是出牌阶段'); return; }
  const p = requirePlayer(client, g); if (!p) return;
  const cards = resolveCards(p.hand, cardIds);
  if (!cards) { error(client, '选牌无效'); return; }
  const r = g.playCards(client.id, cards, false);
  if (!r) { error(client, '出牌不合法：张数、花色或跟牌结构不符合规则'); return; }
  emitPlay(g, r, p);
}
function doHint(client) {
  const g = roomOf(client);
  if (!g || (g.status !== 'PLAYING' && g.status !== 'ROUND_END')) return;
  const p = playerOf(g, client);
  if (!p || g.currentPlayerIndex !== g.indexOf(client.id)) { error(client, '还没轮到你出牌'); return; }
  const lead = g.currentTrick.length ? g.currentTrick[0].cards : null;
  let best = null;
  g.currentTrick.forEach(function (t) {
    if (!best || J.compareCards(t.cards, best, g.trumpSuit) > 0) best = t.cards;
  });
  const move = J.hintMove(p.hand, lead, best, g.trumpSuit, g.opponentHands(g.currentPlayerIndex));
  send(client, { t: 'hint', d: { cardIds: move.map(function (c) { return c.id; }) } });
}
function doRestart(client) {
  const g = roomOf(client);
  if (!requireSeatPhase(g, client, 'GAME_OVER')) return;
  if (g.hostId !== client.id) { error(client, '只有房主可以再来一局'); return; }
  if (!g.restart()) { error(client, '无法重开'); return; }
  afterAction(g, { kind: 'restart', text: '新一局：请重新准备后开始' });
}

function afterAction(g, event) {
  if (event && (event.text || event.kind !== 'bid_pass')) broadcast(g, event);
  sync(g);
}

function emitPlay(g, r, player) {
  if (r.throwFailed) {
    broadcast(g, {
      kind: 'throw_failed', seat: r.seat, played: r.cards, penalty: r.throwFailed.penalty,
      text: (player ? player.name : '玩家') + ' 甩牌失败，罚 ' + r.throwFailed.penalty + ' 分'
    });
  }
  if (r.partnerRevealed) {
    const p = g.players[r.partnerRevealed.seat];
    broadcast(g, {
      kind: 'partner_revealed', seat: r.partnerRevealed.seat, name: p ? p.name : '',
      text: (p ? p.name : '玩家') + ' 打出了朋友牌，队友现身！'
    });
  }
  broadcast(g, { kind: 'played', seat: r.seat, cards: r.cards, auto: r.auto });
  if (r.trickEnded) {
    broadcast(g, {
      kind: 'trick_end', winner: g.lastTrickWinner, points: g.lastTrickScore,
      text: '本墩 ' + (g.players[g.lastTrickWinner] ? g.players[g.lastTrickWinner].name : '') + ' 赢，抓 ' + g.lastTrickScore + ' 分'
    });
  }
  if (r.gameOver) {
    broadcast(g, { kind: 'game_end', result: g.result, text: g.result === 'DEFENDER_WIN' ? '闲家达到 80 分，庄家降级！' : '庄家方守住，继续坐庄！' });
  }
  sync(g);
}

// ------------------------------------------------------------------
// 调度器：发牌节奏 / 机器人 / 超时托管 / 僵尸房回收
// ------------------------------------------------------------------
function currentActor(g) {
  if (g.status === 'BIDDING') return g.trumpQueryIndex >= 0 ? g.players[g.trumpQueryIndex] : null;
  return g.players[g.currentPlayerIndex] || null;
}
function autoAct(g, actor, isBot) {
  const status = g.status;
  if (status === 'BIDDING') {
    g.passBid(actor.id);
    broadcast(g, { kind: 'info', text: actor.name + ' 不反主' });
    sync(g);
    return;
  }
  if (status === 'DISCARDING_BOTTOM') {
    if (g.aiDiscardBottom()) { broadcast(g, { kind: 'discard', seat: g.dealerSeat(), text: '庄家已扣底' }); sync(g); }
    return;
  }
  if (status === 'CALLING_PARTNER') {
    if (g.aiCallPartner() || g.callNoPartner(actor.id)) {
      afterAction(g, { kind: 'info', text: '庄家已叫朋友牌' });
    }
    return;
  }
  if (status === 'PLAYING' || status === 'ROUND_END') {
    const r = g.aiPlay();
    if (r) emitPlay(g, r, actor);
    else { // 兜底：AI 也凑不出牌时强制最小一手，避免卡死
      const lead = g.currentTrick.length ? g.currentTrick[0].cards : null;
      const move = J.minimalMove(actor.hand, lead, g.trumpSuit, g.opponentHands(g.currentPlayerIndex));
      if (move.length) {
        const r2 = g.playCards(actor.id, move, true);
        if (r2) emitPlay(g, r2, actor);
      }
    }
    return;
  }
}

function tick() {
  const t = Date.now();
  rooms.forEach(function (g, code) {
    // 1) 发牌节奏
    if (g.status === 'DEALING' && g.dealtCardCount < 100) {
      let dealt = 0;
      while (g.status === 'DEALING' && g.dealtCardCount < 100 && g.nextDealTime <= t && dealt < 5) {
        const info = g.dealNextCard();
        if (!info) break;
        dealt++;
        syncOne(g, g.players[info.seat]);   // 只给收牌人推状态，避免广播风暴
      }
      if (dealt) broadcast(g, { kind: 'deal', dealt: g.dealtCardCount, total: 100 });
      if (g.dealtCardCount >= 100) {
        broadcast(g, { kind: 'info', text: g.declareSeat >= 0 ? '发牌完毕，进入反主' : '发牌完毕，可用手里的 2 抢亮主' });
        sync(g);
      }
    }

    // 2) 机器人行动（不抢亮主、反主一律 pass）
    if (g.status !== 'WAITING' && g.status !== 'DEALING') {
      const actor = currentActor(g);
      if (actor && actor.bot) {
        if (!actor.nextActionTime) actor.nextActionTime = t + BOT_THINK_MS;
        else if (t >= actor.nextActionTime) { actor.nextActionTime = 0; autoAct(g, actor, true); }
      }
    }

    // 3) 1s 粒度：宽限 / 超时托管
    if (!g._lastIdle || t - g._lastIdle >= 1000) {
      g._lastIdle = t;
      if (g.status === 'DEALING' && g.dealCompleteTime > 0) {
        if (g.resolveDeclareTimeout()) {
          broadcast(g, { kind: 'trump', suit: g.trumpSuit, text: '无人亮主，系统按底牌定主 ' + C.SUIT_SYMBOL[g.trumpSuit] });
          sync(g);
        }
      } else if (g.status === 'BIDDING') {
        const actor = currentActor(g);
        if (actor && (actor.offline || t - g.lastActionTime > G.IDLE_TIMEOUT_MS)) {
          actor.hostedByAI = true;
          autoAct(g, actor, false);
        }
      } else if (g.status === 'DISCARDING_BOTTOM' || g.status === 'CALLING_PARTNER') {
        const actor = currentActor(g);
        if (actor && !actor.bot && (actor.offline || t - g.lastActionTime > G.IDLE_TIMEOUT_MS)) {
          actor.hostedByAI = true;
          autoAct(g, actor, false);
        }
      } else if (g.status === 'PLAYING' || g.status === 'ROUND_END') {
        const actor = currentActor(g);
        if (actor && !actor.bot && (actor.offline || t >= g.turnDeadline)) {
          actor.hostedByAI = !!actor.offline;
          autoAct(g, actor, false);
        } else if (actor && actor.hostedByAI) actor.hostedByAI = false;
      }
      // 断线宽限：等待阶段超时释放座位；对局中保留座位由 AI 托管
      g.players.forEach(function (p) {
        if (p && !p.bot && p.offline && p.disconnectedAt && t - p.disconnectedAt > DISCONNECT_GRACE_MS
          && g.status === 'WAITING') {
          g.removePlayer(p.id);
          sync(g);
        }
      });
    }

    // 4) 僵尸房回收
    let anyHumanOnline = false;
    g.players.forEach(function (p) {
      if (p && !p.bot && !p.offline && sessions.has(p.id)) anyHumanOnline = true;
    });
    if (anyHumanOnline) g.lastPlayerSeenTime = t;
    const ttl = g.status === 'WAITING' ? IDLE_WAITING_TTL_MS : IDLE_ACTIVE_TTL_MS;
    if (!anyHumanOnline && (t - g.lastPlayerSeenTime > ttl || g.players.every(function (p) { return !p; }))) {
      rooms.delete(code);
    }
  });
}

// ------------------------------------------------------------------
// 连接生命周期
// ------------------------------------------------------------------
wss.on('connection', function (ws) {
  const client = { ws: ws, id: null, name: '', roomCode: null };
  clients.add(client);
  ws.on('message', function (data) {
    try { handle(client, data.toString()); } catch (e) {
      console.error('[ws] handle error:', e && e.message);
      error(client, '服务器处理消息时出错');
    }
  });
  ws.on('close', function () {
    clients.delete(client);
    if (client.detached) return;
    if (sessions.get(client.id) === client) sessions.delete(client.id);
    const g = roomOf(client);
    if (g) {
      const p = playerOf(g, client);
      if (p && !p.bot) {
        p.offline = true;
        p.disconnectedAt = Date.now();
        p.hostedByAI = g.status !== 'WAITING';
        broadcast(g, { kind: 'info', text: p.name + ' 掉线，暂时由 AI 托管' });
        sync(g);
      }
    }
  });
  ws.on('error', function () { /* 忽略底层错误，close 会收尾 */ });
});

setInterval(tick, TICK_MS).unref();
server.listen(PORT, HOST, function () {
  console.log('[seek-friend] listening on ' + HOST + ':' + PORT + ' (memory-only, no database)');
});
