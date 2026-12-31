/* 单设备法官助手（主持人一台设备）：设置、发牌、身份总览、流程控制、法官语音
 * 依赖 common.js（ROLES / VOICES / Sound / toast / $ 等）
 */
'use strict';

/* ============================================================
 * 状态
 * ============================================================ */
const STORE_KEY = 'werewolf-judge-v1';
const defaultConfig = () => ({ seats: 9, wolf: 3, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 0, idiot: 0 });

function loadState() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return null;
    const s = JSON.parse(raw);
    if (!s || !s.config) return null;
    s.config = Object.assign(defaultConfig(), s.config);
    if (s.view === 'game' && (!s.game || !Array.isArray(s.game.seats) || !s.game.seats.length)) s.view = 'setup';
    if (s.game) {
      if (!s.game.potion) s.game.potion = { antidote: true, poison: true };
      (s.game.seats || []).forEach((x) => {
        if (x.guardRound === undefined) x.guardRound = 0;
        if (x.guardUsed === undefined) x.guardUsed = false;
        if (x.antidoteRound === undefined) x.antidoteRound = 0;
        if (x.antidoteUsed === undefined) x.antidoteUsed = false;
      });
    }
    return s;
  } catch (e) { return null; }
}
function saveState() { try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) {} }

let state = loadState() || { view: 'setup', config: defaultConfig(), game: null };

/* ============================================================
 * 渲染：设置页
 * ============================================================ */
function renderSetup() {
  const c = state.config;
  const specials = c.seer + c.witch + c.hunter + c.guard + c.idiot;
  const villagers = c.seats - c.wolf - (c.whitewolf || 0) - specials;
  const sameAs = (p) => ['seats', 'wolf', 'whitewolf', 'seer', 'witch', 'hunter', 'guard', 'idiot'].every((k) => (c[k] || 0) === (p[k] || 0));

  $('#app').innerHTML = `
  <section class="setup">
    <div class="hero">
      <h1>法官助手</h1>
      <p class="hint">主持人一台设备搞定：发牌、夜间流程、身份总览、法官语音播报。</p>
    </div>

    <div class="card">
      <div class="card-title"><h2>玩家人数</h2><span class="hint">6 – 18 人</span></div>
      <div class="stepper-row big">
        <button class="step-btn" data-act="seats" data-delta="-1" ${c.seats <= 6 ? 'disabled' : ''}>−</button>
        <b class="step-val">${c.seats}</b>
        <button class="step-btn" data-act="seats" data-delta="1" ${c.seats >= 18 ? 'disabled' : ''}>+</button>
      </div>
      <div class="presets">
        ${PRESETS.map((p, i) => `<button class="preset ${sameAs(p) ? 'on' : ''}" data-act="preset" data-i="${i}">${p.name}</button>`).join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-title"><h2>角色配置</h2><span class="hint">剩余名额自动补平民</span></div>
      <div class="cfg-list">
        ${CONFIG_ROLES.map((r) => {
          const v = c[r.key];
          const maxed = v >= r.max;
          const noRoom = r.key !== 'wolf' && villagers <= 0;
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
          <b class="step-val ${villagers < 0 ? 'bad' : ''}">${villagers}</b>
        </div>
      </div>
      ${villagers < 0 ? '<p class="warn">角色总数超过玩家人数，请减少狼人或神职，或增加人数。</p>' : ''}
    </div>

    <button class="main big" data-act="start" ${villagers < 0 ? 'disabled' : ''}>发牌并开始游戏</button>
    <p class="hint tip-line">发牌后进入主持人页面，可随时查看所有人身份、控制流程、点播法官语音。</p>
  </section>`;
}

/* ============================================================
 * 渲染：主持人页
 * ============================================================ */
function renderGame() {
  const g = state.game;
  $('#app').innerHTML = `
  <section class="game solo">
    <div class="statusbar">
      <div class="status-main" id="statusMain"></div>
      <button class="chip" data-act="new-game">重新开局</button>
    </div>

    <div id="winBanner" class="win-banner" hidden></div>

    <section class="card seats-card">
      <div class="card-title">
        <h2>身份总览 <small>主持人可见 · 存活 <b id="aliveCount"></b></small></h2>
        <button class="chip" id="toggleRoles" data-act="toggle-roles"></button>
      </div>
      <div id="seatGrid" class="seat-grid"></div>
      <p class="hint sm">点座位可 <b>查看身份牌</b>（按住显示）、<b>选择出局方式</b>（🐺狼刀 / 🧪毒杀 / ⚖️放逐 / 🏹猎人带走）、<b>恢复存活</b>、<b>🛡 本回合被守卫守护</b>（挡一次狼刀）。</p>
    </section>

    <section class="card flow-card">
      <div class="card-title">
        <h2>流程控制</h2>
        <div class="voice-tools">
          <span id="stepDots" class="dots"></span>
          <span id="voiceNow" class="voice-now"></span>
          <button class="chip" data-act="stop-voice">⏹ 停止</button>
        </div>
      </div>
      <div class="voice-opt">
        <label class="switch"><input type="checkbox" id="autoVoiceChk"> <span>随流程自动播报（说完“请闭眼”停 2 秒再说下一步）</span></label>
        <label class="vol">音量 <input type="range" id="volRange" min="0" max="100" step="5"></label>
      </div>
      <div id="flowBody"></div>
    </section>
  </section>`;

  $('#autoVoiceChk').checked = !!g.autoVoice;
  $('#volRange').value = Math.round((g.volume ?? 0.9) * 100);
  $('#autoVoiceChk').addEventListener('change', (e) => { g.autoVoice = e.target.checked; saveState(); });
  $('#volRange').addEventListener('input', (e) => { g.volume = Number(e.target.value) / 100; Sound.setVolume(g.volume); saveState(); });
  Sound.setVolume(g.volume ?? 0.9);

  updateStatus();
  updateSeats();
  updateFlow();
  updateWin();

  // 后台预载本局要用到的语音，点按钮就能立刻出声
  const ids = ['night_start', 'guard', 'guard_close', 'wolf', 'wolf_close', 'witch_open', 'witch_die', 'witch_close', 'seer', 'seer_close',
    'day', 'death', 'peace', 'speech', 'vote', 'vote_end', 'end', 'hunter_die', 'hunter_ask', 'hunter_shoot', 'hunter_skip', 'num_dead_2'];
  for (let i = 1; i <= 18; i++) ids.push('num_' + i);
  setTimeout(() => Sound.preload(ids), 350);
}

function updateStatus() {
  const g = state.game;
  $('#statusMain').innerHTML = `
    <span class="pill ${g.phase}">${g.phase === 'night' ? '🌙 第 ' + g.round + ' 夜' : '☀️ 第 ' + g.round + ' 天'}</span>
    <span class="stage-name">${g.phase === 'night' ? '夜晚流程' : '白天流程'}</span>`;
}

function updateSeats() {
  const g = state.game;
  const alive = g.seats.filter((s) => s.alive).length;
  const ac = $('#aliveCount'); if (ac) ac.textContent = alive + '/' + g.seats.length;

  $('#seatGrid').innerHTML = g.seats.map((s) => {
    const info = ROLES[s.role];
    const cls = [info.evil ? 'evil' : 'good', (!info.evil && s.role !== 'villager') ? 'god' : '', s.alive ? '' : 'dead', g.showRoles ? '' : 'masked', (s.guardRound === g.round && s.alive) ? 'guarded' : ''].join(' ').trim();
    return `<button class="seat ${cls}" data-act="seat" data-n="${s.n}">
      <span class="seat-n">${s.n}</span>
      <span class="seat-role">${g.showRoles ? info.icon + ' ' + info.name : '？？？'}</span>
      ${(g.showRoles && s.role === 'witch' && g.potion) ? `<span class="seat-potion">💊${g.potion.antidote ? '有' : '无'} ☠️${g.potion.poison ? '有' : '无'}</span>` : ''}
      ${s.alive && s.antidoteRound === g.round ? `<span class="seat-antidote ${s.antidoteUsed ? 'used' : ''}" title="本回合被女巫解药救">💊</span>` : ''}
      ${s.guardRound === g.round && s.alive ? `<span class="seat-guard ${s.guardUsed ? 'used' : ''}" title="本回合被守卫守护，可挡一次狼刀">🛡</span>` : ''}
      ${s.alive ? '' : `<span class="seat-dead" title="出局方式：${deathReasonOf(s) ? deathReasonOf(s).label : '未记录'}">${deathReasonOf(s) ? deathReasonOf(s).short : '出局'}</span>`}
    </button>`;
  }).join('');

  const tr = $('#toggleRoles');
  if (tr) tr.textContent = g.showRoles ? '🙈 隐藏全部身份' : '👁 显示全部身份';
}

function currentSteps() {
  const g = state.game;
  const has = (role) => g.seats.some((s) => s.role === role);
  const steps = [];
  if (g.phase === 'night') {
    steps.push({ key: 'night_start', title: '天黑请闭眼', tip: '确认所有人都闭眼、不出声后，再点下一步。' });
    if (has('guard')) steps.push({ key: 'guard', title: '守卫请睁眼', tip: '守卫选择要守护的玩家（可以守自己，不能连续两晚守同一人）。选好后点下面的「🛡 选择守护对象」标记：被狼刀时挡下一次死亡，也能挡住女巫的毒药（此时女巫会反噬死亡）；但若女巫的解药救的也是同一个人，同守同救两者都失效。' });
    steps.push({ key: 'wolf', title: '狼人请睁眼', tip: '狼人确认队友，统一击杀目标；意见不同时按房间规则（多数票 / 随机）。' });
    if (has('witch')) steps.push({ key: 'witch', title: '女巫请睁眼', tip: '只告知今晚被狼人击杀的玩家（还有解药时）。点女巫座位可切换 💊解药/☠️毒药、并用「💊 选择解药救的人」标记她救了谁；毒药毒到被守卫守护的人 → 守卫挡下毒药（被毒者不死），女巫被反噬死亡。' });
    if (has('seer')) steps.push({ key: 'seer', title: '预言家请睁眼', tip: '预言家查验一名玩家，用手势告知阵营（好 / 狼）。' });
  } else {
    steps.push({ key: 'dawn', title: '天亮了 · 公布死讯', tip: '点座位 → 选「出局方式」：被狼刀的点「🐺 狼刀出局」（被🛡守护的人会挡下这一次），被毒的点「🧪 毒药出局」，然后点「播报死讯」；没人死就点「平安夜」。' });
    steps.push({ key: 'speech', title: '白天发言', tip: '按顺序发言，说完可点「下一步」进入投票。' });
    steps.push({ key: 'vote', title: '投票放逐', tip: '点「选择被放逐玩家」，在弹窗中选中得票最多的人；若被放逐的是猎人，会自动弹出猎人技能界面。' });
  }
  return steps;
}

/* 每步要说的语音：open = 进入本步时自动播的；close = 离开本步时自动播的（接 2 秒后下一步）；extra = 本步可手动点的补充语音 */
function stepVoices(key) {
  switch (key) {
    case 'night_start': return { open: ['night_start'], close: [] };
    case 'guard': return { open: ['guard'], close: ['guard_close'] };
    case 'wolf': return { open: [(state.game && state.game.round > 1) ? 'wolf_later' : 'wolf'], close: ['wolf_close'] };
    case 'witch': return { open: ['witch_open', 'witch_die'], close: ['witch_close'] };
    case 'seer': return { open: ['seer'], close: ['seer_close'] };
    case 'dawn': return { open: ['day'], close: [], extra: ['death', 'peace', 'hunter_ask'] };
    case 'speech': return { open: ['speech'], close: [] };
    case 'vote': return { open: ['vote'], close: [], extra: ['exiled_out', 'vote_end'] };
    default: return { open: [], close: [], extra: [] };
  }
}
const STEP_PAUSE = 2000; // “请闭眼”之后停 2 秒再说下一步

/* 本夜最后一步（用于从白天第一步往前找上一步的“请闭眼”） */
function lastNightStepKey() {
  const g = state.game;
  const has = (role) => g.seats.some((s) => s.role === role);
  const keys = ['night_start'];
  if (has('guard')) keys.push('guard');
  keys.push('wolf');
  if (has('witch')) keys.push('witch');
  if (has('seer')) keys.push('seer');
  return keys[keys.length - 1];
}

/* 进入当前步骤时会说的整段语音：上一步“请闭眼” → 停 2 秒 → 本步“请睁眼” */
function arrivalSeq() {
  const g = state.game;
  const steps = currentSteps();
  const i = Math.max(0, Math.min(g.stepIdx, steps.length - 1));
  const prevKey = i > 0 ? steps[i - 1].key : (g.phase === 'day' ? lastNightStepKey() : null);
  const prevClose = prevKey ? (stepVoices(prevKey).close || []) : [];
  const nextOpen = stepVoices(steps[i].key).open || [];
  const seq = [...prevClose];
  if (prevClose.length && nextOpen.length) seq.push(STEP_PAUSE);
  seq.push(...nextOpen);
  return seq;
}

function currentStep() {
  const steps = currentSteps();
  const i = Math.min(state.game.stepIdx, steps.length - 1);
  return steps[Math.max(0, i)];
}

function updateFlow() {
  const g = state.game;
  const steps = currentSteps();
  if (g.stepIdx >= steps.length) g.stepIdx = steps.length - 1;
  if (g.stepIdx < 0) g.stepIdx = 0;
  const i = g.stepIdx, step = steps[i], last = i === steps.length - 1;

  $('#stepDots').innerHTML = steps.map((s, k) => `<i class="${k === i ? 'now' : k < i ? 'done' : ''}"></i>`).join('');

  const nextLabel = !last
    ? '下一步：' + steps[i + 1].title
    : (g.phase === 'night' ? '天亮了 · 进入第 ' + g.round + ' 天' : '进入第 ' + (g.round + 1) + ' 夜');

  const v = stepVoices(step.key);
  // “重播本步语音”后面列出本步实际要说的每一段语音（点哪个就单播哪个）
  const arrivalIds = arrivalSeq().filter((x) => typeof x === 'string');
  const listIds = [...new Set([...arrivalIds, ...(v.extra || [])])];
  const voiceBtns = listIds
    .map((id) => `<button class="btn ghost voice-btn" data-act="voice" data-id="${id}" title="点击单播：${esc(VOICE_LABEL[id] || id)}">${esc(VOICE_LABEL[id] || id)}</button>`).join('');
  const guardNow = guardSeat();
  const savedNow = g.seats.find((x) => x.antidoteRound === g.round && x.alive) || null;

  $('#flowBody').innerHTML = `
    <div class="flow-now">
      <span class="flow-idx">${i + 1} / ${steps.length}</span>
      <h3>${esc(step.title)}</h3>
      <p class="flow-tip">${esc(step.tip)}</p>
      ${guardNow ? `<p class="flow-guard">🛡 本回合守卫守护：<b>${guardNow.n} 号</b>${guardNow.guardUsed ? '（已挡过一次狼刀）' : '（被狼刀时挡一次死亡）'}</p>` : ''}
      ${savedNow ? `<p class="flow-guard">💊 本回合女巫解药救：<b>${savedNow.n} 号</b>${savedNow.antidoteUsed ? '（已救回）' : '（狼刀时生效；若同时被守卫守护 → 同守同救失效）'}</p>` : ''}
    </div>
    <div class="flow-actions">
      ${step.key === 'guard' ? `<button class="btn" data-act="guard-pick">🛡 ${guardNow ? '更换守护对象（当前 ' + guardNow.n + ' 号）' : '选择守护对象'}</button>` : ''}
      ${step.key === 'dawn' ? `<button class="btn" data-act="announce-death">📣 播报死讯</button><button class="btn" data-act="announce-peace">🕊️ 平安夜</button>` : ''}
      ${step.key === 'vote' ? `<button class="btn" data-act="open-vote">⚖️ 选择被放逐玩家</button>` : ''}
      <button class="btn ghost" data-act="replay">🔊 重播本步语音</button>
      ${voiceBtns}
    </div>
    <div class="flow-nav">
      <button class="btn ghost" data-act="prev-step" ${g.phase === 'night' && i === 0 ? 'disabled' : ''}>上一步</button>
      <button class="main next-btn" data-act="next-step">${esc(nextLabel)} →</button>
    </div>`;
}

function updateWin() {
  const g = state.game;
  const banner = $('#winBanner');
  if (!banner) return;
  if (!g.winner) { banner.hidden = true; banner.innerHTML = ''; return; }
  const good = g.winner === 'good';
  banner.hidden = false;
  banner.className = 'win-banner ' + (good ? 'good' : 'wolf');
  banner.innerHTML = `
    <span>${good ? '🎉 狼人全部出局，好人阵营获胜！' : '🐺 狼人数量已达到好人，狼人阵营获胜！'}</span>
    <div class="win-btns">
      <button class="btn ghost" data-act="do-setup">返回设置</button>
      <button class="btn" data-act="do-restart">再来一局</button>
    </div>`;
}

/* ============================================================
 * 游戏逻辑
 * ============================================================ */
function deal() {
  const c = state.config;
  const roles = [];
  CONFIG_ROLES.forEach((r) => { for (let i = 0; i < c[r.key]; i++) roles.push(r.key); });
  const villagers = c.seats - roles.length;
  for (let i = 0; i < villagers; i++) roles.push('villager');
  shuffle(roles);

  const prev = state.game || {};
  state.game = {
    seats: roles.map((role, idx) => ({ n: idx + 1, role, alive: true, deadAt: null, skillUsed: false, guardRound: 0, guardUsed: false, antidoteRound: 0, antidoteUsed: false })),
    potion: { antidote: true, poison: true },   // 💊 解药 / ☠️ 毒药是否还在（女巫界面可查看、可切换）
    round: 1,
    phase: 'night',
    stepIdx: 0,
    guardPrev: 0,
    showRoles: true,
    autoVoice: prev.autoVoice !== undefined ? prev.autoVoice : true,
    volume: prev.volume !== undefined ? prev.volume : 0.9,
    winner: null,
    createdAt: Date.now(),
  };
  state.view = 'game';
  saveState();
  closeModal();
  render();
  if (state.game.autoVoice) Sound.play(stepVoices(currentStep().key).open);
  toast('发牌完成：共 ' + c.seats + ' 人，身份已隐藏在你的屏幕里');
}

/* ---------- 守卫：一回合守卫标志（本回合被狼刀挡一次死亡） ---------- */
function guardSeat() {
  const g = state.game;
  if (!g) return null;
  return g.seats.find((s) => s.alive && s.guardRound === g.round) || null;
}

function setGuard(n) {
  const g = state.game;
  const s = g.seats[n - 1];
  if (!s || !s.alive) return;
  g.seats.forEach((x) => { if (x.guardRound === g.round) { x.guardRound = 0; x.guardUsed = false; } });
  s.guardRound = g.round;
  s.guardUsed = false;
  saveState();
  closeModal();
  updateSeats();
  updateFlow();
  toast(`🛡 已标记 ${n} 号本回合被守卫守护（被狼刀时挡一次死亡）`);
}

function clearGuard(n) {
  const g = state.game;
  const s = g.seats[n - 1];
  if (s) { s.guardRound = 0; s.guardUsed = false; }
  saveState();
  closeModal();
  updateSeats();
  updateFlow();
  toast(`已取消 ${n} 号的守卫守护`);
}

function nextStep() {
  const g = state.game;
  const steps = currentSteps();
  if (g.stepIdx < steps.length - 1) {
    g.stepIdx++;
  } else if (g.phase === 'night') {
    const gs = guardSeat();
    if (gs) g.guardPrev = gs.n; // 下一晚守卫不能再守同一人
    g.phase = 'day';
    g.stepIdx = 0;
  } else {
    // 进入新的一夜：上一回合的守卫 / 解药标记清空
    g.phase = 'night';
    g.round++;
    g.stepIdx = 0;
    g.seats.forEach((s) => { s.guardRound = 0; s.guardUsed = false; s.antidoteRound = 0; s.antidoteUsed = false; });
  }
  saveState();
  updateStatus();
  updateFlow();
  updateSeats();
  // 自动播报：上一步的“请闭眼” → 停 2 秒 → 本步的“请睁眼”
  if (g.autoVoice) {
    const seq = arrivalSeq();
    if (seq.length) Sound.play(seq);
  }
}

function prevStep() {
  const g = state.game;
  if (g.stepIdx > 0) g.stepIdx--;
  else if (g.phase === 'day') {
    g.phase = 'night';
    g.stepIdx = currentSteps().length - 1;
  } else return;
  saveState();
  updateStatus();
  updateFlow();
  updateSeats();
}

// ---------- 女巫解药：本回合救的人 ----------
function setAntidote(n) {
  const g = state.game;
  const s = g.seats[n - 1];
  if (!s || !s.alive) return;
  g.seats.forEach((x) => { if (x.antidoteRound === g.round) { x.antidoteRound = 0; x.antidoteUsed = false; } });
  s.antidoteRound = g.round;
  s.antidoteUsed = false;
  if (g.potion) g.potion.antidote = false; // 解药已用掉
  saveState(); closeModal(); updateSeats(); updateFlow();
  toast(`💊 已标记女巫用解药救了 ${n} 号（解药已用完）；如果守卫守的也是他 → 同守同救失效`);
}
function clearAntidote() {
  const g = state.game;
  g.seats.forEach((x) => { if (x.antidoteRound === g.round) { x.antidoteRound = 0; x.antidoteUsed = false; } });
  if (g.potion) g.potion.antidote = true; // 取消后解药视为还在
  saveState(); closeModal(); updateSeats(); updateFlow();
  toast('已取消解药对象，解药恢复为“还有”');
}

/* ---------- 出局方式（单独标记）：狼刀 / 毒杀 / 放逐 / 猎人带走 ----------
 * 狼刀、毒杀算“昨晚死亡”（会进播报死讯）；守卫只挡狼刀；被毒杀的猎人不能开枪。 */
const DEATH_REASONS = {
  wolf:   { label: '狼刀出局',   short: '狼刀', phase: 'night', icon: '🐺' },
  poison: { label: '毒药出局',   short: '毒杀', phase: 'night', icon: '🧪' },
  vote:   { label: '放逐出局',   short: '放逐', phase: 'day',   icon: '⚖️' },
  hunter: { label: '猎人带走',   short: '猎杀', phase: 'day',   icon: '🏹' },
};
const deathReasonOf = (s) => (s && s.deadAt && s.deadAt.reason && DEATH_REASONS[s.deadAt.reason]) ? DEATH_REASONS[s.deadAt.reason] : null;

function markOut(n, reason) {
  const g = state.game;
  const s = g.seats[n - 1];
  if (!s || !s.alive) return;
  const step = currentStep();
  const nightNow = g.phase === 'night' || step.key === 'dawn';
  if (!reason || !DEATH_REASONS[reason]) reason = nightNow ? 'wolf' : 'vote';

  // —— 狼刀：守卫守护 / 女巫解药（同一个人的话两个都失效）——
  let sameGuardSave = false;
  if (reason === 'wolf') {
    const guarded = s.guardRound === g.round && !s.guardUsed;
    const saved = s.antidoteRound === g.round && !s.antidoteUsed;
    if (guarded && saved) {
      // 同守同救：两个效果同时失效，照样出局（两个标记都消耗掉）
      s.guardUsed = true;
      s.antidoteUsed = true;
      sameGuardSave = true;
      saveState();
      // 不 return，继续走下面的出局流程
    } else if (guarded) {
      s.guardUsed = true;
      saveState(); updateSeats(); updateFlow();
      toast(`🛡 守卫守护生效：${n} 号挡下了这次狼刀`);
      return;
    } else if (saved) {
      s.antidoteUsed = true;
      saveState(); updateSeats(); updateFlow();
      toast(`💊 女巫解药生效：${n} 号被救回，没有死亡`);
      return;
    }
  }

  // —— 毒药毒中守卫守护的人：守卫挡下毒药（被毒者不死），女巫被反噬死亡 ——
  if (reason === 'poison' && s.guardRound === g.round && !s.guardUsed) {
    s.guardUsed = true;
    let backlashWitch = 0;
    const w = g.seats.find((x) => x.role === 'witch' && x.alive && x.n !== n);
    if (w) {
      w.alive = false;
      w.deadAt = { round: g.round, phase: 'night', reason: 'poison' };
      backlashWitch = w.n;
    }
    saveState();
    updateSeats();
    updateFlow();
    checkWinner();
    toast(`🛡 守卫挡下了毒药：${n} 号没有中毒；🧪 女巫${backlashWitch ? ' ' + backlashWitch + ' 号' : ''}被反噬死亡`);
    return;
  }

  // —— 真正出局 ——
  s.alive = false;
  s.deadAt = { round: g.round, phase: DEATH_REASONS[reason].phase, reason };

  saveState();
  updateSeats();
  updateFlow();
  const w = checkWinner();
  if (sameGuardSave) {
    toast(`⚠️ 同守同救失效：${n} 号既被守卫守护、又被女巫解药救，两个效果都失效，${n} 号仍然出局`);
  } else if (!w) {
    toast(`${n} 号以「${DEATH_REASONS[reason].label}」出局`);
  }
}

function markAlive(n) {
  const g = state.game;
  const s = g.seats[n - 1];
  if (!s || s.alive) return;
  s.alive = true;
  s.deadAt = null;
  if (s.role === 'hunter') s.skillUsed = false; // 猎人复活（回退操作）后可以重新发动技能
  if (g.winner) g.winner = null;
  saveState();
  updateSeats();
  updateFlow();
  updateWin();
}

function checkWinner(silent) {
  const g = state.game;
  const alive = g.seats.filter((s) => s.alive);
  const wolves = alive.filter((s) => isWolfRole(s.role)).length;
  const good = alive.length - wolves;
  let w = null;
  if (wolves === 0) w = 'good';
  else if (wolves >= good) w = 'wolf';
  if (w && !g.winner) {
    g.winner = w;
    saveState();
    updateWin();
    if (!silent && g.autoVoice) Sound.play('end');
  }
  return w;
}

function nightDeaths() {
  const g = state.game;
  return g.seats
    .filter((s) => !s.alive && s.deadAt && s.deadAt.round === g.round && s.deadAt.phase === 'night')
    .map((s) => s.n);
}

async function announceDeath() {
  const g = state.game;
  const nums = nightDeaths();
  if (!nums.length) {
    toast('还没标记昨晚出局的玩家，先播报平安夜');
    Sound.play('peace');
    return;
  }
  const seq = ['death'];
  nums.forEach((n, i) => { if (i > 0) seq.push('num_dead_2'); seq.push('num_' + n); });
  // 死讯后统一问一句“是否发动技能”；但猎人是被毒杀的（不能发动技能）时就不问
  const hunterPoisoned = nums.some((nn) => {
    const s = g.seats[nn - 1];
    return s && s.role === 'hunter' && s.deadAt && s.deadAt.reason === 'poison';
  });
  if (!hunterPoisoned) seq.push('hunter_ask');
  const hunterInNums = pendingHunters(nums).length > 0;
  const finished = await Sound.play(seq);
  if (!finished) return; // 播报被打断（手动停止 / 切到别的语音）就不弹窗
  // 播报完死讯：如果死者中有猎人，弹出猎人界面让他决定是否开枪
  promptHunter(nums, { silent: hunterInNums });
}

/* ---------- 猎人技能：死亡即询问 ---------- */
function pendingHunters(nums) {
  const g = state.game;
  const pool = (nums && nums.length) ? nums.map((n) => g.seats[n - 1]) : g.seats;
  // 被女巫毒杀的猎人不能发动技能
  return pool.filter((s) => s && s.role === 'hunter' && !s.alive && !s.skillUsed && !(s.deadAt && s.deadAt.reason === 'poison'));
}

function promptHunter(nums, opts) {
  const list = pendingHunters(nums);
  if (!list.length) return false;
  openHunterPrompt(list[0], opts);
  return true;
}

function openHunterPrompt(h, opts) {
  const g = state.game;
  showModal(`
    <div class="peek hunter-peek">
      <div class="peek-top">
        <span class="peek-seat">请把设备交给 ${h.n} 号玩家</span>
        <button class="chip" data-act="modal-close">稍后再说</button>
      </div>
      <div class="hunter-stage">
        <div class="hunter-badge">🏹</div>
        <div class="hunter-title">${h.n} 号 · 猎人</div>
        <div class="hunter-sub">你 已 出 局</div>
        <p class="hunter-desc">你是一名猎人，可以开枪带走场上的一名玩家。</p>
        <button class="main big" data-act="hunter-open" data-n="${h.n}">🔫 发动技能 · 选择一名玩家</button>
        <button class="btn ghost block" data-act="hunter-skip" data-n="${h.n}">放弃开枪</button>
        <p class="hint sm">若今晚是被女巫毒杀，不能发动技能，请点「放弃开枪」。</p>
      </div>
    </div>`);
  if (g.autoVoice && !(opts && opts.silent)) Sound.play('hunter_die');
}

function hunterSkip(n) {
  const g = state.game, s = g.seats[n - 1];
  if (s) s.skillUsed = true;
  saveState();
  closeModal();
  updateSeats();
  Sound.play('hunter_skip');
  toast(n + ' 号（猎人）放弃开枪');
}

async function killByHunter(n, hunterN) {
  const g = state.game, s = g.seats[n - 1];
  if (!s || !s.alive) return;
  const h = g.seats[hunterN - 1] || g.seats.find((x) => x.role === 'hunter' && !x.alive && !x.skillUsed);
  if (h) h.skillUsed = true;
  s.alive = false;
  s.deadAt = { round: g.round, phase: 'day', reason: 'hunter' };
  saveState();
  closeModal();
  updateSeats();
  updateFlow();
  toast(n + ' 号被猎人带走');
  await Sound.play(['hunter_shoot', 'num_' + n]);
  if (checkWinner(true) && g.autoVoice) Sound.play('end');
}

/* ============================================================
 * 弹层
 * ============================================================ */
function showModal(html) {
  const m = $('#modal');
  m.innerHTML = html;
  m.hidden = false;
  document.body.classList.add('modal-open');
}
function closeModal() {
  const m = $('#modal');
  m.hidden = true;
  m.innerHTML = '';
}

function openSeatSheet(n) {
  const g = state.game, s = g.seats[n - 1], info = ROLES[s.role];
  const dr = deathReasonOf(s);
  const savedByWitch = g.seats.find((x) => x.antidoteRound === g.round) || null;
  const canHunterShoot = s.role === 'hunter' && !s.alive && !s.skillUsed && !(s.deadAt && s.deadAt.reason === 'poison');
  const hunterPoisoned = s.role === 'hunter' && !s.alive && s.deadAt && s.deadAt.reason === 'poison';
  showModal(`
    <div class="sheet">
      <div class="sheet-head">
        <div class="sheet-seat">${n} 号</div>
        <span class="tag ${s.alive ? 'alive' : 'dead'}">${s.alive ? '存活' : (dr ? dr.icon + ' ' + dr.label : '已出局')}</span>
      </div>
      <div class="role-line">
        ${g.showRoles
          ? `${info.icon} <b>${info.name}</b> · ${info.evil ? '狼人阵营' : '好人阵营'}${s.role === 'hunter' ? (s.skillUsed ? ' · 已开过枪' : '') : ''}${(s.guardRound === g.round && s.alive) ? ' · 🛡 本回合被守卫守护' + (s.guardUsed ? '（已挡过）' : '') : ''}${(s.antidoteRound === g.round && s.alive) ? ' · 💊 本回合被解药救' + (s.antidoteUsed ? '（已救回）' : '') : ''}${dr ? ' · 出局方式：' + dr.icon + ' ' + dr.label + '（第 ' + s.deadAt.round + ' 天）' : ''}`
          : '身份已隐藏（点座位图右上角可显示全部身份）'}
      </div>
      ${canHunterShoot
        ? `<button class="btn block" data-act="hunter-again" data-n="${n}">🏹 猎人发动技能（选择带走一人）</button>` : ''}
      ${hunterPoisoned ? '<p class="hint sm">被女巫毒杀的猎人不能发动技能。</p>' : ''}
      ${s.role === 'witch' ? `
        <div class="potion-box">
          <div class="potion-line">💊 解药：<b class="${g.potion.antidote ? 'ok-text' : 'bad-text'}">${g.potion.antidote ? '还有' : '已用完'}</b> · ☠️ 毒药：<b class="${g.potion.poison ? 'ok-text' : 'bad-text'}">${g.potion.poison ? '还有' : '已用完'}</b></div>
          <div class="potion-line">💊 本回合解药救：<b class="${savedByWitch ? 'ok-text' : 'dim'}">${savedByWitch ? savedByWitch.n + ' 号' + (savedByWitch.antidoteUsed ? '（已生效救回）' : '（狼刀时生效；同守同救会失效）') : '未选'}</b></div>
          <div class="sheet-actions">
            <button class="btn" data-act="set-antidote" data-n="${n}">${savedByWitch ? '💊 更换解药救的人' : '💊 选择解药救的人'}</button>
            <button class="btn ghost" data-act="clear-antidote" data-n="${n}" ${savedByWitch ? '' : 'disabled'}>取消解药对象</button>
            <button class="btn ${g.potion.antidote ? '' : 'ok'}" data-act="potion" data-kind="antidote" data-n="${n}">${g.potion.antidote ? '标记解药已用' : '恢复解药'}</button>
            <button class="btn ${g.potion.poison ? '' : 'ok'}" data-act="potion" data-kind="poison" data-n="${n}">${g.potion.poison ? '标记毒药已用' : '恢复毒药'}</button>
          </div>
          <p class="hint sm">规则：解药救的人与守卫守护的人是同一个 → 同守同救，两个效果都失效；毒药毒中守卫守护的人 → 守卫挡下毒药（被毒者不死），只有女巫被反噬死亡。</p>
        </div>` : ''}
      <button class="btn block" data-act="sheet-peek" data-n="${n}">👁 查看身份牌（按住屏幕才显示）</button>
      ${s.alive
        ? `<button class="btn block" data-act="sheet-guard" data-n="${n}">${s.guardRound === g.round ? '🛡 取消本回合守卫守护' : '🛡 标记本回合被守卫守护（挡一次狼刀）'}</button>` : ''}
      ${s.alive
        ? `<div class="death-box">
            <div class="death-title">出局方式 <small>点哪个就按哪种方式出局</small></div>
            <div class="sheet-actions">
              ${Object.entries(DEATH_REASONS).map(([k, r]) => `<button class="btn death-btn" data-act="sheet-out" data-reason="${k}" data-n="${n}">${r.icon} ${r.label}</button>`).join('')}
            </div>
            <p class="hint sm">🐺狼刀 / 🧪毒杀 算昨晚死亡（进播报死讯）；守卫只挡狼刀；被毒杀的猎人不能开枪。</p>
          </div>`
        : `<button class="btn block" data-act="sheet-in" data-n="${n}">♻ 恢复存活</button>`}
      <button class="btn ghost block" data-act="modal-close">关闭</button>
    </div>`);
}

function openPeek(n) {
  const g = state.game, s = g.seats[n - 1], info = ROLES[s.role];
  showModal(`
    <div class="peek">
      <div class="peek-top">
        <span class="peek-seat">${n} 号</span>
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
    const up = () => {
      peek.classList.remove('on');
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  stage.addEventListener('contextmenu', (e) => e.preventDefault());
}

let pickMode = 'vote', pickHunter = 0;
function openPick(mode) {
  pickMode = mode;
  const g = state.game;
  const alive = g.seats.filter((s) => s.alive && (mode !== 'guard' || s.n !== (g.guardPrev || 0)));
  const title = mode === 'vote' ? '投票放逐' : mode === 'guard' ? '🛡 守卫 · 选择本回合守护对象' : mode === 'antidote' ? '💊 女巫解药 · 选择被救的玩家' : '🏹 猎人开枪 · 选择带走一名玩家';
  showModal(`
    <div class="sheet">
      <div class="sheet-head">
        <div class="sheet-seat">${title}</div>
        <span class="tag">选一名存活玩家</span>
      </div>
      <div class="pick-grid">
        ${alive.map((s) => `<button class="pick" data-act="pick-out" data-n="${s.n}">
          <b>${s.n}</b><span>${g.showRoles ? ROLES[s.role].icon + ROLES[s.role].name : ''}</span>
        </button>`).join('') || '<p class="hint">没有存活玩家</p>'}
      </div>
      <button class="btn ghost block" data-act="modal-close">取消</button>
    </div>`);
}

function openNewGame() {
  showModal(`
    <div class="sheet">
      <h3>重新开局？</h3>
      <p class="hint">重新发牌会丢弃当前的身份分配和出局记录。</p>
      <div class="sheet-actions">
        <button class="btn ghost" data-act="modal-close">取消</button>
        <button class="btn danger" data-act="do-restart">重新发牌</button>
      </div>
      <button class="btn ghost block" data-act="do-setup">返回设置（改人数 / 角色）</button>
    </div>`);
}

/* ============================================================
 * 入口与事件
 * ============================================================ */
function render() {
  if (state.view === 'game' && state.game) renderGame();
  else renderSetup();
}

document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'modal') { closeModal(); return; }
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const n = Number(el.dataset.n || 0);

  switch (act) {
    /* ---- 设置页 ---- */
    case 'seats': {
      const c = state.config;
      const next = c.seats + Number(el.dataset.delta);
      if (next < 6 || next > 18) return;
      const specials = c.seer + c.witch + c.hunter + c.guard + c.idiot;
      if (next < c.wolf + (c.whitewolf || 0) + specials) { toast('先把狼人或神职减少，再减少人数'); return; }
      c.seats = next; saveState(); renderSetup(); break;
    }
    case 'cfg': {
      const c = state.config, key = el.dataset.role, delta = Number(el.dataset.delta);
      const rule = CONFIG_ROLES.find((r) => r.key === key);
      const next = c[key] + delta;
      if (next < rule.min || next > rule.max) return;
      const specials = c.seer + c.witch + c.hunter + c.guard + c.idiot;
      const villagers = c.seats - c.wolf - (c.whitewolf || 0) - specials;
      if (key !== 'wolf' && key !== 'whitewolf' && delta > 0 && villagers <= 0) { toast('没有空位了，先增加人数或减少狼人'); return; }
      c[key] = next; saveState(); renderSetup(); break;
    }
    case 'preset': {
      const p = PRESETS[Number(el.dataset.i)];
      if (!p) return;
      const { name, ...cfg } = p;
      state.config = { whitewolf: 0, ...cfg };
      saveState(); renderSetup(); break;
    }
    case 'start': deal(); break;

    /* ---- 主持人页 ---- */
    case 'seat': openSeatSheet(n); break;
    case 'sheet-peek': closeModal(); openPeek(n); break;
    case 'sheet-out': closeModal(); markOut(n, el.dataset.reason || ''); break;
    case 'sheet-in': closeModal(); markAlive(n); break;
    case 'toggle-roles': {
      const g = state.game;
      g.showRoles = !g.showRoles;
      saveState(); updateSeats();
      toast(g.showRoles ? '身份已显示（仅主持人可见）' : '身份已隐藏');
      break;
    }
    case 'new-game': openNewGame(); break;
    case 'do-restart': deal(); break;
    case 'do-setup': closeModal(); state.view = 'setup'; saveState(); render(); break;
    case 'next-step': nextStep(); break;
    case 'prev-step': prevStep(); break;
    case 'replay': { const seq = arrivalSeq(); if (seq.length) Sound.play(seq); break; }
    case 'announce-death': announceDeath(); break;
    case 'announce-peace': Sound.play('peace'); break;
    case 'open-vote': openPick('vote'); break;
    case 'pick-out': {
      const mode = pickMode, hn = pickHunter;
      closeModal();
      if (mode === 'hunter') killByHunter(n, hn);
      else if (mode === 'guard') setGuard(n);
      else if (mode === 'antidote') setAntidote(n);
      else {
        // 放逐出局：标记出局（放逐）→ 播“X 号 被放逐出局，是否发动技能，请发表遗言”；若被放逐的是猎人再弹猎人界面
        markOut(n, 'vote');
        Sound.play(['num_' + n, 'exiled_out']);
        promptHunter([n], { silent: true });
      }
      break;
    }
    case 'guard-pick': openPick('guard'); break;
    case 'set-antidote': openPick('antidote'); break;
    case 'clear-antidote': clearAntidote(); break;
    case 'sheet-guard': {
      const g = state.game, s = g.seats[n - 1];
      if (!s) break;
      if (s.guardRound === g.round) clearGuard(n); else setGuard(n);
      break;
    }
    case 'hunter-open': pickHunter = n; openPick('hunter'); break;
    case 'hunter-skip': hunterSkip(n); break;
    case 'hunter-again': { const g = state.game; closeModal(); openHunterPrompt(g.seats[n - 1]); break; }
    case 'potion': {
      const g = state.game;
      if (!g.potion) g.potion = { antidote: true, poison: true };
      const k = el.dataset.kind === 'poison' ? 'poison' : 'antidote';
      g.potion[k] = !g.potion[k];
      saveState();
      updateSeats();
      openSeatSheet(n);
      toast(`${k === 'poison' ? '☠️ 毒药' : '💊 解药'}：${g.potion[k] ? '还有' : '已用完'}`);
      break;
    }
    case 'voice': Sound.play(el.dataset.id); break;
    case 'stop-voice': Sound.stop(); break;
    case 'modal-close': closeModal(); break;
    default: break;
  }
});

/* 顶部音频状态按钮：点击测试声音 */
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
    $$('#flowBody .voice-btn').forEach((b) => b.classList.toggle('playing', !!id && b.dataset.id === id));
  });
})();

render();
