(function () {
  'use strict';
  // 客户端只做展示与意图上发，所有规则判定都在服务端。ES2017 语法，iOS Safari / 安卓浏览器通用。
  var $ = function (id) { return document.getElementById(id); };
  var SUIT_SYMBOL = { S: '♠', H: '♥', C: '♣', D: '♦', J: '🃏' };
  var RANK_TEXT = { 11: 'J', 12: 'Q', 13: 'K', 14: 'A', 16: '小王', 17: '大王' };
  var SUIT_NAME = { S: '黑桃', H: '红心', C: '梅花', D: '方块' };

  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function rankText(r) { return RANK_TEXT[r] || String(r); }
  function cardText(c) { return c.suit === 'J' ? rankText(c.rank) : SUIT_SYMBOL[c.suit] + rankText(c.rank); }
  function isRed(c) { return c.suit === 'H' || c.suit === 'D'; }
  function isTrumpCard(c, trump) { return c.suit === 'J' || c.rank === 2 || (!!trump && c.suit === trump); }
  function isPartnerCard(c, st) {
    return st.partnerSuit && st.partnerRankText && c.suit === st.partnerSuit && rankText(c.rank) === st.partnerRankText;
  }
  // 与原项目 HandStrip.sortCards 同序：主牌组牌力降序，副牌按花色分组、组内点数降序；未定主时全按花色分组。
  var SUIT_ORDER = { S: 0, H: 1, C: 2, D: 3, J: 4 };
  function suitOrder(c) { return SUIT_ORDER[c.suit]; }
  function isMainCard(c, trump) {
    return !!trump && (c.suit === 'J' || c.rank === 2 || c.suit === trump);
  }
  function handCardPower(c, trump) {
    if (c.suit === 'J') return c.rank === 17 ? 100 : 99;
    if (c.rank === 2) return c.suit === trump ? 90 : 80;
    if (c.suit === trump) return c.rank;
    return 0;
  }
  function sortHand(cards, trump) {
    return cards.slice().sort(function (a, b) {
      if (!trump) {
        var sa = suitOrder(a), sb = suitOrder(b);
        if (sa !== sb) return sa - sb;
        var rd = b.rank - a.rank;
        return rd !== 0 ? rd : a.id - b.id;
      }
      var ma = isMainCard(a, trump), mb = isMainCard(b, trump);
      if (ma !== mb) return ma ? -1 : 1;
      if (ma) {
        var pa = handCardPower(a, trump), pb = handCardPower(b, trump);
        if (pa !== pb) return pb - pa;
        var msa = suitOrder(a), msb = suitOrder(b);
        if (msa !== msb) return msa - msb;
        return a.id - b.id;
      }
      var ssa = suitOrder(a), ssb = suitOrder(b);
      if (ssa !== ssb) return ssa - ssb;
      var srd = b.rank - a.rank;
      return srd !== 0 ? srd : a.id - b.id;
    });
  }
  function store(key, val) {
    try { if (val === undefined) return localStorage.getItem(key); localStorage.setItem(key, val); } catch (e) { return null; }
    return val;
  }
  function randToken() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }

  var token = store('sf_token');
  if (!token) { token = randToken(); store('sf_token', token); }
  var name = store('sf_name') || '';
  var st = null, ws = null, selected = {}, bidSuit = null, pSuit = null, pRank = null;
  var clockSkew = 0, lastStatus = null, overlayOpen = false, autoJoinDone = false, lobbyRooms = [];
  var toastTimer = null, revealTimer = null;

  function sendMsg(t, d) {
    if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify({ t: t, d: d || {} })); } catch (e) {} }
  }
  function connect() {
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    try { ws = new WebSocket(proto + location.host + '/ws'); } catch (e) { setTimeout(connect, 1500); return; }
    $('conn').className = 'conn'; $('conn').textContent = '连接中…';
    ws.onopen = function () {
      $('conn').className = 'conn'; $('conn').textContent = '';
      sendMsg('hello', { token: token, name: name });
    };
    ws.onmessage = function (ev) {
      var m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.t === 'lobby') { onLobby(m.d); return; }
      if (m.t === 'state') { if (m.d && m.d.serverTime) clockSkew = m.d.serverTime - Date.now(); st = m.d; render(); return; }
      if (m.t === 'event') { handleEvent(m.d || {}); return; }
      if (m.t === 'error') { toast(m.d, true); return; }
      if (m.t === 'hint') {
        selected = {};
        (m.d.cardIds || []).forEach(function (id) { selected[String(id)] = true; });
        renderHand(); renderActions();
        return;
      }
    };
    ws.onclose = function () {
      $('conn').className = 'conn off'; $('conn').textContent = '断线重连中';
      setTimeout(connect, 1500);
    };
    ws.onerror = function () { try { ws.close(); } catch (e) {} };
  }
  function onLobby(d) {
    lobbyRooms = (d && d.rooms) || [];
    st = null; lastStatus = null; selected = {};
    closeOverlay();
    showView('lobby');
    renderRoomList();
    if (!autoJoinDone) {
      autoJoinDone = true;
      var m = /[?&]room=([A-Za-z0-9]{4})/.exec(location.search);
      if (m) { $('codeInput').value = m[1].toUpperCase(); sendMsg('join', { code: m[1].toUpperCase() }); }
    }
  }
  function toast(text, isErr) {
    if (!text) return;
    var el = $('toast');
    el.textContent = text;
    el.className = 'toast show' + (isErr ? ' err' : '');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.className = 'toast'; }, 2600);
  }
  function handleEvent(e) {
    if (e.text) toast(e.text);
    if (e.kind === 'trump' && e.cards && e.cards.length) {
      var html = '<div class="reveal-inner">';
      e.cards.forEach(function (c) { html += miniCardHtml(c, st ? st.trumpSuit : null); });
      html += ' <b style="color:#f5c451;font-size:12px">反主 ' + (SUIT_SYMBOL[e.suit] || '') + '</b></div>';
      $('reveal').innerHTML = html;
      if (revealTimer) clearTimeout(revealTimer);
      revealTimer = setTimeout(function () { $('reveal').innerHTML = ''; }, 2600);
    }
    if (e.kind === 'restart' || e.kind === 'game_end') { selected = {}; }
    if (e.kind === 'game_end' && st) render();
  }
  function showView(v) {
    $('lobby').className = v === 'lobby' ? 'view' : 'view hidden';
    $('room').className = v === 'room' ? 'view' : 'view hidden';
  }
  function renderRoomList() {
    var el = $('roomList');
    if (!lobbyRooms.length) { el.innerHTML = '<div class="empty-hint">暂无房间，创建一个吧</div>'; return; }
    var html = '';
    lobbyRooms.forEach(function (r) {
      html += '<div class="room-item"><span class="code">' + esc(r.code) + '</span>'
        + '<span style="display:flex;align-items:center"><span class="count">' + r.taken + '/5 人</span>'
        + '<button class="btn btn-mini" data-act="joinRoom" data-code="' + esc(r.code) + '">加入</button></span></div>';
    });
    el.innerHTML = html;
  }

  // ---------------- 渲染 ----------------
  function miniCardHtml(c, trump) {
    return '<div class="mini-card ' + (isRed(c) ? 'red ' : '') + (isTrumpCard(c, trump) ? 'trump' : '') + '">'
      + esc(rankText(c.rank))
      + '<span class="s">' + (c.suit === 'J' ? '🃏' : SUIT_SYMBOL[c.suit]) + '</span></div>';
  }
  function cardHtml(c, st_) {
    var cls = 'card' + (isRed(c) ? ' red' : '') + (c.suit === 'J' ? ' joker' : '')
      + (isTrumpCard(c, st_.trumpSuit) ? ' trump' : '') + (selected[String(c.id)] ? ' selected' : '');
    var badge = (!st_.partnerRevealed && !st_.soloPlay && isPartnerCard(c, st_)) ? '<span class="badge">🤝可能是你</span>' : '';
    return '<div class="' + cls + '" data-card="' + c.id + '">' + badge
      + esc(rankText(c.rank))
      + '<span class="suit">' + (c.suit === 'J' ? '🃏' : SUIT_SYMBOL[c.suit]) + '</span></div>';
  }
  function seatName(p) { return p && !p.empty ? p.name : '空座'; }

  function render() {
    if (!st) { showView('lobby'); return; }
    showView('room');
    $('roomCode').textContent = st.code;
    renderInfobar(); renderSeats(); renderPlayarea(); renderHand(); renderActions(); renderStatus();
    if (st.status === 'GAME_OVER' && lastStatus !== 'GAME_OVER') openOverlay(resultHtml());
    if (st.status !== 'GAME_OVER' && lastStatus === 'GAME_OVER') closeOverlay();
    lastStatus = st.status;
  }
  function renderInfobar() {
    var html = '';
    html += '<span class="chip ' + (st.trumpSuit ? 'gold' : '') + '">主 <b>' + (st.trumpSuit ? SUIT_SYMBOL[st.trumpSuit] + ' ' + (SUIT_NAME[st.trumpSuit] || '') : '未定') + '</b></span>';
    if (st.soloPlay) html += '<span class="chip red">独打 1v4</span>';
    else if (st.partnerSuit) html += '<span class="chip">朋友牌 <b>' + SUIT_SYMBOL[st.partnerSuit] + esc(st.partnerRankText)
      + '</b> 外置 ' + (st.partnerOutside || 0) + ' 张' + (st.partnerRevealed ? ' · 已现身' : ' 🕵️') + '</span>';
    if (st.status !== 'WAITING') {
      html += '<span class="chip">第 <b>' + st.currentRound + '</b> 墩</span>';
      html += '<span class="chip">闲家 <b>' + (st.defenderScore == null ? '保密' : st.defenderScore) + '</b> : <b>'
        + (st.attackerScore == null ? '保密' : st.attackerScore) + '</b> 庄家</span>';
    }
    $('infobar').innerHTML = html;
  }
  function renderSeats() {
    var html = '';
    st.players.forEach(function (p) {
      if (p.empty) {
        html += '<div class="seat empty" data-act="seat" data-seat="' + p.seat + '"><div class="seat-avatar">+</div>'
          + '<div class="seat-name">空座</div><div class="seat-meta">' + (p.seat + 1) + ' 号</div></div>';
        return;
      }
      var cls = 'seat' + (p.isCurrentTurn && st.status !== 'WAITING' ? ' turn' : '')
        + (p.isDealer ? ' dealer' : '') + (p.isPartner ? ' partner' : '') + (p.offline ? ' offline' : '');
      var tag = p.isDealer ? '庄' : (p.isPartner ? '友' : (p.isHost ? '主' : ''));
      var meta = p.cardCount + ' 张 · ' + p.score + ' 分';
      if (p.offline) meta = '掉线';
      else if (p.hostedByAI) meta = '托管';
      else if (st.status === 'WAITING') meta = p.ready ? '已准备' : '未准备';
      html += '<div class="' + cls + '"' + (st.status === 'WAITING' ? ' data-act="seat" data-seat="' + p.seat + '"' : '') + '>'
        + (tag ? '<span class="seat-tag">' + tag + '</span>' : '')
        + '<div class="seat-avatar">' + esc(p.name.slice(0, 1)) + '</div>'
        + '<div class="seat-name">' + esc(p.name) + (p.bot ? '🤖' : '') + '</div>'
        + '<div class="seat-meta">' + esc(meta) + '</div></div>';
    });
    $('seats').innerHTML = html;
  }
  function renderPlayarea() {
    var trick = st.trick || [];
    if (!trick.length) { $('playarea').innerHTML = '<div class="empty-trick">牌桌空着，等待首攻</div>'; return; }
    var html = '<div class="trick-slots">';
    trick.forEach(function (t) {
      var p = st.players[t.seat] || {};
      html += '<div class="trick-slot ' + (t.seat === st.leadSeat ? 'winner' : '') + '">'
        + '<div class="who">' + esc(t.name || seatName(p)) + (t.auto ? ' · 托管' : '') + '</div><div class="mini-cards">';
      t.cards.forEach(function (c) { html += miniCardHtml(c, st.trumpSuit); });
      html += '</div></div>';
    });
    $('playarea').innerHTML = html + '</div>';
  }
  // 牌保持可读尺寸，按可用宽度分成尽量少的行，保证每张牌露出足够辨认的宽度
  function layoutHand() {
    var el = $('hand'), wrap = el.parentNode;
    if (!st || !st.myCards || !st.myCards.length) {
      el.style.removeProperty('--card-step');
      el.innerHTML = '<div class="empty-trick">暂无手牌</div>';
      return;
    }
    var cards = sortHand(st.myCards, st.trumpSuit);
    var cs = window.getComputedStyle(el);
    var cardW = parseFloat(cs.getPropertyValue('--card-w')) || 46;
    var minStep = cardW * 0.56; // 46px 牌约露出 26px，足够看清点数与花色
    var pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    var avail = Math.max(160, (wrap.clientWidth || 360) - pad - 2);
    var rows = 1, step = cardW, per = cards.length;
    while (rows <= 4) {
      per = Math.ceil(cards.length / rows);
      step = Math.min(cardW, (avail - cardW) / (per - 1 || 1));
      if (step >= minStep || per <= 1) break;
      rows++;
    }
    step = Math.max(24, step);
    el.style.setProperty('--card-step', step.toFixed(1) + 'px');
    var html = '';
    for (var r = 0; r < rows; r++) {
      var row = cards.slice(r * per, (r + 1) * per);
      if (!row.length) break;
      html += '<div class="hand-row">';
      row.forEach(function (c) { html += cardHtml(c, st); });
      html += '</div>';
    }
    var pos = wrap.scrollLeft;
    el.innerHTML = html;
    wrap.scrollLeft = pos;
  }
  function renderHand() { layoutHand(); }
  function selectedCards() {
    return st.myCards.filter(function (c) { return selected[String(c.id)]; });
  }
  function clearSel() { selected = {}; renderHand(); renderActions(); }
  function chipsHtml(items, act, current, redFn) {
    var html = '<div class="chips">';
    items.forEach(function (it) {
      html += '<button class="chip-btn ' + (String(current) === String(it.value) ? 'on' : '')
        + (redFn && redFn(it) ? ' red' : '') + '" data-act="' + act + '" data-value="' + esc(it.value) + '">'
        + esc(it.label) + '</button>';
    });
    return html + '</div>';
  }
  function btn(act, label, cls, disabled) {
    return '<button class="btn ' + (cls || '') + '" data-act="' + act + '"' + (disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';
  }
  function dealerSeat() {
    var s = -1; st.players.forEach(function (p) { if (!p.empty && p.isDealer) s = p.seat; }); return s;
  }
  function proofKind(cards) {
    if (cards.length !== 2) return null;
    var a = cards[0], b = cards[1];
    if (a.suit === 'J' && b.suit === 'J' && a.rank === b.rank) return 'joker';
    if (a.rank === 2 && b.rank === 2 && a.suit === b.suit && a.suit !== 'J') return 'level';
    return null;
  }

  function renderActions() {
    var html = '', hint = '';
    var s = st.status;
    if (s === 'WAITING') {
      var me = st.players[st.mySeat] || {};
      hint = '座位可点击换座；房主可补机器人凑满 5 人，全员准备后开始';
      html += btn('ready', me.ready ? '取消准备' : '我准备好了', me.ready ? '' : 'btn-on');
      if (st.isHost) {
        html += btn('addBot', '补一个机器人', 'btn-ghost');
        html += btn('removeBot', '移除机器人', 'btn-ghost');
        html += btn('start', '开始游戏', 'btn-primary');
      }
      html += btn('leave', '返回大厅', 'btn-danger');
    } else if (s === 'DEALING') {
      var prog = (st.dealing && st.dealing.dealt) || 0;
      hint = '发牌 ' + prog + '/100 · 用手里的一张 2 抢亮主';
      var sel = selectedCards();
      if (st.declareSeat < 0) {
        var ok = sel.length === 1 && sel[0].rank === 2 && sel[0].suit !== 'J';
        html += btn('declare', '亮主（选一张 2）', 'btn-primary', !ok);
        html += btn('clear', '清空选择', 'btn-ghost');
      } else hint = '已有人亮主，发牌结束后进入反主';
    } else if (s === 'BIDDING') {
      var actor = st.trumpQueryIndex;
      if (actor === st.mySeat) {
        var sel2 = selectedCards(), kind = proofKind(sel2);
        hint = '轮到你反主：出示「一对同花色 2」或「一对大王/小王」，再选主花色';
        var suits = [];
        if (kind === 'level') suits.push({ value: sel2[0].suit, label: SUIT_SYMBOL[sel2[0].suit] + ' ' + SUIT_NAME[sel2[0].suit] });
        else if (kind === 'joker') ['S', 'H', 'C', 'D'].forEach(function (x) { suits.push({ value: x, label: SUIT_SYMBOL[x] }); });
        if (suits.length) {
          if (bidSuit === null || !suits.some(function (x) { return x.value === bidSuit; })) bidSuit = suits[0].value;
          html += chipsHtml(suits, 'bidSuit', bidSuit, function (x) { return x.value === 'H' || x.value === 'D'; });
        } else if (bidSuit !== null) bidSuit = null;
        html += btn('bid', '反主', 'btn-primary', !kind || !bidSuit);
        html += btn('bidpass', '不反主', 'btn-ghost');
        html += btn('clear', '清空选择', 'btn-ghost');
      } else hint = '等待 ' + esc(seatName(st.players[actor])) + ' 决定是否反主';
      if (dealerSeat() === st.mySeat) html += btn('biddone', '结束反主（庄家）', 'btn-ghost');
    } else if (s === 'DISCARDING_BOTTOM') {
      if (dealerSeat() === st.mySeat) {
        var n = selectedCards().length;
        hint = '你是庄家：从 28 张手牌里选 8 张扣为底牌（已选 ' + n + '/8）';
        html += btn('discard', '确认扣底 ' + n + '/8', 'btn-primary', n !== 8);
        html += btn('clear', '清空选择', 'btn-ghost');
      } else hint = '庄家正在扣底';
    } else if (s === 'CALLING_PARTNER') {
      if (dealerSeat() === st.mySeat) {
        var view = st.callableRanks || {};
        var suitKeys = Object.keys(view);
        if (!suitKeys.length) { hint = '没有可叫的朋友牌，请选择独打'; }
        else {
          if (suitKeys.indexOf(pSuit) < 0) { pSuit = suitKeys[0]; pRank = null; }
          var ranks = Object.keys(view[pSuit] || {});
          if (ranks.indexOf(pRank) < 0) pRank = ranks[0] || null;
          hint = '叫一张「别人手里」的牌，持有者成为隐藏队友（外置张数 2 时先打出者是朋友）';
          html += chipsHtml(suitKeys.map(function (x) { return { value: x, label: SUIT_SYMBOL[x] }; }), 'pSuit', pSuit,
            function (x) { return x.value === 'H' || x.value === 'D'; });
          html += chipsHtml(ranks.map(function (r) { return { value: r, label: r + '(' + view[pSuit][r] + '张)' }; }), 'pRank', pRank);
          html += btn('partner', '叫 ' + SUIT_SYMBOL[pSuit] + esc(pRank || '') + ' 为朋友', 'btn-primary', !pRank);
        }
        html += btn('solo', '独打 1v4', 'btn-ghost');
      } else hint = '庄家正在叫朋友牌';
    } else if (s === 'PLAYING' || s === 'ROUND_END') {
      if (st.currentTurn === st.mySeat) {
        hint = '轮到你出牌：选牌后点出牌；必须跟花色与结构，可用主牌毙牌';
        html += btn('play', '出牌', 'btn-primary');
        html += btn('hint', '提示', 'btn-ghost');
        html += btn('clear', '清空选择', 'btn-ghost');
      } else hint = '等待 ' + esc(seatName(st.players[st.currentTurn])) + ' 出牌';
    } else if (s === 'GAME_OVER') {
      hint = '本局结束';
      html += btn('result', '查看结算', 'btn-ghost');
      if (st.isHost) html += btn('restart', '再来一局', 'btn-primary');
      html += btn('leave', '返回大厅', 'btn-danger');
    }
    $('actionbar').innerHTML = '<div class="action-hint">' + hint + '</div><div class="action-row">' + html + '</div>';
  }
  function renderStatus() {
    var s = st.status, txt = '';
    var names = { WAITING: '等待开局', DEALING: '发牌 / 抢亮主', BIDDING: '反主', DISCARDING_BOTTOM: '庄家扣底',
      CALLING_PARTNER: '叫朋友牌', PLAYING: '出牌', ROUND_END: '本墩结算', GAME_OVER: '本局结束' };
    txt = names[s] || s;
    if ((s === 'PLAYING' || s === 'ROUND_END') && st.turnDeadline) {
      var left = Math.max(0, Math.ceil((st.turnDeadline - (Date.now() + clockSkew)) / 1000));
      txt += ' · 回合剩余 ' + left + ' 秒';
    }
    if (st.status === 'DEALING' && st.declareSeat < 0 && st.dealing && st.dealing.dealt >= st.dealing.total)
      txt += ' · 亮主宽限期内';
    $('statusLine').textContent = txt;
  }

  // ---------------- 弹层 ----------------
  function openOverlay(html) { $('overlayCard').innerHTML = html; $('overlay').className = 'overlay'; overlayOpen = true; }
  function closeOverlay() { $('overlay').className = 'overlay hidden'; overlayOpen = false; }
  function trickHtml(trick, winner, points) {
    var html = '<h2>上一墩出牌</h2>';
    if (winner != null) html += '<div class="row"><span>赢家</span><b>' + esc(seatName(st.players[winner])) + '</b></div>'
      + '<div class="row"><span>本墩抓分</span><b>' + points + ' 分</b></div>';
    if (!trick || !trick.length) return html + '<div class="empty-hint">暂无记录</div>' + overlayBtns();
    trick.forEach(function (t) {
      html += '<div class="sub">' + esc(t.name) + (t.auto ? ' · 托管' : '') + '</div><div class="mini-cards">';
      t.cards.forEach(function (c) { html += miniCardHtml(c, st.trumpSuit); });
      html += '</div>';
    });
    return html + overlayBtns();
  }
  function overlayBtns() { return '<div class="overlay-btns"><button class="btn btn-ghost" data-act="closeOverlay">关闭</button></div>'; }
  function resultHtml() {
    var d = st.scoreDetail || {};
    var win = st.result === 'DEFENDER_WIN';
    var html = '<h2>' + (win ? '闲家胜 · 庄家降级' : '庄家方守住 · 继续坐庄') + '</h2>';
    html += '<div class="row"><span>闲家抓分</span><b>' + (d.defenderCaptured == null ? '-' : d.defenderCaptured) + '</b></div>';
    html += '<div class="row"><span>抠底</span><b>' + (d.bottomScore || 0) + ' 分 × ' + (d.bottomMultiplier || 1)
      + (d.bottomAwardedTo === 'DEFENDER' ? '（闲家翻倍）' : '（庄家保底）') + '</b></div>';
    html += '<div class="row"><span>闲家总分 / 庄家总分</span><b>' + (d.defenderTotal == null ? '-' : d.defenderTotal)
      + ' / ' + (d.attackerTotal == null ? '-' : d.attackerTotal) + '</b></div>';
    html += '<div class="sub">升级线：闲家 ≥ 80 分</div>';
    html += '<div class="sub">底牌牌面</div><div class="mini-cards">';
    (st.bottomCards || []).forEach(function (c) { html += miniCardHtml(c, st.trumpSuit); });
    html += '</div><div class="sub">各座位抓分</div>';
    st.players.forEach(function (p) {
      if (p.empty) return;
      html += '<div class="row"><span>' + esc(p.name) + (p.camp === 'DEALER' ? ' · 庄家' : (p.camp === 'PARTNER' ? ' · 队友' : '')) + '</span><b>' + p.score + ' 分</b></div>';
    });
    html += '<div class="overlay-btns">';
    if (st.isHost) html += '<button class="btn btn-primary" data-act="restart">再来一局</button>';
    html += '<button class="btn btn-ghost" data-act="closeOverlay">关闭</button></div>';
    return html;
  }

  // ---------------- 交互 ----------------
  document.addEventListener('click', function (ev) {
    var el = ev.target;
    while (el && el !== document.body && !el.getAttribute('data-act') && !el.getAttribute('data-card')) el = el.parentNode;
    if (!el || el === document.body) return;
    var cid = el.getAttribute('data-card');
    if (cid) {
      var k = String(cid);
      if (selected[k]) delete selected[k]; else selected[k] = true;
      renderHand(); renderActions();
      return;
    }
    var act = el.getAttribute('data-act');
    if (act === 'joinRoom') { sendMsg('join', { code: el.getAttribute('data-code') }); return; }
    if (act === 'closeOverlay') { closeOverlay(); return; }
    if (act === 'seat') {
      if (st && st.status === 'WAITING') { clearSel(); sendMsg('sit', { seat: Number(el.getAttribute('data-seat')) }); }
      return;
    }
    if (act === 'bidSuit') { bidSuit = el.getAttribute('data-value'); renderActions(); return; }
    if (act === 'pSuit') { pSuit = el.getAttribute('data-value'); pRank = null; renderActions(); return; }
    if (act === 'pRank') { pRank = el.getAttribute('data-value'); renderActions(); return; }
    if (act === 'clear') { clearSel(); return; }
    var ids = selectedCards().map(function (c) { return c.id; });
    switch (act) {
      case 'ready': sendMsg('ready'); break;
      case 'addBot': {
        if (!st) break;
        var empty = -1;
        st.players.forEach(function (p) { if (p.empty && empty < 0) empty = p.seat; });
        if (empty >= 0) sendMsg('bot', { seat: empty }); else toast('没有空座位了');
        break;
      }
      case 'removeBot': {
        if (!st) break;
        var bot = -1;
        st.players.forEach(function (p) { if (!p.empty && p.bot && bot < 0) bot = p.seat; });
        if (bot >= 0) sendMsg('kickbot', { seat: bot }); else toast('没有机器人');
        break;
      }
      case 'start': sendMsg('start'); break;
      case 'leave': sendMsg('leave'); st = null; closeOverlay(); showView('lobby'); break;
      case 'declare': sendMsg('declare', { cardIds: ids }); clearSel(); break;
      case 'bid': sendMsg('bid', { suit: bidSuit, cardIds: ids }); clearSel(); break;
      case 'bidpass': sendMsg('bidpass'); break;
      case 'biddone': sendMsg('biddone'); break;
      case 'discard': sendMsg('discard', { cardIds: ids }); clearSel(); break;
      case 'partner': sendMsg('partner', { suit: pSuit, rank: pRank }); break;
      case 'solo': sendMsg('solo'); break;
      case 'play': sendMsg('play', { cardIds: ids }); clearSel(); break;
      case 'hint': sendMsg('hint'); break;
      case 'restart': closeOverlay(); sendMsg('restart'); break;
      case 'result': openOverlay(resultHtml()); break;
      default: break;
    }
  });
  $('createBtn').addEventListener('click', function () {
    name = $('nameInput').value.trim().slice(0, 12) || '玩家';
    store('sf_name', name);
    sendMsg('create');
  });
  $('joinBtn').addEventListener('click', function () {
    name = $('nameInput').value.trim().slice(0, 12) || '玩家';
    store('sf_name', name);
    var code = $('codeInput').value.trim().toUpperCase();
    if (code.length !== 4) { toast('请输入 4 位房间号', true); return; }
    sendMsg('join', { code: code });
  });
  $('refreshBtn').addEventListener('click', function () { sendMsg('lobby'); });
  $('leaveBtn').addEventListener('click', function () { sendMsg('leave'); st = null; closeOverlay(); showView('lobby'); });
  $('lastTrickBtn').addEventListener('click', function () {
    if (st) openOverlay(trickHtml(st.lastTrick, st.lastTrickWinner, st.lastTrickScore));
  });
  $('overlay').addEventListener('click', function (ev) { if (ev.target === $('overlay')) closeOverlay(); });

  // iOS Safari 地址栏收缩会改变 innerHeight，用 --vh 兜底 100vh；视口变化时重算手牌
  function setVh() { document.documentElement.style.setProperty('--vh', (window.innerHeight * 0.01) + 'px'); }
  function onViewportChange() { setVh(); if (st) layoutHand(); }
  setVh(); window.addEventListener('resize', onViewportChange);
  window.addEventListener('orientationchange', function () { onViewportChange(); setTimeout(onViewportChange, 300); });
  if (window.visualViewport) window.visualViewport.addEventListener('resize', onViewportChange);
  setInterval(function () { if (st) renderStatus(); }, 1000);
  setInterval(function () { if (ws && ws.readyState === 1) sendMsg('ping'); }, 20000);

  $('nameInput').value = name;
  connect();
})();
