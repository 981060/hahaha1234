/* 联机版 · 主持人端（公共屏幕 / 主持人控制台）
 * - 主持人开房间生成二维码，玩家用自己手机扫码加入
 * - 夜晚：守卫 / 狼人 / 女巫 / 预言家 都在各自手机上行动，主持人端汇总结果
 * - 主持人可查看所有人身份，并给任意玩家「复活」「死亡」
 * - 「检测所有人状态 · 重开这一天」：核对每个人在线/身份/存活与行动状态，并把所有手机重新同步到「天亮了」重新走这一天流程
 */
'use strict';

/* ============================================================
 * 常量与状态
 * ============================================================ */
const ROOM_KEY = 'wwj-room';
const STORE_PREFIX = 'wwj-host-';
const MAX_SEATS = 14;
const MIN_PLAYERS = 4;

let room = sessionStorage.getItem(ROOM_KEY) || Net.newRoom();
sessionStorage.setItem(ROOM_KEY, room);

function freshG() {
  return {
    v: 2, room,
    started: false,
    cfg: { wolf: 3, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 0, idiot: 0, win: 'all' }, // win: 'all' 屠城 | 'side' 屠边
    players: [],               // { seat, name, token, peerId, connected, bot, role, alive, skillUsed, deadAt }
    round: 1,
    phase: 'lobby',            // lobby | night | day | over
    step: 'lobby',
    steps: [],
    night: null,
    vote: {}, voteStarted: false, voteDone: false, voteResult: null,
    potion: { antidote: true, poison: true },
    guardPrev: 0,
    pendingHunter: null, hunterDone: false, hunterShot: 0,
    acks: {},
    showRoles: true,
    autoVoice: true,
    volume: 0.9,
    winner: null,
  };
}
function loadG() {
  try {
    const raw = localStorage.getItem(STORE_PREFIX + room);
    if (!raw) return null;
    const g = JSON.parse(raw);
    if (!g || g.room !== room) return null;
    g.cfg = Object.assign({ wolf: 3, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 0, idiot: 0, win: 'all' }, g.cfg || {});
    g.players = (g.players || []).map((p) => ({ ...p, connected: false, peerId: null }));
    return g;
  } catch (e) { return null; }
}
let G = loadG() || freshG();
function saveG() { try { localStorage.setItem(STORE_PREFIX + room, JSON.stringify(G)); } catch (e) {} }
function randomToken() {
  const a = new Uint8Array(8);
  if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a); else for (let i = 0; i < 8; i++) a[i] = (Math.random() * 256) | 0;
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

/* ============================================================
 * 小工具
 * ============================================================ */
const pBySeat = (seat) => G.players.find((p) => p.seat === Number(seat)) || null;
const alivePlayers = () => G.players.filter((p) => p.alive);
const hasRole = (role) => G.players.some((p) => p.role === role);
const hasAlive = (role) => G.players.some((p) => p.role === role && p.alive);
const GODS = ['seer', 'witch', 'hunter', 'guard', 'idiot'];
const seatLabel = (seat) => { const p = pBySeat(seat); return p ? `${p.seat} 号 ${p.name}` : `${seat} 号`; };
const connectedCount = () => G.players.filter((p) => p.connected).length;

/* ============================================================
 * 联机层
 * ============================================================ */
let hostNet = null;
const netPeers = new Map(); // peerId -> seat（便于发消息）

function initNet() {
  hostNet = Net.createHost({
    room,
    onStatus(ok) { updateNetBadge(ok); },
    onRoomChange(newRoom) {
      room = newRoom; sessionStorage.setItem(ROOM_KEY, room); G.room = room; saveG(); render();
    },
    onPeerOpen() { /* 等玩家发 join */ },
    onPeerClose(id) {
      const p = G.players.find((x) => x.peerId === id);
      if (p) { p.connected = false; p.peerId = null; saveG(); updateAll(); }
    },
    onMessage(id, msg) { handleMessage(id, msg); },
  });
}

function updateNetBadge(ok) {
  const el = $('#netBadge');
  if (el) {
    el.classList.toggle('ready', ok !== false);
    el.textContent = ok === false ? '○ 配对服务连接中…' : '● 已可加入';
  }
}

function sendToPlayer(p, msg) { if (p && p.peerId && hostNet) hostNet.send(p.peerId, msg); }

function handleMessage(peerId, msg) {
  if (!msg || !msg.t) return;
  if (msg.t === 'ping') {
    // 回复心跳，让玩家的连接保持在线（不回的话玩家会误判掉线而重连）
    if (hostNet) hostNet.send(peerId, { t: 'pong' });
    const pp = G.players.find((x) => x.peerId === peerId);
    if (pp) { if (!pp.connected) { pp.connected = true; saveG(); updateAll(); } }
    else if (G.players.some((x) => !x.bot && !x.peerId)) {
      // 主持人页面刷新过 / 丢失了对应关系：让玩家重新报一次身份（带 token 回到原座位）
      if (hostNet) hostNet.send(peerId, { t: 'rehello' });
    }
    return;
  }
  if (msg.t === 'join') return onJoin(peerId, msg);
  if (msg.t === 'act') {
    const p = G.players.find((x) => x.peerId === peerId);
    if (!p || p.bot) return;
    if (!p.connected) { p.connected = true; saveG(); updateAll(); }
    handleAct(p, msg);
  }
}

function onJoin(peerId, msg) {
  const name = String(msg.name || '').trim().slice(0, 10) || '玩家';
  const token = String(msg.token || '');
  let p = token ? G.players.find((x) => x.token === token && !x.bot) : null;

  if (!p) {
    if (G.started) { hostNet.send(peerId, { t: 'deny', reason: 'started' }); return; }
    if (G.players.length >= MAX_SEATS) { hostNet.send(peerId, { t: 'deny', reason: 'full' }); return; }
    p = {
      seat: G.players.length + 1, name, token: token || randomToken(), peerId, connected: true,
      bot: false, role: null, alive: true, skillUsed: false, deadAt: null,
    };
    G.players.push(p);
  } else {
    p.peerId = peerId;
    p.connected = true;
    if (!G.started) p.name = name;
  }
  saveG();
  hostNet.send(peerId, { t: 'joined', seat: p.seat, token: p.token, room: G.room, started: G.started });
  if (!G.started) render(); else { updateAll(); }
  broadcast();
}

/* ============================================================
 * 视角（每名玩家只收到自己该看的）
 * ============================================================ */
function promptFor(p) {
  if (G.phase === 'over') return { type: 'over', winner: G.winner };
  if (!G.started) return { type: 'lobby' };

  const n = G.night || {};
  const close = (text, sub) => ({ type: 'close', text, sub: sub || '请闭眼，不要出声，等待法官指示' });
  const targets = (filter) => G.players.filter((x) => x.alive && filter(x)).map((x) => ({ seat: x.seat, name: x.name }));
  const myChosen = (votes) => (votes && votes[p.seat]) || 0;

  switch (G.step) {
    case 'night_start':
      return close('天黑请闭眼');

    case 'guard': {
      if (p.role === 'guard' && p.alive) {
        if (G.night.guardTarget) {
          return { type: 'result', icon: '🛡️', title: '已守护', lines: [`你今晚守护了 ${seatLabel(G.night.guardTarget)}`], ack: false };
        }
        return {
          type: 'pick', kind: 'guard', icon: '🛡️', title: '守卫请睁眼',
          hint: '选择今晚要守护的玩家（不能连续两晚守同一人，可以守自己）',
          targets: targets((x) => x.seat !== G.guardPrev), chosen: 0, confirm: '确认守护',
        };
      }
      return close('请闭眼');
    }

    case 'wolf': {
      if (isWolfRole(p.role) && p.alive) {
        const mates = G.players.filter((x) => isWolfRole(x.role)).map((x) => ({
          seat: x.seat, name: x.name, alive: x.alive, chosen: !!(n.wolfVotes && n.wolfVotes[x.seat]),
          role: x.role === 'whitewolf' ? 'whitewolf' : 'wolf',
        }));
        const my = myChosen(n.wolfVotes);
        if (my) {
          return { type: 'result', icon: '🐺', title: '已选择目标', lines: [`你选择了击杀 ${seatLabel(my)}`, '等待其他狼人…'], ack: false, mates };
        }
        return {
          type: 'pick', kind: 'wolf', icon: p.role === 'whitewolf' ? '👑' : '🐺', title: '狼人请睁眼',
          hint: '和队友选同一个目标；意见不同时按多数票，平票随机',
          targets: targets((x) => !isWolfRole(x.role)), chosen: 0, confirm: '确认击杀', mates,
        };
      }
      return close('请闭眼');
    }

    case 'witch': {
      if (p.role === 'witch' && p.alive) {
        if (n.witchAct) {
          const lines = n.witchAct === 'save' ? [`你使用了解药，救回了 ${seatLabel(n.wolfTarget)}`]
            : n.witchAct === 'poison' ? [`你使用了毒药，毒杀 ${seatLabel(n.witchPoison)}`]
              : ['今晚没有使用药水'];
          return { type: 'result', icon: '🧪', title: '女巫行动完成', lines, ack: false };
        }
        // 只有还有解药时才在女巫手机上显示死者号数（没解药只能毒或不用）
        const hasAntidote = !!G.potion.antidote;
        const killedSeat = n.wolfTarget || 0;
        const showKilled = hasAntidote ? killedSeat : 0;
        return {
          type: 'witch', icon: '🧪', title: '女巫请睁眼',
          killed: showKilled, killedName: showKilled ? seatLabel(showKilled) : '',
          noAntidote: !hasAntidote,
          canSave: hasAntidote && !!killedSeat, canPoison: !!G.potion.poison,
          targets: targets((x) => x.seat !== p.seat),
        };
      }
      return close('请闭眼');
    }

    case 'seer': {
      if (p.role === 'seer' && p.alive) {
        if (n.seerCheck) {
          return {
            type: 'result', icon: '🔮', title: '查验结果',
            lines: [`${seatLabel(n.seerCheck.target)} 是 ${n.seerCheck.isWolf ? '狼人 🐺' : '好人 👤'}`],
            ack: true, acked: !!G.acks[p.seat],
          };
        }
        return {
          type: 'pick', kind: 'seer', icon: '🔮', title: '预言家请睁眼',
          hint: '选择一名玩家查验身份（结果只有你能看到，记在心里）',
          targets: targets((x) => x.seat !== p.seat), chosen: 0, confirm: '确认查验',
        };
      }
      return close('请闭眼');
    }

    case 'dawn': {
      // 猎人死在天亮：直接在他自己的手机上弹出选择（不用等主持人再点下一步）
      const hp = hunterPromptFor(p);
      if (hp) return hp;
      const deaths = dawnDeaths();
      return { type: 'dawn', title: '天亮了', deaths, peace: deaths.length === 0 };
    }

    case 'hunter': {
      if (G.hunterDone) {
        return {
          type: 'result', icon: '🏹', title: '猎人行动',
          lines: [G.hunterShot ? `猎人带走了 ${seatLabel(G.hunterShot)}` : '猎人放弃开枪'], ack: false,
        };
      }
      const hp = hunterPromptFor(p);
      if (hp) return hp;
      return { type: 'wait', text: '等待猎人行动…' };
    }

    case 'speech': {
      const deaths = dawnDeaths();
      return { type: 'day', title: '白天发言', deaths, text: '请按顺序发言，听完大家的发言' };
    }

    case 'vote': {
      if (G.voteDone && G.voteResult) {
        const r = G.voteResult;
        const lines = r.tie || !r.exiled
          ? ['平票 / 无人得票，本轮无人被放逐']
          : [`${seatLabel(r.exiled)} 被放逐出局`];
        return { type: 'result', icon: '⚖️', title: '投票结果', lines, ack: false };
      }
      if (!p.alive) return { type: 'wait', text: '你已出局，等待投票结果…' };
      return {
        type: 'pick', kind: 'vote', icon: '⚖️', title: '投票放逐',
        hint: '选择你要放逐的玩家（不能投自己，不能改票）',
        targets: targets((x) => x.seat !== p.seat), chosen: myChosen(G.vote), confirm: '确认投票',
      };
    }

    default:
      return { type: 'wait', text: '等待中…' };
  }
}

function hunterPromptFor(p) {
  if (G.hunterDone || !G.pendingHunter) return null;
  if (G.pendingHunter.seat !== p.seat) return null;
  const h = pBySeat(p.seat);
  if (!h || h.role !== 'hunter') return null;
  return {
    type: 'hunter', icon: '🏹', title: '你已出局（猎人）',
    text: '你是猎人，可以开枪带走一名玩家，或放弃开枪。',
    targets: G.players.filter((x) => x.alive && x.seat !== p.seat).map((x) => ({ seat: x.seat, name: x.name })),
  };
}

function canWhitewolfExplode(p) {
  return G.phase === 'day' && ['dawn', 'speech', 'vote'].includes(G.step)
    && p.role === 'whitewolf' && p.alive && !p.skillUsed;
}

function viewFor(p) {
  const v = {
    room: G.room, started: G.started, phase: G.phase, step: G.step, round: G.round,
    you: { seat: p.seat, name: p.name, role: p.role, alive: p.alive },
    players: G.players.map((x) => ({ seat: x.seat, name: x.name, alive: x.alive, connected: x.connected })),
    prompt: promptFor(p),
    winner: G.winner || null,
  };
  // 白狼王：白天任何时候可以翻牌自爆并带走一名玩家
  if (canWhitewolfExplode(p)) {
    v.explode = {
      avail: true,
      targets: G.players.filter((x) => x.alive && x.seat !== p.seat).map((x) => ({ seat: x.seat, name: x.name })),
    };
  }
  return { t: 'view', v };
}

function broadcast() {
  for (const p of G.players) {
    if (p.bot || !p.peerId) continue;
    sendToPlayer(p, viewFor(p));
  }
  runBots();
}

/* ============================================================
 * 流程
 * ============================================================ */
function dawnDeaths() {
  return G.players
    .filter((p) => !p.alive && p.deadAt && p.deadAt.reason === 'night' && p.deadAt.round === G.round)
    .map((p) => ({ seat: p.seat, name: p.name }));
}

function kill(seat, reason) {
  const p = pBySeat(seat);
  if (!p || !p.alive) return;
  p.alive = false;
  p.deadAt = { round: G.round, phase: G.phase, reason };
}

function checkWinner() {
  if (G.winner) return G.winner;
  const alive = G.players.filter((p) => p.alive && p.role);
  const wolves = alive.filter((p) => isWolfRole(p.role)).length;
  const good = alive.length - wolves;
  const gods = alive.filter((p) => GODS.includes(p.role)).length;
  const vills = alive.filter((p) => p.role === 'villager').length;
  let w = null;
  if (wolves === 0) w = 'good';
  else if (wolves >= good) w = 'wolf';
  else if (G.cfg.win === 'side') {
    const godsInGame = G.players.some((p) => GODS.includes(p.role));
    const villsInGame = G.players.some((p) => p.role === 'villager');
    if ((godsInGame && gods === 0) || (villsInGame && vills === 0)) w = 'wolf';
  }
  if (w) G.winner = w;
  return w;
}

function enterOver() {
  G.phase = 'over';
  G.step = 'over';
  G.steps = [];
  saveG();
  if (G.autoVoice) Sound.play('end');
  updateAll();
  broadcast();
}

/* 主持人统一入口：状态改完后调用 */
function afterChange() {
  saveG();
  if (G.winner && G.phase !== 'over') { enterOver(); return; }
  updateAll();
  broadcast();
}

function finalizeWolf() {
  if (!G.night || G.night.wolfDone) return;
  G.night.wolfDone = true;
  const votes = Object.values(G.night.wolfVotes || {});
  if (!votes.length) { G.night.wolfTarget = 0; return; }
  const count = {};
  votes.forEach((t) => { count[t] = (count[t] || 0) + 1; });
  const max = Math.max(...Object.values(count));
  const top = Object.keys(count).filter((t) => count[t] === max).map(Number);
  G.night.wolfTarget = top[Math.floor(Math.random() * top.length)];
  G.night.wolfTie = top.length > 1;
}

function resolveNight() {
  finalizeWolf();
  const n = G.night;
  const killed = n.wolfTarget || 0;
  const guarded = n.guardTarget || 0;
  const guardedHit = !!(killed && guarded === killed);
  const saved = !!(n.witchAct === 'save' && killed && G.potion.antidote);
  if (saved) G.potion.antidote = false;
  const sameGuardSave = guardedHit && saved; // 同守同救：守卫守护 + 女巫解药同一个人 → 两个效果同时失效，依旧死亡
  const deaths = [];
  if (killed && !(guardedHit || saved)) deaths.push(killed);
  if (sameGuardSave) deaths.push(killed);
  let witchBacklash = 0;
  if (n.witchAct === 'poison' && n.witchPoison) {
    G.potion.poison = false;
    if (guarded && guarded === n.witchPoison) {
      // 毒药毒中守卫守护的人：守卫挡下毒药（被毒者不死），女巫被反噬死亡
      const w = G.players.find((p) => p.role === 'witch' && p.alive && p.seat !== n.witchPoison);
      if (w) {
        if (!deaths.includes(w.seat)) deaths.push(w.seat);
        witchBacklash = w.seat;
      }
    } else if (!deaths.includes(n.witchPoison)) {
      deaths.push(n.witchPoison);
    }
  }
  G.guardPrev = guarded || 0;
  n.deaths = deaths;
  n.saved = saved && !sameGuardSave;
  n.guardedHit = guardedHit && !sameGuardSave;
  n.sameGuardSave = sameGuardSave;
  n.witchBacklash = witchBacklash;
  deaths.forEach((seat) => { kill(seat, 'night'); });
  // 标记出局原因（用于播报“是否发动技能”与被毒猎人不能开枪）
  if (n.witchAct === 'poison' && n.witchPoison) {
    const tp = pBySeat(n.witchPoison);
    if (tp && !tp.alive) tp.deadAt.reason = 'poison';
  }
  if (witchBacklash) { const wb = pBySeat(witchBacklash); if (wb && !wb.alive) wb.deadAt.reason = 'backlash'; }
  n.poisonBlocked = !!(n.witchAct === 'poison' && n.witchPoison && guarded && guarded === n.witchPoison);
  const h = G.players.find((p) => p.role === 'hunter' && deaths.includes(p.seat) && p.seat !== n.witchPoison && !p.skillUsed);
  G.pendingHunter = h ? { seat: h.seat, source: 'dawn' } : null;
  if (!G.pendingHunter) checkWinner(); // 猎人还需开枪时，等开完枪再结算胜负
}

function enterNight(increment, extraBefore) {
  if (increment) G.round++;
  G.phase = 'night';
  G.pendingHunter = null; G.hunterDone = false; G.hunterShot = 0;
  G.vote = {}; G.voteStarted = false; G.voteDone = false; G.voteResult = null;
  G.night = {
    guardTarget: 0, guardDone: false, wolfVotes: {}, wolfDone: false, wolfTarget: 0, wolfTie: false,
    witchAct: null, witchPoison: 0, seerCheck: null, deaths: [], saved: false, guardedHit: false,
    sameGuardSave: false, witchBacklash: 0,
  };
  G.acks = {};
  const steps = ['night_start'];
  if (hasAlive('guard')) steps.push('guard');
  if (G.players.some((p) => isWolfRole(p.role) && p.alive)) steps.push('wolf');
  if (hasAlive('witch')) steps.push('witch');
  if (hasAlive('seer')) steps.push('seer');
  G.steps = steps;
  G.step = '';
  enterStep('night_start', extraBefore);
}

function enterDay() {
  G.phase = 'day';
  resolveNight();
  if (G.winner) { enterOver(); return; }
  G.steps = ['dawn'];
  if (G.pendingHunter) G.steps.push('hunter');
  G.steps.push('speech', 'vote');
  G.vote = {}; G.voteStarted = false; G.voteDone = false; G.voteResult = null;
  G.hunterDone = false; G.hunterShot = 0;
  enterStep('dawn');
}
const STEP_VOICE = {
  night_start: 'night_start', guard: 'guard', wolf: 'wolf', witch: 'witch', seer: 'seer',
  dawn: 'day', hunter: 'hunter_die', speech: 'speech', vote: 'vote', over: 'end',
};

/* 离开某一步时的“请闭眼”语音 */
function closeVoicesOf(step) {
  switch (step) {
    case 'guard': return ['guard_close'];
    case 'wolf': return ['wolf_close'];
    case 'witch': return ['witch_close'];
    case 'seer': return ['seer_close'];
    case 'hunter': return ['hunter_close'];
    default: return [];
  }
}
/* 进入某一步时的“请睁眼”语音（女巫拆成：女巫请睁眼 + 昨夜他死了…） */
function openVoicesOf(step) {
  switch (step) {
    case 'night_start': return ['night_start'];
    case 'guard': return ['guard'];
    case 'wolf': return ['wolf'];
    case 'witch': return ['witch_open', 'witch_die'];
    case 'seer': return ['seer'];
    case 'dawn': return ['day'];
    case 'hunter': return ['hunter_die'];
    case 'speech': return ['speech'];
    case 'vote': return ['vote'];
    case 'over': return ['end'];
    default: return [];
  }
}

function enterStep(step, extraBefore) {
  const prev = G.step;
  if (prev === 'wolf' && step !== 'wolf') finalizeWolf();
  G.step = step;
  G.acks = {};
  if (step === 'hunter') { G.hunterDone = false; G.hunterShot = 0; }
  if (step === 'speech') G.pendingHunter = null;
  if (step === 'vote' && !G.voteStarted) { G.vote = {}; G.voteStarted = true; G.voteDone = false; G.voteResult = null; }
  saveG();
  updateAll();
  broadcast();
  // 自动播报：上一步的“请闭眼” → 本步的“请睁眼”
  if (G.autoVoice) {
    const seq = [];
    if (prev && prev !== step) seq.push(...closeVoicesOf(prev));
    if (extraBefore) seq.push(...extraBefore);
    seq.push(...openVoicesOf(step));
    if (seq.length) Sound.play(seq);
  }
}

function nextStepTitle() {
  const i = G.steps.indexOf(G.step);
  if (i < G.steps.length - 1) return '下一步：' + stepInfo(G.steps[i + 1]).title;
  if (G.phase === 'night') return '天亮了 · 进入第 ' + G.round + ' 天';
  return '进入第 ' + (G.round + 1) + ' 夜';
}

function hostNext() {
  if (G.phase === 'over') return;
  const i = G.steps.indexOf(G.step);
  // 猎人在天亮时已经在自己手机上选完了 → 直接跳过 hunter 步骤
  let next = null;
  for (let k = i + 1; k < G.steps.length; k++) {
    const s = G.steps[k];
    if (s === 'hunter' && G.hunterDone) continue;
    next = s; break;
  }
  if (next) { enterStep(next); return; }
  if (G.phase === 'night') enterDay();
  else enterNight(true);
}

function tallyVote() {
  if (G.voteDone || G.phase !== 'day') return;
  const votes = G.vote || {};
  const count = {};
  Object.values(votes).forEach((t) => { count[t] = (count[t] || 0) + 1; });
  const seats = Object.keys(count).map(Number);
  let max = 0, top = [];
  seats.forEach((s) => {
    if (count[s] > max) { max = count[s]; top = [s]; }
    else if (count[s] === max) top.push(s);
  });
  const exiled = top.length === 1 ? top[0] : 0;
  G.voteDone = true;
  G.voteResult = { count, top, tie: top.length !== 1, exiled };
  if (exiled) {
    const ex = pBySeat(exiled);
    kill(exiled, 'vote');
    if (ex && ex.role === 'hunter' && !ex.skillUsed) {
      G.pendingHunter = { seat: ex.seat, source: 'vote' };
      const vi = G.steps.indexOf('vote');
      if (vi >= 0 && G.steps[vi + 1] !== 'hunter') G.steps.splice(vi + 1, 0, 'hunter');
    }
    checkWinner();
  }
  if (!G.winner) Sound.play('vote_end');
  afterChange();
}

/* ---------- 白狼王自爆 ---------- */
function dayWhitewolf() {
  if (G.phase !== 'day' || !['dawn', 'speech', 'vote'].includes(G.step)) return null;
  return G.players.find((p) => p.role === 'whitewolf' && p.alive && !p.skillUsed) || null;
}

function doExplode(wwSeat, target) {
  const ww = pBySeat(wwSeat);
  const tv = pBySeat(target);
  if (!ww || !ww.alive || !tv || !tv.alive || target === wwSeat) return;
  ww.skillUsed = true;
  kill(wwSeat, 'explode');
  kill(target, 'explode');
  checkWinner();
  saveG();
  if (G.winner) { afterChange(); toast(`白狼王 ${wwSeat} 号自爆，带走了 ${target} 号`); return; }
  // 自爆 → 立即进入黑夜（跳过今天剩下的流程），先报“白狼王自爆，带走了 X 号”
  enterNight(true, ['explode', 'num_' + target]);
  toast(`白狼王 ${wwSeat} 号自爆，带走了 ${target} 号，直接进入黑夜`);
}

/* ---------- 玩家行动 ---------- */
function handleAct(p, msg) {
  const kind = msg.kind, target = Number(msg.target) || 0;
  const n = G.night;
  const isAlive = (seat) => { const x = pBySeat(seat); return !!(x && x.alive); };
  let changed = false;

  switch (kind) {
    case 'guard': {
      if (G.step !== 'guard' || p.role !== 'guard' || !p.alive || n.guardTarget) return;
      if (!isAlive(target) || target === G.guardPrev) return;
      n.guardTarget = target; changed = true; break;
    }
    case 'wolf': {
      if (G.step !== 'wolf' || !isWolfRole(p.role) || !p.alive || n.wolfVotes[p.seat]) return;
      const t = pBySeat(target);
      if (!t || !t.alive || isWolfRole(t.role)) return;
      n.wolfVotes[p.seat] = target; changed = true; break;
    }
    case 'save': {
      if (G.step !== 'witch' || p.role !== 'witch' || !p.alive || n.witchAct) return;
      if (!G.potion.antidote || !n.wolfTarget) return;
      n.witchAct = 'save'; changed = true; break;
    }
    case 'poison': {
      if (G.step !== 'witch' || p.role !== 'witch' || !p.alive || n.witchAct) return;
      if (!G.potion.poison || !isAlive(target) || target === p.seat) return;
      n.witchAct = 'poison'; n.witchPoison = target; changed = true; break;
    }
    case 'witch_none': {
      if (G.step !== 'witch' || p.role !== 'witch' || !p.alive || n.witchAct) return;
      n.witchAct = 'none'; changed = true; break;
    }
    case 'seer': {
      if (G.step !== 'seer' || p.role !== 'seer' || !p.alive || n.seerCheck) return;
      if (!isAlive(target) || target === p.seat) return;
      n.seerCheck = { target, isWolf: isWolfRole(pBySeat(target).role) }; changed = true; break;
    }
    case 'ack': {
      if (G.step !== 'seer' || p.role !== 'seer') return;
      G.acks[p.seat] = true; changed = true; break;
    }
    case 'vote': {
      if (G.step !== 'vote' || G.voteDone || !p.alive || G.vote[p.seat]) return;
      if (!isAlive(target) || target === p.seat) return;
      G.vote[p.seat] = target; changed = true; break;
    }
    case 'shoot': {
      if (!['hunter', 'dawn'].includes(G.step) || G.hunterDone) return;
      if (!G.pendingHunter || G.pendingHunter.seat !== p.seat) return;
      if (target && (!isAlive(target) || target === p.seat)) return;
      G.hunterDone = true;
      G.hunterShot = target || 0;
      p.skillUsed = true;
      if (target) {
        kill(target, 'hunter');
      }
      checkWinner();
      changed = true; break;
    }
    case 'explode': {
      // 白狼王白天自爆并带走一名玩家
      if (!canWhitewolfExplode(p)) return;
      if (!isAlive(target) || target === p.seat) return;
      doExplode(p.seat, target);
      return;
    }
    default: return;
  }
  if (!changed) return;
  afterChange();
}

/* ============================================================
 * 电脑玩家（没有手机的测试 / 补位用，自动行动）
 * ============================================================ */
const botTimers = new Map();
function runBots() {
  for (const p of G.players) {
    if (!p.bot) continue;
    if (botTimers.has(p.seat)) continue;
    const pr = promptFor(p);
    if (!pr || !['pick', 'witch', 'hunter', 'result'].includes(pr.type)) continue;
    if (pr.type === 'result' && !(pr.ack && !pr.acked)) continue;
    if (pr.type === 'pick' && pr.chosen) continue;
    const delay = 700 + Math.random() * 900;
    botTimers.set(p.seat, setTimeout(() => {
      botTimers.delete(p.seat);
      const cur = promptFor(p);
      const rnd = (arr) => arr[Math.floor(Math.random() * arr.length)];
      if (!cur) return;
      if (cur.type === 'pick' && !cur.chosen && cur.targets.length) handleAct(p, { t: 'act', kind: cur.kind, target: rnd(cur.targets).seat });
      else if (cur.type === 'result' && cur.ack && !cur.acked) handleAct(p, { t: 'act', kind: 'ack' });
      else if (cur.type === 'witch') {
        if (cur.canSave && Math.random() < 0.65) handleAct(p, { t: 'act', kind: 'save' });
        else if (cur.canPoison && Math.random() < 0.4 && cur.targets.length) handleAct(p, { t: 'act', kind: 'poison', target: rnd(cur.targets).seat });
        else handleAct(p, { t: 'act', kind: 'witch_none' });
      } else if (cur.type === 'hunter' && cur.targets.length) {
        if (Math.random() < 0.75) handleAct(p, { t: 'act', kind: 'shoot', target: rnd(cur.targets).seat });
        else handleAct(p, { t: 'act', kind: 'shoot', target: 0 });
      }
    }, delay));
  }
}

/* ============================================================
 * 开局 / 角色分配
 * ============================================================ */
function cfgCounts() {
  const c = G.cfg;
  const specials = c.seer + c.witch + c.hunter + c.guard + c.idiot;
  const wolves = (c.wolf || 0) + (c.whitewolf || 0);
  return { specials, villagers: G.players.length - wolves - specials };
}

function startGame() {
  const { villagers } = cfgCounts();
  if (G.players.length < MIN_PLAYERS) { toast('至少需要 ' + MIN_PLAYERS + ' 名玩家'); return; }
  if (G.cfg.wolf < 1) { toast('至少需要 1 只狼'); return; }
  if (villagers < 0) { toast('角色数超过玩家数，请减少狼人或神职'); return; }
  const roles = [];
  CONFIG_ROLES.forEach((r) => { for (let i = 0; i < G.cfg[r.key]; i++) roles.push(r.key); });
  for (let i = 0; i < villagers; i++) roles.push('villager');
  shuffle(roles);
  G.players.forEach((p, i) => { p.role = roles[i]; p.alive = true; p.skillUsed = false; p.deadAt = null; });
  G.started = true;
  G.round = 1;
  G.potion = { antidote: true, poison: true };
  G.guardPrev = 0;
  G.winner = null;
  G.pendingHunter = null; G.hunterDone = false; G.hunterShot = 0;
  G.acks = {};
  saveG();
  render();
  enterNight(false);
  toast('已发牌：身份已发送到各自手机');
}

function restartDayFlow() {
  closeModal();
  G.winner = null;
  G.phase = 'day';
  G.pendingHunter = null; G.hunterDone = false; G.hunterShot = 0;
  G.vote = {}; G.voteStarted = false; G.voteDone = false; G.voteResult = null;
  G.acks = {};
  G.steps = ['dawn', 'speech', 'vote'];
  G.step = '';
  saveG();
  enterStep('dawn');
  toast('已重新同步所有人，回到第 ' + G.round + ' 天「天亮了」');
}

function backToLobby() {
  closeModal();
  const keep = G.players;          // 保留所有玩家（包括电脑玩家），只清空身份与进度
  const autoVoice = G.autoVoice, volume = G.volume, cfg = G.cfg;
  G = freshG();
  G.room = room;
  G.cfg = cfg; G.autoVoice = autoVoice; G.volume = volume;
  G.players = keep;
  G.players.forEach((p, i) => { p.seat = i + 1; p.role = null; p.alive = true; p.skillUsed = false; p.deadAt = null; });
  saveG();
  render();
  broadcast();
}

/* ============================================================
 * 界面：顶部状态 / 座位 / 名单 / 流程 / 语音
 * ============================================================ */
function render() {
  if (!G.started) renderLobby(); else renderConsole();
  updateNetBadge(true);
}

function joinUrl() {
  const base = location.href.replace(/[?#].*$/, '').replace(/[^/]*$/, '');
  return base + 'player.html?r=' + G.room;
}

function qrSvg(text) {
  try {
    const q = qrcode(0, 'M');
    q.addData(text);
    q.make();
    return q.createSvgTag({ cellSize: 5, margin: 1, scalable: true });
  } catch (e) { return ''; }
}

/* ---------- 大厅 ---------- */
function renderLobby() {
  const { villagers: rawVillagers } = cfgCounts();
  const villagers = Math.max(0, rawVillagers);
  const villagersBad = rawVillagers < 0 && G.players.length > 0;
  const isFile = location.protocol === 'file:';
  const url = joinUrl();
  const canStart = G.players.length >= MIN_PLAYERS && G.cfg.wolf >= 1 && rawVillagers >= 0;

  $('#app').innerHTML = `
  <section class="setup lobby">
    <div class="hero">
      <h1>狼人杀 · 联机版</h1>
      <p class="hint">手机扫码加入，夜晚各自在手机上行动；主持人在这一屏看全局、控流程、播语音。</p>
    </div>

    <div class="card invite-card">
      <div class="card-title"><h2>扫码加入</h2><span class="hint">房号 <b class="room-code">${G.room}</b></span></div>
      <div class="qr" id="qrBox">${isFile ? '<p class="warn">当前是本地文件打开，无法生成可用链接。<br>请用 http(s) 打开（GitHub Pages 或本地服务器）。</p>' : qrSvg(url)}</div>
      <div class="join-url">${esc(url)}</div>
      <div class="lobby-actions">
        <button class="btn ghost" data-act="copy-link">📋 复制链接</button>
        <button class="btn" data-act="add-bot" ${G.players.length >= MAX_SEATS ? 'disabled' : ''}>＋ 添加电脑玩家（没人时也能测试）</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title"><h2>玩家 <b>${G.players.length}</b> / ${MAX_SEATS}</h2><span class="hint">已连接 <b>${connectedCount()}</b></span></div>
      <ul class="players">
        ${G.players.map((p) => `
          <li class="${p.connected ? '' : 'off'}">
            <b class="p-seat">${p.seat}</b>
            <span class="p-name">${esc(p.name)}${p.bot ? ' <small>电脑</small>' : ''}</span>
            <i class="dot ${p.connected ? 'on' : ''}"></i>
            <button class="mini-btn" data-act="kick" data-seat="${p.seat}">移除</button>
          </li>`).join('') || '<li class="empty">还没有人加入… 让玩家扫上面的二维码</li>'}
      </ul>
      ${G.players.length < MIN_PLAYERS ? `<p class="hint">至少 ${MIN_PLAYERS} 人才能开始。</p>` : ''}
    </div>

    <div class="card">
      <div class="card-title"><h2>角色配置</h2><span class="hint">剩余名额自动补平民</span></div>
      <div class="cfg-list">
        ${CONFIG_ROLES.map((r) => {
          const v = G.cfg[r.key];
          const maxed = v >= r.max;
          const noRoom = r.key !== 'wolf' && r.key !== 'whitewolf' && rawVillagers <= 0;
          return `<div class="cfg-row">
            <span class="cfg-name">${ROLES[r.key].icon} ${r.label}</span>
            <div class="stepper">
              <button class="step-btn" data-act="cfg" data-role="${r.key}" data-delta="-1" ${v <= r.min ? 'disabled' : ''}>−</button>
              <b class="step-val">${v}</b>
              <button class="step-btn" data-act="cfg" data-role="${r.key}" data-delta="1" ${maxed || noRoom ? 'disabled' : ''}>+</button>
            </div>
          </div>`;
        }).join('')}
        <div class="cfg-row total">
          <span class="cfg-name">${ROLES.villager.icon} 平民</span>
          <b class="step-val ${villagersBad ? 'bad' : ''}">${villagers}</b>
        </div>
      </div>
      ${villagersBad ? '<p class="warn">角色总数超过玩家人数，请减少狼人或神职。</p>' : ''}
      <div class="cfg-row win-row">
        <span class="cfg-name">狼人胜利条件</span>
        <div class="seg">
          <button class="seg-btn ${G.cfg.win === 'all' ? 'on' : ''}" data-act="win" data-win="all">屠城（狼≥好人）</button>
          <button class="seg-btn ${G.cfg.win === 'side' ? 'on' : ''}" data-act="win" data-win="side">屠边（杀光神职或平民）</button>
        </div>
      </div>
    </div>

    <button class="main big" data-act="start-game" ${canStart ? '' : 'disabled'}>开始游戏 · 发牌到各自手机</button>
    <p class="hint tip-line">发牌后身份只显示在玩家自己的手机上；主持人页面可以查看所有人身份。</p>
  </section>`;
}

/* ---------- 主持人控制台 ---------- */
function renderConsole() {
  $('#app').innerHTML = `
  <section class="game">
    <div class="statusbar">
      <div class="status-main" id="statusMain"></div>
      <div class="top-actions">
        <button class="chip" data-act="open-status">🔄 检测状态 · 重开这一天</button>
        <button class="chip" data-act="new-game">重新开局</button>
      </div>
    </div>

    <div id="winBanner" class="win-banner" hidden></div>

    <div class="cols">
      <div class="col">
        <section class="card seats-card">
          <div class="card-title">
            <h2>身份总览 <small>主持人可见 · 存活 <b id="aliveCount"></b></small></h2>
            <button class="chip" id="toggleRoles" data-act="toggle-roles"></button>
          </div>
          <div id="seatGrid" class="seat-grid"></div>
          <div class="roster-title">玩家状态 <small>直接让玩家复活 / 死亡</small></div>
          <div id="roster" class="roster-list"></div>
        </section>

        <section class="card flow-card">
          <div class="card-title"><h2>流程控制</h2><span id="stepDots" class="dots"></span></div>
          <div id="flowBody"></div>
        </section>
      </div>

      <div class="col">
        <section class="card voice-card">
          <div class="card-title">
            <h2>法官专用语音</h2>
            <div class="voice-tools">
              <span id="voiceNow" class="voice-now"></span>
              <button class="chip" data-act="stop-voice">⏹ 停止</button>
            </div>
          </div>
          <div class="voice-opt">
            <label class="switch"><input type="checkbox" id="autoVoiceChk"> <span>随流程自动播报</span></label>
            <label class="vol">音量 <input type="range" id="volRange" min="0" max="100" step="5"></label>
          </div>
          <div id="voicePanel"></div>
        </section>
      </div>
    </div>
  </section>`;

  $('#autoVoiceChk').checked = !!G.autoVoice;
  $('#volRange').value = Math.round((G.volume ?? 0.9) * 100);
  $('#autoVoiceChk').addEventListener('change', (e) => { G.autoVoice = e.target.checked; saveG(); });
  $('#volRange').addEventListener('input', (e) => { G.volume = Number(e.target.value) / 100; Sound.setVolume(G.volume); saveG(); });
  Sound.setVolume(G.volume ?? 0.9);

  buildVoicePanel();
  updateAll();

  const ids = VOICES.filter((v) => v.g !== 'other').map((v) => v.id);
  for (let i = 1; i <= 18; i++) ids.push('num_' + i);
  setTimeout(() => Sound.preload(ids), 350);
}

function buildVoicePanel() {
  const groups = [['night', '夜 晚'], ['day', '白 天'], ['skill', '技 能'], ['other', '警长 / 通用']];
  $('#voicePanel').innerHTML = groups.map(([g, name]) => `
    <div class="voice-group">
      <div class="voice-group-name">${name}</div>
      <div class="voice-grid">
        ${VOICES.filter((v) => v.g === g).map((v) =>
          `<button class="voice" data-act="voice" data-id="${v.id}" title="${esc(v.full)}">${esc(v.label)}</button>`).join('')}
      </div>
    </div>`).join('');
}

function updateAll() {
  if (!G.started) return;
  updateStatus(); updateSeats(); updateRoster(); updateFlow(); updateWin();
}

function updateStatus() {
  const el = $('#statusMain'); if (!el) return;
  if (G.phase === 'over') {
    el.innerHTML = `<span class="pill day">🏁 游戏结束</span><span class="stage-name">房间 ${G.room} · 在线 ${connectedCount()}/${G.players.length}</span>`;
    return;
  }
  el.innerHTML = `
    <span class="pill ${G.phase}">${G.phase === 'night' ? '🌙 第 ' + G.round + ' 夜' : '☀️ 第 ' + G.round + ' 天'}</span>
    <span class="stage-name">${esc(stepInfo(G.step).title)} · 在线 ${connectedCount()}/${G.players.length}</span>`;
}

function updateSeats() {
  const grid = $('#seatGrid'); if (!grid) return;
  const alive = alivePlayers().length;
  const ac = $('#aliveCount'); if (ac) ac.textContent = alive + '/' + G.players.length;

  grid.innerHTML = G.players.map((p) => {
    const info = ROLES[p.role] || {};
    const cls = [info.evil ? 'evil' : 'good', (!info.evil && p.role && p.role !== 'villager') ? 'god' : '', p.alive ? '' : 'dead', (G.showRoles || !p.role) ? '' : 'masked'].join(' ').trim();
    const role = G.showRoles && p.role ? info.icon + ' ' + info.name : '？？？';
    return `<button class="seat ${cls}" data-act="seat" data-seat="${p.seat}">
      <span class="seat-n">${p.seat}</span>
      <span class="seat-name">${esc(p.name)}</span>
      <span class="seat-role">${role}</span>
      ${p.alive ? '' : '<span class="seat-dead">出局</span>'}
      ${p.connected || p.bot ? '' : '<span class="seat-off">离线</span>'}
    </button>`;
  }).join('');

  const tr = $('#toggleRoles');
  if (tr) tr.textContent = G.showRoles ? '🙈 隐藏全部身份' : '👁 显示全部身份';
}

function updateRoster() {
  const box = $('#roster'); if (!box) return;
  box.innerHTML = G.players.map((p) => {
    const info = ROLES[p.role] || {};
    return `<div class="roster-row ${p.alive ? '' : 'dead'}">
      <span class="rr-seat">${p.seat}</span>
      <span class="rr-name">${esc(p.name)}${p.bot ? '<small>电脑</small>' : ''}</span>
      <span class="rr-role">${p.role ? info.icon + ' ' + info.name : '—'}</span>
      <span class="rr-state"><i class="dot ${p.connected ? 'on' : ''}"></i>${p.alive ? '存活' : '出局'}</span>
      <span class="rr-btns">
        <button class="mini-btn ok" data-act="revive" data-seat="${p.seat}" ${p.alive ? 'disabled' : ''}>复活</button>
        <button class="mini-btn bad" data-act="kill" data-seat="${p.seat}" ${p.alive ? '' : 'disabled'}>死亡</button>
      </span>
    </div>`;
  }).join('');
}

const STEP_INFO = {
  night_start: { title: '天黑请闭眼', tip: '所有玩家闭眼，手机屏幕会提示闭眼。', voice: 'night_start' },
  guard: { title: '守卫请睁眼', tip: '守卫在自己的手机上选择守护对象；选好后主持人点“下一步”。', voice: 'guard' },
  wolf: { title: '狼人请睁眼', tip: '狼人在各自手机上选击杀目标（白狼王与狼人一起睁眼）；离开本步时按多数票结算，平票随机。', voice: 'wolf' },
  witch: { title: '女巫请睁眼', tip: '女巫手机上会显示今晚被狼人击杀的玩家（有解药时），她可选解药 / 毒药 / 不用。', voice: 'witch_open' },
  seer: { title: '预言家请睁眼', tip: '预言家在手机上选查验对象，结果只显示在他自己的手机上。', voice: 'seer' },
  dawn: { title: '天亮了 · 公布死讯', tip: '系统已按守卫 / 狼人 / 女巫的结果算好死亡名单。如果死的是猎人，播报死讯后会自动接“是否发动技能”，猎人在自己手机上选人。', voice: 'day' },
  hunter: { title: '猎人开枪', tip: '猎人在自己手机上选择带走一名玩家，或放弃开枪（被毒杀不能开枪）。', voice: 'hunter_die' },
  speech: { title: '白天发言', tip: '玩家按顺序发言；说完点“下一步”进入投票。', voice: 'speech' },
  vote: { title: '投票放逐', tip: '存活玩家在手机上投票；点“计票并放逐”结算（平票无人出局）。', voice: 'vote' },
  over: { title: '游戏结束', tip: '本局已经结束。', voice: 'end' },
};
function stepInfo(step) { return STEP_INFO[step] || { title: step || '—', tip: '', voice: '' }; }

function flowStatus() {
  const n = G.night || {};
  const tag = (ok) => ok ? '<i class="tag-yes">已选</i>' : '<i class="tag-no">待选</i>';
  switch (G.step) {
    case 'night_start':
      return `<p class="flow-live">请确认所有玩家都已闭眼（手机显示「天黑请闭眼」）。</p>`;
    case 'guard': {
      const g = G.players.find((p) => p.role === 'guard');
      if (!g) return '';
      return `<div class="flow-live">
        <div class="live-row"><b>🛡️ ${g.seat} 号 ${esc(g.name)}</b> ${n.guardTarget ? `<span class="ok-text">已守护 ${seatLabel(n.guardTarget)}</span>` : '<span class="dim">等待选择…</span>'}</div>
      </div>`;
    }
    case 'wolf': {
      const wolves = G.players.filter((p) => isWolfRole(p.role) && p.alive);
      const votes = n.wolfVotes || {};
      const rows = wolves.map((w) => `<div class="live-row"><b>${w.role === 'whitewolf' ? '👑 白狼王' : '🐺 狼人'} ${w.seat} 号 ${esc(w.name)}</b> ${votes[w.seat] ? `<span class="ok-text">已选 ${seatLabel(votes[w.seat])}</span>` : '<span class="dim">等待选择…</span>'}</div>`).join('');
      let tip = '';
      if (Object.keys(votes).length) {
        const count = {};
        Object.values(votes).forEach((t) => { count[t] = (count[t] || 0) + 1; });
        const best = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
        tip = `<div class="live-row"><b>当前多数目标</b> <span class="ok-text">${seatLabel(best)}（${count[best]} 票）</span></div>`;
      }
      return `<div class="flow-live">${rows}${tip}</div>`;
    }
    case 'witch': {
      const w = G.players.find((p) => p.role === 'witch' && p.alive);
      if (!w) return '';
      let state = '<span class="dim">等待选择…</span>';
      if (n.witchAct === 'save') state = `<span class="ok-text">使用解药，救回 ${seatLabel(n.wolfTarget)}</span>`;
      else if (n.witchAct === 'poison') state = `<span class="ok-text">使用毒药，毒杀 ${seatLabel(n.witchPoison)}</span>`;
      else if (n.witchAct === 'none') state = `<span class="ok-text">今晚不用药</span>`;
      return `<div class="flow-live">
        <div class="live-row"><b>🧪 ${w.seat} 号 ${esc(w.name)}</b> ${state}</div>
        <div class="live-row"><b>今晚被狼人击杀</b> <span class="${n.wolfTarget ? 'ok-text' : 'dim'}">${n.wolfTarget ? seatLabel(n.wolfTarget) : '无人'}</span></div>
        <div class="live-row"><b>剩余药水</b> <span class="dim">解药 ${G.potion.antidote ? '✓' : '✗'} · 毒药 ${G.potion.poison ? '✓' : '✗'}</span></div>
      </div>`;
    }
    case 'seer': {
      const s = G.players.find((p) => p.role === 'seer' && p.alive);
      if (!s) return '';
      const ck = n.seerCheck;
      return `<div class="flow-live">
        <div class="live-row"><b>🔮 ${s.seat} 号 ${esc(s.name)}</b> ${ck ? `<span class="ok-text">查验 ${seatLabel(ck.target)} → ${ck.isWolf ? '狼人 🐺' : '好人 👤'}</span>` : '<span class="dim">等待选择…</span>'}</div>
        ${ck && !G.acks[s.seat] ? '<div class="live-row dim">等待预言家确认结果…</div>' : ''}
      </div>`;
    }
    case 'dawn': {
      const d = dawnDeaths();
      return `<div class="flow-live">
        <div class="live-row"><b>${d.length ? '☠️ 昨晚死亡' : '🕊️ 平安夜'}</b> <span class="${d.length ? 'bad-text' : 'ok-text'}">${d.length ? d.map((x) => `${x.seat} 号 ${esc(x.name)}`).join('、') : '没有玩家死亡'}</span></div>
        ${n.sameGuardSave ? '<div class="live-row dim">（同守同救失效：守卫守护 + 女巫解药同一个人 → 两个效果都失效，仍然死亡）</div>' : ''}
        ${n.guardedHit ? '<div class="live-row dim">（狼人击杀被守卫挡住）</div>' : ''}
        ${n.saved ? '<div class="live-row dim">（狼人击杀被女巫用解药救回）</div>' : ''}
        ${n.witchBacklash ? `<div class="live-row dim">（毒药毒中守卫守护的人 → 守卫挡下毒药，被毒者不死；女巫 ${seatLabel(n.witchBacklash)} 被反噬死亡）</div>` : ''}
        ${G.pendingHunter && !G.hunterDone ? `<div class="live-row"><b>🏹 猎人 ${seatLabel(G.pendingHunter.seat)}</b> <span class="dim">等待他在手机上选择是否发动技能…</span></div>` : ''}
        ${G.hunterDone ? `<div class="live-row"><b>🏹 猎人</b> <span class="${G.hunterShot ? 'bad-text' : 'ok-text'}">${G.hunterShot ? '带走了 ' + seatLabel(G.hunterShot) : '放弃开枪'}</span></div>` : ''}
      </div>`;
    }
    case 'hunter': {
      const h = G.pendingHunter && pBySeat(G.pendingHunter.seat);
      if (!h) return '';
      const st = G.hunterDone ? (G.hunterShot ? `<span class="bad-text">带走 ${seatLabel(G.hunterShot)}</span>` : '<span class="ok-text">放弃开枪</span>') : '<span class="dim">等待猎人选择…</span>';
      return `<div class="flow-live"><div class="live-row"><b>🏹 ${h.seat} 号 ${esc(h.name)}（猎人）</b> ${st}</div></div>`;
    }
    case 'speech':
      return `<p class="flow-live dim">按顺序发言即可，发言结束点“下一步”进入投票。${dayWhitewolf() ? '（👑 白狼王还在场，随时可能自爆）' : ''}</p>`;
    case 'vote': {
      const votes = G.vote || {};
      const alive = alivePlayers().length;
      const voted = Object.keys(votes).length;
      if (G.voteDone && G.voteResult) {
        const r = G.voteResult;
        const rows = Object.keys(r.count).sort((a, b) => r.count[b] - r.count[a])
          .map((t) => `<div class="live-row"><span>${seatLabel(t)}</span><b class="vote-n">${r.count[t]} 票</b></div>`).join('');
        return `<div class="flow-live">${rows}
          <div class="live-row"><b>${r.tie || !r.exiled ? '平票 / 无人得票，本轮无人出局' : `放逐：${seatLabel(r.exiled)}`}</b></div></div>`;
      }
      const rows = Object.keys(votes).map((s) => `<div class="live-row"><span class="dim">${seatLabel(s)} →</span> <span>${seatLabel(votes[s])}</span></div>`).join('');
      return `<div class="flow-live">
        <div class="live-row"><b>已投票 ${voted} / ${alive}</b> <span class="dim">${voted < alive ? '等待其他玩家…' : '全部投完，可以计票'}</span></div>
        ${rows}
      </div>`;
    }
    default: return '';
  }
}

function updateFlow() {
  const body = $('#flowBody'); if (!body) return;
  const info = stepInfo(G.step);
  const idx = G.steps.indexOf(G.step);
  const dots = $('#stepDots');
  if (dots) dots.innerHTML = G.steps.map((s, k) => `<i class="${k === idx ? 'now' : k < idx ? 'done' : ''}"></i>`).join('');

  if (G.phase === 'over') {
    body.innerHTML = `<div class="flow-now"><h3>游戏结束</h3><p class="flow-tip">${G.winner === 'good' ? '好人阵营获胜' : '狼人阵营获胜'}。可以点“重新开局”再来一局。</p></div>`;
    return;
  }

  body.innerHTML = `
    <div class="flow-now">
      <span class="flow-idx">${idx + 1} / ${G.steps.length}</span>
      <h3>${esc(info.title)}</h3>
      <p class="flow-tip">${esc(info.tip)}</p>
    </div>
    ${flowStatus()}
    <div class="flow-actions">
      ${G.step === 'dawn' ? `<button class="btn" data-act="announce-death">📣 播报死讯</button><button class="btn" data-act="announce-peace">🕊️ 平安夜</button>` : ''}
      ${G.step === 'vote' && !G.voteDone ? `<button class="btn" data-act="tally-vote">⚖️ 计票并放逐</button>` : ''}
      ${dayWhitewolf() ? `<button class="btn danger" data-act="explode-open">💥 白狼王自爆</button>` : ''}
      <button class="btn ghost" data-act="replay">🔊 重播本步语音</button>
    </div>
    <div class="flow-nav">
      <button class="main next-btn" data-act="next-step">${esc(nextStepTitle())} →</button>
    </div>`;
}

function updateWin() {
  const banner = $('#winBanner'); if (!banner) return;
  if (G.phase !== 'over' || !G.winner) { banner.hidden = true; banner.innerHTML = ''; return; }
  const good = G.winner === 'good';
  banner.hidden = false;
  banner.className = 'win-banner ' + (good ? 'good' : 'wolf');
  const roles = G.players.map((p) => `<span class="win-role">${p.seat}号 ${esc(p.name)} ${ROLES[p.role] ? ROLES[p.role].icon + ROLES[p.role].name : ''}</span>`).join('');
  banner.innerHTML = `
    <div class="win-main">${good ? '🎉 狼人全部出局，好人阵营获胜！' : (G.cfg.win === 'side' ? '🐺 狼人屠边成功，狼人阵营获胜！' : '🐺 狼人数量已达到好人，狼人阵营获胜！')}</div>
    <div class="win-roles">${roles}</div>
    <div class="win-btns">
      <button class="btn ghost" data-act="do-restart">重新发牌</button>
      <button class="btn" data-act="do-setup">返回大厅</button>
    </div>`;
}

/* ============================================================
 * 弹层
 * ============================================================ */
function showModal(html) { const m = $('#modal'); m.innerHTML = html; m.hidden = false; }
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; }

function openSeatSheet(seat) {
  const p = pBySeat(seat); if (!p) return;
  const info = ROLES[p.role] || {};
  showModal(`
    <div class="sheet">
      <div class="sheet-head">
        <div class="sheet-seat">${p.seat} 号 · ${esc(p.name)}</div>
        <span class="tag ${p.alive ? 'alive' : 'dead'}">${p.alive ? '存活' : '已出局'}</span>
      </div>
      <div class="role-line">${p.role ? `${info.icon} <b>${info.name}</b> · ${info.evil ? '狼人阵营' : '好人阵营'}` : '尚未发牌'} · ${p.connected ? '在线' : '离线'}</div>
      <button class="btn block" data-act="sheet-peek" data-seat="${p.seat}">👁 查看身份牌（按住屏幕才显示）</button>
      <div class="sheet-actions">
        <button class="btn ok" data-act="revive" data-seat="${p.seat}" ${p.alive ? 'disabled' : ''}>♻ 复活</button>
        <button class="btn danger" data-act="kill" data-seat="${p.seat}" ${p.alive ? '' : 'disabled'}>☠ 死亡</button>
      </div>
      <button class="btn ghost block" data-act="modal-close">关闭</button>
    </div>`);
}

function openPeek(seat) {
  const p = pBySeat(seat); if (!p || !p.role) return;
  const info = ROLES[p.role];
  showModal(`
    <div class="peek">
      <div class="peek-top">
        <span class="peek-seat">${p.seat} 号 · ${esc(p.name)}</span>
        <button class="chip" data-act="modal-close">关闭</button>
      </div>
      <div class="peek-stage">
        <p class="peek-hint">按住屏幕查看身份</p>
        <div class="peek-role ${info.evil ? 'evil' : 'good'}">
          <div class="peek-icon">${info.icon}</div>
          <div class="peek-name">${info.name}</div>
          <div class="peek-team">${info.evil ? '狼 人 阵 营' : '好 人 阵 营'}</div>
          <p class="peek-desc">${info.desc}</p>
        </div>
      </div>
    </div>`);
  const peek = $('#modal .peek');
  const stage = peek && peek.querySelector('.peek-stage');
  if (!stage) return;
  stage.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    peek.classList.add('on');
    const up = () => { peek.classList.remove('on'); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
}

/* 检测所有人状态 + 重开这一天 */
function openStatusModal() {
  const rows = G.players.map((p) => {
    const info = ROLES[p.role] || {};
    const pr = promptFor(p);
    let act = '<span class="dim">—</span>';
    if (['pick', 'witch', 'hunter'].includes(pr.type)) act = pr.chosen ? '<span class="ok-text">已行动</span>' : '<span class="bad-text">等待中</span>';
    else if (pr.type === 'result' && pr.ack) act = pr.acked ? '<span class="ok-text">已确认</span>' : '<span class="bad-text">待确认</span>';
    else if (pr.type === 'close') act = '<span class="dim">闭眼中</span>';
    return `<tr>
      <td>${p.seat} 号 ${esc(p.name)}${p.bot ? ' <small>电脑</small>' : ''}</td>
      <td>${p.role ? info.icon + info.name : '—'}</td>
      <td>${p.alive ? '存活' : '出局'}</td>
      <td>${p.bot ? '电脑' : (p.connected ? '<span class="ok-text">在线</span>' : '<span class="bad-text">离线</span>')}</td>
      <td>${act}</td>
    </tr>`;
  }).join('');

  showModal(`
    <div class="sheet wide">
      <h3>检测所有人状态</h3>
      <p class="hint">房间 ${G.room} · 在线 ${connectedCount()}/${G.players.length} 人 · 当前：第 ${G.round} ${G.phase === 'night' ? '夜' : '天'} · ${esc(stepInfo(G.step).title)}</p>
      <div class="table-wrap">
        <table class="status-table">
          <thead><tr><th>玩家</th><th>身份</th><th>状态</th><th>连接</th><th>本步</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <p class="hint">「重新开始这一天」会把所有人（包括离线的）手机状态按上表重新同步，并从「天亮了 · 公布死讯」重新走今天的流程；你刚才用「复活 / 死亡」调过的结果会保留。</p>
      <div class="sheet-actions">
        <button class="btn" data-act="status-sync">📡 重新同步到所有手机</button>
        <button class="btn danger" data-act="status-restart-day">🔄 重新开始这一天</button>
      </div>
      <button class="btn ghost block" data-act="modal-close">关闭</button>
    </div>`);
}

let explodeSeat = 0;
function openExplodePicker(wwSeat) {
  const ww = pBySeat(wwSeat); if (!ww) return;
  const targets = G.players.filter((x) => x.alive && x.seat !== wwSeat);
  showModal(`
    <div class="sheet">
      <div class="sheet-head">
        <div class="sheet-seat">💥 白狼王自爆</div>
        <span class="tag">${wwSeat} 号 ${esc(ww.name)}</span>
      </div>
      <p class="hint">白狼王立刻出局并带走一名玩家，随后直接进入黑夜（跳过今天剩下的发言 / 投票）。</p>
      <div class="pick-grid">
        ${targets.map((t) => `<button class="pick" data-act="explode-target" data-seat="${t.seat}"><b>${t.seat}</b><span>${esc(t.name)}</span></button>`).join('') || '<p class="hint">没有可带走的玩家</p>'}
      </div>
      <button class="btn ghost block" data-act="modal-close">取消</button>
    </div>`);
}

function openNewGameModal() {
  showModal(`
    <div class="sheet">
      <h3>重新开局？</h3>
      <p class="hint">重新发牌会丢弃当前的身份分配和出局记录，玩家可以留在大厅继续玩。</p>
      <div class="sheet-actions">
        <button class="btn ghost" data-act="modal-close">取消</button>
        <button class="btn danger" data-act="do-restart">重新发牌</button>
      </div>
      <button class="btn ghost block" data-act="do-setup">返回大厅（改角色 / 等新玩家）</button>
    </div>`);
}

/* ============================================================
 * 事件
 * ============================================================ */
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'modal') { closeModal(); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const seat = Number(el.dataset.seat || 0);

  switch (act) {
    /* ---- 大厅 ---- */
    case 'copy-link': {
      const url = joinUrl();
      const done = () => toast('已复制加入链接');
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, () => toast(url));
      else toast(url);
      break;
    }
    case 'add-bot': {
      if (G.players.length >= MAX_SEATS) return;
      const n = G.players.filter((p) => p.bot).length + 1;
      G.players.push({
        seat: G.players.length + 1, name: '电脑' + n, token: 'bot-' + randomToken(), peerId: null, connected: true,
        bot: true, role: null, alive: true, skillUsed: false, deadAt: null,
      });
      saveG(); render();
      break;
    }
    case 'kick': {
      const p = pBySeat(seat); if (!p) return;
      if (p.peerId && hostNet) hostNet.send(p.peerId, { t: 'kicked' });
      G.players = G.players.filter((x) => x.seat !== seat);
      G.players.forEach((x, i) => { x.seat = i + 1; });
      saveG(); render(); broadcast();
      break;
    }
    case 'cfg': {
      const key = el.dataset.role, delta = Number(el.dataset.delta);
      const rule = CONFIG_ROLES.find((r) => r.key === key);
      const next = G.cfg[key] + delta;
      if (next < rule.min || next > rule.max) return;
      const { villagers } = cfgCounts();
      if (key !== 'wolf' && key !== 'whitewolf' && delta > 0 && villagers <= 0) { toast('没有空位了，先增加玩家或减少狼人'); return; }
      G.cfg[key] = next; saveG(); renderLobby();
      break;
    }
    case 'win': G.cfg.win = el.dataset.win === 'side' ? 'side' : 'all'; saveG(); renderLobby(); break;
    case 'start-game': startGame(); break;

    /* ---- 控制台 ---- */
    case 'open-status': openStatusModal(); break;
    case 'status-sync': { closeModal(); broadcast(); saveG(); toast('已把最新状态同步到所有手机'); break; }
    case 'status-restart-day': { restartDayFlow(); break; }
    case 'new-game': openNewGameModal(); break;
    case 'do-restart': closeModal(); startGame(); break;
    case 'do-setup': backToLobby(); break;
    case 'seat': openSeatSheet(seat); break;
    case 'sheet-peek': closeModal(); openPeek(seat); break;
    case 'toggle-roles': {
      G.showRoles = !G.showRoles; saveG(); updateSeats(); updateRoster();
      toast(G.showRoles ? '身份已显示（仅主持人可见）' : '身份已隐藏');
      break;
    }
    case 'revive': {
      const p = pBySeat(seat); if (!p) return;
      p.alive = true; p.deadAt = null; if (p.role === 'hunter') p.skillUsed = false;
      if (G.winner) { G.winner = null; if (G.phase === 'over') { G.phase = 'day'; G.step = 'dawn'; G.steps = ['dawn', 'speech', 'vote']; } }
      closeModal();
      afterChange();
      toast(seat + ' 号 ' + p.name + ' 已复活');
      break;
    }
    case 'kill': {
      const p = pBySeat(seat); if (!p || !p.alive) return;
      kill(seat, 'host');
      closeModal();
      checkWinner();
      afterChange();
      toast(seat + ' 号 ' + p.name + ' 已标记死亡');
      break;
    }
    case 'next-step': hostNext(); break;
    case 'replay': { const v = openVoicesOf(G.step); if (v.length) Sound.play(v); break; }
    case 'announce-death': {
      const d = dawnDeaths();
      if (!d.length) { toast('昨晚没人死亡，已播报平安夜'); Sound.play('peace'); break; }
      const seq = ['death'];
      d.forEach((x, i) => { if (i > 0) seq.push('num_dead_2'); seq.push('num_' + x.seat); });
      // 死讯后统一问一句“是否发动技能”；但猎人被毒杀（不能发动技能）时不问
      const hunterPoisoned = d.some((x) => {
        const s = pBySeat(x.seat);
        return s && s.role === 'hunter' && s.deadAt && (s.deadAt.reason === 'poison');
      });
      if (!hunterPoisoned) seq.push('hunter_ask');
      Sound.play(seq);
      break;
    }
    case 'announce-peace': Sound.play('peace'); break;
    case 'explode-open': { const ww = dayWhitewolf(); if (ww) { explodeSeat = ww.seat; openExplodePicker(ww.seat); } break; }
    case 'explode-target': { const t = seat; const ws = explodeSeat; explodeSeat = 0; closeModal(); doExplode(ws, t); break; }
    case 'tally-vote': tallyVote(); break;
    case 'voice': Sound.play(el.dataset.id); break;
    case 'stop-voice': Sound.stop(); break;
    case 'modal-close': closeModal(); break;
    default: break;
  }
});

/* 顶部音频按钮 */
(function initAudioButton() {
  const btn = $('#audioBtn'), txt = $('#audioText');
  if (!btn) return;
  btn.addEventListener('click', () => {
    Sound.unlock();
    Sound.play('quiet');
    toast('如果能听到「请保持安静」，说明语音正常');
  });
  Sound.onState((s) => {
    btn.classList.remove('ready', 'locked');
    if (s === 'ready') { btn.classList.add('ready'); txt.textContent = '声音已就绪'; }
    else if (s === 'locked') { btn.classList.add('locked'); txt.textContent = '点此解锁声音'; }
    else { txt.textContent = '不支持音频'; }
  });
  Sound.onChange((id) => {
    const now = $('#voiceNow');
    if (now) now.textContent = id ? '🔊 ' + (VOICE_LABEL[id] || '') : '';
    $$('#voicePanel .voice').forEach((b) => b.classList.toggle('playing', !!id && b.dataset.id === id));
  });
})();

/* 房间号显示 & 启动 */
$('#roomChip').textContent = '房间 ' + G.room;
initNet();
render();

/* 设备号变化时刷新房间显示 */
setInterval(() => {
  const chip = $('#roomChip');
  if (chip && !chip.textContent.includes(G.room)) chip.textContent = '房间 ' + G.room;
}, 2000);
