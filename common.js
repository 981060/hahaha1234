/* 公共基础：工具函数、角色数据、法官语音清单、语音引擎（Web Audio）
 * 被 judge.js（单设备法官助手）、host.js（联机主持人端）、player.js（玩家手机端）共用。
 */
'use strict';

/* ============================================================
 * 小工具
 * ============================================================ */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
const esc = (v) => String(v).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function toast(msg) {
  const t = $('#toast'); if (!t) return;
  t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2200);
}

/* ============================================================
 * 角色数据
 * ============================================================ */
const ROLES = {
  wolf:     { name: '狼人',   evil: true,  icon: '🐺', desc: '夜晚与队友商量后击杀一名玩家，白天要伪装成好人。' },
  whitewolf:{ name: '白狼王', evil: true,  icon: '👑', desc: '狼人阵营，夜晚和狼人一起行动；白天可以翻牌自爆并带走一名玩家，自爆后立即进入黑夜。' },
  seer:     { name: '预言家', evil: false, icon: '🔮', desc: '每晚可以查验一名玩家的阵营：好人 或 狼人。' },
  witch:    { name: '女巫',   evil: false, icon: '🧪', desc: '有一瓶解药一瓶毒药，每晚最多用一瓶；毒药可毒死任意玩家。' },
  hunter:   { name: '猎人',   evil: false, icon: '🏹', desc: '被狼人杀死或被放逐时可以开枪带走一名玩家（被毒杀不能开枪）。' },
  guard:    { name: '守卫',   evil: false, icon: '🛡️', desc: '每晚守护一名玩家，被守护者当夜不会被狼人杀死；可以守自己。' },
  idiot:    { name: '白痴',   evil: false, icon: '🤡', desc: '被投票放逐时可以翻牌免于出局，但之后不能再投票。' },
  villager: { name: '平民',   evil: false, icon: '👤', desc: '没有夜间技能，靠白天的发言和投票找出狼人。' },
};
/* 狼人阵营（夜晚一起睁眼投票）的角色 */
const isWolfRole = (role) => role === 'wolf' || role === 'whitewolf';

const CONFIG_ROLES = [
  { key: 'wolf',  label: '狼人',   min: 1, max: 8 },
  { key: 'whitewolf', label: '白狼王', min: 0, max: 1 },
  { key: 'seer',  label: '预言家', min: 0, max: 1 },
  { key: 'witch', label: '女巫',   min: 0, max: 1 },
  { key: 'hunter',label: '猎人',   min: 0, max: 1 },
  { key: 'guard', label: '守卫',   min: 0, max: 1 },
  { key: 'idiot', label: '白痴',   min: 0, max: 1 },
];

const PRESETS = [
  { name: '6 人',  seats: 6,  wolf: 2, whitewolf: 0, seer: 1, witch: 1, hunter: 0, guard: 0, idiot: 0 },
  { name: '8 人',  seats: 8,  wolf: 2, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 0, idiot: 0 },
  { name: '9 人',  seats: 9,  wolf: 3, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 0, idiot: 0 },
  { name: '10 人', seats: 10, wolf: 3, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 0 },
  { name: '12 人', seats: 12, wolf: 4, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 1 },
  { name: '12 人·白狼王', seats: 12, wolf: 3, whitewolf: 1, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 1 },
  { name: '13 人', seats: 13, wolf: 4, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 1 },
  { name: '14 人', seats: 14, wolf: 5, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 1 },
  { name: '15 人', seats: 15, wolf: 4, whitewolf: 0, seer: 1, witch: 1, hunter: 1, guard: 1, idiot: 1 },
];

/* 法官专用语音清单（id 对应 audio/<id>.wav） */
const VOICES = [
  { g: 'night', id: 'night_start',  label: '天黑请闭眼',           full: '天黑请闭眼' },
  { g: 'night', id: 'vigil',        label: '所有人闭眼·别出声',    full: '天黑请闭眼，请所有玩家闭眼，不要发出声音' },
  { g: 'night', id: 'guard',        label: '守卫请睁眼',           full: '守卫请睁眼，请选择你要守护的玩家' },
  { g: 'night', id: 'guard_close',  label: '守卫请闭眼',           full: '守卫请闭眼' },
  { g: 'night', id: 'wolf',         label: '狼人请睁眼',           full: '狼人请睁眼，请确认你的队友，并选择今晚要击杀的目标' },
  { g: 'night', id: 'wolf_later',   label: '狼人请睁眼（第2夜起）', full: '狼人请睁眼，请选择今晚要击杀的目标（第2夜起不再说请确认队友）' },
  { g: 'night', id: 'wolf_kill',    label: '狼人确认击杀目标',     full: '请狼人确认今晚要击杀的目标' },
  { g: 'night', id: 'wolf_close',   label: '狼人请闭眼',           full: '狼人请闭眼' },
  { g: 'night', id: 'witch',        label: '女巫请睁眼',           full: '女巫请睁眼，今晚死亡的玩家是他，你要使用解药吗' },
  { g: 'night', id: 'witch_open',   label: '女巫请睁眼（短）',     full: '女巫请睁眼' },
  { g: 'night', id: 'witch_die',    label: '昨夜他死了·是否用解药/毒药', full: '昨夜他死了，请问是否使用解药，是否使用毒药' },
  { g: 'night', id: 'witch_nodie',  label: '（备用）昨夜无人死亡·毒药', full: '昨夜没有人死亡，请问是否使用毒药' },
  { g: 'night', id: 'witch_poison', label: '要使用毒药吗',         full: '你要使用毒药吗' },
  { g: 'night', id: 'witch_close',  label: '女巫请闭眼',           full: '女巫请闭眼' },
  { g: 'night', id: 'seer',         label: '预言家请睁眼',         full: '预言家请睁眼，请选择你要查验的玩家' },
  { g: 'night', id: 'seer_close',   label: '预言家请闭眼',         full: '预言家请闭眼' },
  { g: 'night', id: 'hunter',       label: '猎人请睁眼',           full: '猎人请睁眼，你可以开枪带走一名玩家' },
  { g: 'night', id: 'hunter_close', label: '猎人请闭眼',           full: '猎人请闭眼' },
  { g: 'day',   id: 'day',          label: '天亮了，请睁眼',       full: '天亮了，请大家睁眼' },
  { g: 'day',   id: 'peace',        label: '平安夜',               full: '昨晚是平安夜，没有玩家死亡' },
  { g: 'day',   id: 'death',        label: '昨晚死亡的玩家是…',    full: '昨晚死亡的玩家是（后面会自动接号码语音）' },
  { g: 'day',   id: 'speech',       label: '请依次发言',           full: '请各位玩家依次发言' },
  { g: 'day',   id: 'speech_one',   label: '请一号玩家发言',       full: '请一号玩家开始发言' },
  { g: 'day',   id: 'vote',         label: '请投票',               full: '请投票，选出你要放逐的玩家' },
  { g: 'day',   id: 'vote_end',     label: '投票结束',             full: '投票结束，请等待结果' },
  { g: 'day',   id: 'last_words',   label: '请出局玩家发表遗言',   full: '请出局的玩家发表遗言' },
  { g: 'day',   id: 'exile',        label: '你已被放逐·请留遗言',  full: '你已被放逐，请发表遗言' },
  { g: 'day',   id: 'quiet',        label: '请保持安静',           full: '请保持安静' },
  { g: 'skill', id: 'hunter_die',   label: '猎人出局·是否发动技能', full: '猎人已出局，是否发动技能，带走一名玩家' },
  { g: 'skill', id: 'hunter_ask',   label: '是否发动技能（死讯后接）', full: '是否发动技能（播报死讯后自动接这句）' },
  { g: 'skill', id: 'hunter_shoot', label: '猎人发动技能·带走了…',  full: '猎人发动技能，带走了（后面会自动接号码语音）' },
  { g: 'skill', id: 'hunter_skip',  label: '猎人放弃开枪',         full: '猎人放弃开枪' },
  { g: 'skill', id: 'explode',      label: '白狼王自爆·带走了…',   full: '白狼王自爆，带走了（后面会自动接号码语音）' },
  { g: 'skill', id: 'exiled_out',   label: '被放逐出局·是否发动技能·请发表遗言', full: '被放逐出局，是否发动技能，请发表遗言（前面会自动接号码语音）' },
  { g: 'other', id: 'sheriff_signup', label: '警长竞选开始',       full: '警长竞选开始，请想要竞选警长的玩家举手' },
  { g: 'other', id: 'sheriff_speech', label: '警长候选人发言',     full: '请警长候选人依次发言' },
  { g: 'other', id: 'sheriff_vote',   label: '为警长投票',         full: '请为警长候选人投票' },
  { g: 'other', id: 'reveal',       label: '请查看身份牌',         full: '请各位玩家查看自己的身份牌' },
  { g: 'other', id: 'wake',         label: '请该玩家睁眼',         full: '请该玩家睁眼' },
  { g: 'other', id: 'close',        label: '请闭眼',               full: '请闭眼' },
  { g: 'other', id: 'end',          label: '游戏结束·感谢参与',   full: '游戏已经结束，感谢各位参与' },
];
const VOICE_LABEL = {};
VOICES.forEach((v) => { VOICE_LABEL[v.id] = v.label; });
for (let i = 1; i <= 18; i++) VOICE_LABEL['num_' + i] = i + ' 号';

/* ============================================================
 * 音频引擎（手机能听见的关键）
 *  - 用 Web Audio 播放：第一次触摸/点击就解锁 AudioContext（iOS/Android 都要求手势）
 *  - 音量用 GainNode 控制（iOS 上 <audio>.volume 无效）
 *  - 切后台再回来会重新 resume
 *  - fetch 失败（例如直接双击打开 file://）自动退回 <audio> 元素播放
 *  - 语音按需加载并缓存，播完自动释放
 * ============================================================ */
const Sound = (() => {
  const BASE = 'audio/';
  let ctx = null, master = null;
  let cur = null, token = 0, volume = 0.9;
  let elAudio = null, playing = null;
  const buffers = new Map(), loading = new Map(), failed = new Set();
  const playListeners = new Set(), stateListeners = new Set();

  function emitPlay() { playListeners.forEach((fn) => { try { fn(playing); } catch (e) {} }); }
  function emitState() { const s = status(); stateListeners.forEach((fn) => { try { fn(s); } catch (e) {} }); }

  function getCtx() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try {
      ctx = new AC();
      master = ctx.createGain();
      master.gain.value = volume;
      master.connect(ctx.destination);
      ctx.onstatechange = () => { emitState(); runPreload(); };
    } catch (e) { ctx = null; }
    return ctx;
  }
  function status() {
    if (!(window.AudioContext || window.webkitAudioContext)) return 'unsupported';
    // 注意：不给 status() 创建 AudioContext，iOS 要求在用户手势里创建
    return ctx && ctx.state === 'running' ? 'ready' : 'locked';
  }
  function onState(fn) { stateListeners.add(fn); fn(status()); }
  function onChange(fn) { playListeners.add(fn); fn(playing); }

  let unlockedOnce = false;
  function unlock() {
    const c = getCtx(); if (!c) { emitState(); return; }
    if (c.state !== 'running') { try { c.resume(); } catch (e) {} }
    if (!unlockedOnce) {
      unlockedOnce = true;
      // 1 采样静音 buffer：iOS Safari 上这一步能让 AudioContext 真正进入 running
      try {
        const b = c.createBuffer(1, 1, 22050);
        const s = c.createBufferSource();
        s.buffer = b; s.connect(c.destination); s.start(0);
      } catch (e) {}
    }
    runPreload();
    setTimeout(emitState, 60);
  }
  ['pointerdown', 'touchstart', 'keydown', 'click'].forEach((t) =>
    window.addEventListener(t, unlock, { capture: true, passive: true }));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { stop(); return; }
    const c = getCtx(); if (c && c.state !== 'running') { try { c.resume(); } catch (e) {} }
    emitState();
  });

  function setVolume(v) {
    volume = Math.max(0, Math.min(1, Number(v) || 0));
    if (master) master.gain.value = volume;
    if (elAudio) { try { elAudio.volume = volume; } catch (e) {} }
  }

  function load(id) {
    if (buffers.has(id)) return Promise.resolve(buffers.get(id));
    if (failed.has(id)) return Promise.reject(new Error('failed'));
    if (loading.has(id)) return loading.get(id);
    const p = (async () => {
      const res = await fetch(BASE + id + '.wav');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const data = await res.arrayBuffer();
      const c = getCtx();
      if (!c) throw new Error('no audio context');
      const buf = await new Promise((resolve, reject) => {
        const ret = c.decodeAudioData(data, resolve, reject);
        if (ret && ret.then) ret.then(resolve, reject);
      });
      buffers.set(id, buf);
      return buf;
    })();
    loading.set(id, p);
    p.then(() => loading.delete(id), () => { loading.delete(id); failed.add(id); });
    return p;
  }

  async function ensureRunning() {
    const c = getCtx(); if (!c) return false;
    if (c.state === 'running') return true;
    try { c.resume(); } catch (e) {}
    try { await Promise.race([c.resume(), sleep(400)]); } catch (e) {}
    return c.state === 'running';
  }

  /* 用 <audio> 元素兜底播放（file:// 打开、或 Web Audio 被拦截时） */
  function playByElement(id, myToken) {
    return new Promise((resolve) => {
      if (myToken !== token) return resolve(false);
      let done = false;
      const a = new Audio(BASE + id + '.wav');
      a.preload = 'auto';
      try { a.volume = volume; } catch (e) {}
      elAudio = a;
      playing = id; emitPlay();
      const finish = () => {
        if (done) return; done = true;
        if (elAudio === a) elAudio = null;
        if (myToken === token && playing === id) { playing = null; emitPlay(); }
        resolve(true);
      };
      a.addEventListener('ended', finish);
      a.addEventListener('error', () => { toast('语音文件加载失败：audio/' + id + '.wav'); finish(); });
      cur = { el: true, cancel: () => { try { a.pause(); } catch (e) {} finish(); } };
      const p = a.play();
      if (p && p.catch) p.catch(() => { toast('还没解锁声音，请先点一下屏幕'); finish(); });
    });
  }

  async function playOne(id, myToken) {
    if (myToken !== token) return false;
    const c = getCtx();
    if (!c) return false;
    if (!(await ensureRunning())) {
      if (myToken !== token) return false;
      return playByElement(id, myToken);
    }
    if (myToken !== token) return false;
    let buf;
    try { buf = await load(id); } catch (e) { return playByElement(id, myToken); }
    if (myToken !== token) return false;
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return; done = true;
        if (cur && cur.src === src) cur = null;
        resolve();
      };
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(master);
      src.onended = finish;
      cur = { src, el: false, cancel: finish };
      playing = id; emitPlay();
      try { src.start(0); } catch (e) { finish(); }
    });
    return true;
  }

  function stop() {
    token++;
    if (cur) {
      try { if (cur.el) cur.cancel(); else cur.src.stop(); } catch (e) {}
      cur = null;
    }
    if (elAudio) { try { elAudio.pause(); } catch (e) {} elAudio = null; }
    if (playing !== null) { playing = null; emitPlay(); }
  }

  /* 返回 true = 整段播完；false = 被打断（stop / 又点了别的语音）
   * 数组里可以放数字表示停顿毫秒数，例如 ['wolf_close', 2000, 'witch_open', 'witch_die'] */
  async function playSeq(ids, gap = 180) {
    const list = Array.isArray(ids) ? ids.filter((x) => x !== null && x !== undefined && x !== '') : [ids];
    if (!list.length) return true;
    stop();
    const myToken = token;
    for (const id of list) {
      if (myToken !== token) return false;
      if (typeof id === 'number') { await sleep(id); continue; }
      await playOne(id, myToken);
      if (myToken !== token) return false;
      await sleep(gap);
    }
    if (myToken === token && playing !== null) { playing = null; emitPlay(); }
    return myToken === token;
  }

  /* 预加载：等音频解锁后再开始解码，避免在用户手势前创建 AudioContext */
  let preloadQueue = null, preloading = false;
  function preload(ids) {
    preloadQueue = ids;
    runPreload();
  }
  async function runPreload() {
    if (preloading || !preloadQueue || !ctx || ctx.state !== 'running') return;
    if (navigator.connection && navigator.connection.saveData) return;
    preloading = true;
    for (const id of preloadQueue) {
      if (buffers.has(id) || failed.has(id)) continue;
      try { await load(id); } catch (e) { /* file:// 下会失败，走 <audio> 元素兜底 */ }
    }
  }

  return {
    play: (ids) => { unlock(); return playSeq(ids); },
    stop, setVolume, unlock, status, onState, onChange, preload,
  };
})();

