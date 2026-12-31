/* 联机版 · 玩家手机端
 * 扫码打开 → 输入名字加入 → 只在需要行动时（守卫/狼人/女巫/预言家/猎人/投票）出现操作界面，
 * 其余时间显示「请闭眼」；身份只存在自己手机上，可随时按住查看。
 */
'use strict';

const params = new URLSearchParams(location.search);
let roomCode = Net.cleanRoom(params.get('r') || '');
const NAME_KEY = () => 'wwj-name-' + roomCode;
const TOKEN_KEY = () => 'wwj-token-' + roomCode;
const lastSeats = {}; // 记住上次座位号（断线回来显示用）

let V = null;             // 最新视图
let joined = false;
let denied = '';
let kicked = false;
let mySeat = 0, myName = localStorage.getItem('wwj-name-' + roomCode) || '';
let myToken = localStorage.getItem('wwj-token-' + roomCode) || '';
let net = null;
let wantJoin = false;      // 用户已点「加入」，等连接建立后自动发送
let sel = null;           // { key, kind, seat }
let sent = null;          // { key, seat }
let poisonOpen = false;   // 女巫：是否展开毒药选人
let explodeOpen = false;  // 白狼王：是否展开自爆选人
let explodeSel = 0;
let explodeSent = false;
let lastKey = '';

/* ============================================================
 * 屏幕
 * ============================================================ */
const $stage = () => $('#stage');

function connBadge(state) {
  const el = $('#connBadge'); if (!el) return;
  el.classList.remove('ready', 'locked');
  if (state === true) { el.classList.add('ready'); el.textContent = '● 已连接'; }
  else if (state === 'room') { el.classList.add('locked'); el.textContent = '找不到房间…'; }
  else { el.classList.add('locked'); el.textContent = '○ 连接中…'; }
}

function renderRoomScreen() {
  $('#app').innerHTML = `
    <section class="p-screen">
      <div class="p-join">
        <div class="p-logo">🐺</div>
        <h1>狼人杀</h1>
        <p class="hint">输入主持人屏幕上的房号</p>
        <input id="roomInput" class="p-input" maxlength="8" placeholder="例如：K9M2P" autocomplete="off" autocapitalize="characters" enterkeyhint="go">
        <button class="main big" data-act="enter-room">进入房间</button>
      </div>
    </section>`;
}

function renderJoinScreen() {
  if (!myName) myName = '玩家' + Math.floor(10 + Math.random() * 89);
  $('#app').innerHTML = `
    <section class="p-screen">
      <div class="p-join">
        <div class="p-logo">🐺</div>
        <h1>加入房间 <span class="p-room">${esc(roomCode)}</span></h1>
        <p class="hint">输入一个昵称，让法官和同桌认识你</p>
        <input id="nameInput" class="p-input" maxlength="10" placeholder="你的名字" value="${esc(myName)}" autocomplete="off" enterkeyhint="go">
        <button class="main big" data-act="join">加入游戏</button>
        <p class="hint sm">加入后会分配座位号；开始游戏后身份只显示在你的手机上。</p>
      </div>
    </section>`;
}

function renderDeniedScreen() {
  const text = denied === 'full' ? '房间人数已满（14 人）。' : denied === 'started' ? '游戏已经开始了，等下一局再加入吧。' : '无法加入房间。';
  $('#app').innerHTML = `
    <section class="p-screen">
      <div class="p-join">
        <div class="p-logo">😶</div>
        <h1>加入失败</h1>
        <p class="hint">${text}</p>
        <button class="btn big block" data-act="retry-join">重新加入</button>
      </div>
    </section>`;
}

function renderKicked() {
  $('#app').innerHTML = `
    <section class="p-screen">
      <div class="p-join">
        <div class="p-logo">👋</div>
        <h1>已被移出房间</h1>
        <p class="hint">请重新扫码加入。</p>
        <button class="btn big block" data-act="retry-join">重新加入</button>
      </div>
    </section>`;
}

/* ============================================================
 * 游戏界面
 * ============================================================ */
const curKey = () => (V ? [V.round, V.step, V.prompt && V.prompt.type, (V.prompt && V.prompt.kind) || ''].join('|') : '');

function renderWaiting() {
  $('#app').innerHTML = `
    <section class="p-screen">
      <div class="p-join">
        <div class="p-logo">🙋</div>
        <h1>已加入 <span class="p-room">${esc(roomCode)}</span></h1>
        <p class="hint">已连接，等待主持人发牌…</p>
      </div>
    </section>`;
}

function renderGame() {
  if (!V) { renderWaiting(); return; }
  const you = V.you, players = V.players || [];
  const p = V.prompt || { type: 'wait', text: '等待中…' };

  // 玩家状态变化（比如有人出局）时，本地选择作废
  const key = curKey();
  if (key !== lastKey) { lastKey = key; sel = null; sent = null; poisonOpen = false; explodeOpen = false; explodeSel = 0; }

  document.body.classList.toggle('night-on', p.type === 'close');

  $('#app').innerHTML = `
    <section class="p-game">
      <div class="p-bar">
        <span class="p-chip seat">${you.seat} 号</span>
        <span class="p-chip">${esc(you.name)}</span>
        <span class="p-chip ${you.alive ? 'alive' : 'dead'}">${you.alive ? '存活' : '已出局'}</span>
        <span class="p-chip">${V.phase === 'night' ? '第 ' + V.round + ' 夜' : V.phase === 'over' ? '结束' : '第 ' + V.round + ' 天'}</span>
        <button class="p-chip hold-role" data-hold="role">👁 按住看身份</button>
      </div>
      <div class="p-stage" id="stage">${promptHTML(V, p, players)}</div>
      ${explodeHTML(V)}
    </section>`;
}

/* 白狼王：白天随时可以翻牌自爆并带走一人 */
function explodeHTML(v) {
  const ex = v.explode;
  if (!ex || !ex.avail) return '';
  if (explodeSent) {
    return `<div class="p-card center danger-card"><div class="p-icon">💥</div><h2>已自爆</h2><p class="hint">已带走 ${seatText(explodeSel, v.players)}，等待进入黑夜…</p></div>`;
  }
  if (!explodeOpen) {
    return `<button class="btn danger block explode-btn" data-act="explode-open">💥 白狼王自爆（带走一名玩家）</button>`;
  }
  return `<div class="p-card danger-card">
    <div class="p-icon">💥</div>
    <h2>白狼王自爆</h2>
    <p class="hint">你会立刻出局，并带走一名玩家；随后立即进入黑夜（跳过今天剩下的发言 / 投票）。</p>
    <div class="p-grid">
      ${(ex.targets || []).map((t) => `<button class="p-target ${explodeSel === t.seat ? 'on' : ''}" data-act="explode-tap" data-seat="${t.seat}">
        <b>${t.seat}</b><span>${esc(t.name)}</span>
      </button>`).join('')}
    </div>
    <div class="p-confirm big-confirm">
      <button class="main danger" data-act="explode-confirm" ${explodeSel ? '' : 'disabled'}>${explodeSel ? `💥 自爆并带走 ${seatText(explodeSel, v.players)}` : '先点上面的座位'}</button>
    </div>
    <button class="btn ghost block" data-act="explode-cancel">取消</button>
  </div>`;
}

function seatText(seat, players) {
  const p = (players || (V && V.players) || []).find((x) => x.seat === Number(seat));
  return p ? `${p.seat} 号 ${esc(p.name)}` : `${seat} 号`;
}

function promptHTML(v, p, players) {
  const key = curKey();
  switch (p.type) {
    case 'lobby':
      return `<div class="p-card center">
        <div class="p-big">🙋</div>
        <h2>已加入</h2>
        <p>你是 <b>${v.you.seat} 号</b></p>
        <p class="hint">等待主持人开始游戏…</p>
      </div>`;

    case 'close':
      return `<div class="p-card center night">
        <div class="p-moon">🌙</div>
        <h2>${esc(p.text || '请闭眼')}</h2>
        <p class="hint">${esc(p.sub || '请闭眼，不要出声，等待法官指示')}</p>
      </div>`;

    case 'wait':
      return `<div class="p-card center">
        <div class="p-big">⏳</div>
        <p>${esc(p.text || '等待中…')}</p>
      </div>`;

    case 'dawn':
    case 'day': {
      const deaths = p.deaths || [];
      return `<div class="p-card center ${p.type === 'day' ? '' : 'day-card'}">
        <div class="p-big">${p.type === 'day' ? '💬' : '☀️'}</div>
        <h2>${esc(p.title || '天亮了')}</h2>
        ${deaths.length
          ? `<p class="hint">${p.type === 'dawn' ? '昨晚死亡' : '昨晚死亡'}</p><div class="p-deaths">${deaths.map((d) => `<span>${d.seat} 号 ${esc(d.name)}</span>`).join('')}</div>`
          : `<p class="p-peace">🕊️ 昨晚是平安夜，没有玩家死亡</p>`}
        ${p.text ? `<p class="hint">${esc(p.text)}</p>` : ''}
      </div>`;
    }

    case 'result':
      return `<div class="p-card center">
        <div class="p-icon">${p.icon || 'ℹ️'}</div>
        <h2>${esc(p.title || '')}</h2>
        ${(p.lines || []).map((l) => `<p class="p-line">${esc(l)}</p>`).join('')}
        ${p.ack ? (p.acked
          ? `<p class="hint">已确认，请闭眼。</p>`
          : `<button class="main big" data-act="ack">知道了，闭眼</button>`) : ''}
      </div>`;

    case 'pick': {
      const chosen = p.chosen || (sent && sent.key === key ? sent.seat : 0);
      const mySel = sel && sel.key === key ? sel.seat : 0;
      const mates = p.mates
        ? `<div class="p-mates">${p.mates.map((m) => `<span class="mate ${m.alive ? '' : 'dead'} ${m.chosen ? 'done' : ''}">${m.seat} 号 ${esc(m.name)}${m.seat === v.you.seat ? '（你）' : ''}${m.chosen ? ' ✓' : ''}</span>`).join('')}</div>`
        : '';
      if (chosen) {
        return `<div class="p-card center">
          <div class="p-icon">${p.icon || '✅'}</div>
          <h2>${esc(p.title)}</h2>
          ${mates}
          <div class="p-chosen">你已选择 <b>${seatText(chosen, players)}</b></div>
          <p class="hint">等待主持人 / 其他玩家…</p>
        </div>`;
      }
      return `<div class="p-card">
        <div class="p-icon">${p.icon || '👆'}</div>
        <h2>${esc(p.title)}</h2>
        ${mates}
        <p class="hint">${esc(p.hint || '')}</p>
        <div class="p-grid">
          ${(p.targets || []).map((t) => `<button class="p-target ${mySel === t.seat ? 'on' : ''}" data-act="tap" data-seat="${t.seat}">
            <b>${t.seat}</b><span>${esc(t.name)}</span>
          </button>`).join('')}
        </div>
        <div class="p-confirm ${mySel ? '' : 'off'}">
          ${mySel ? `已选 <b>${seatText(mySel, players)}</b>` : '先点上面的座位'}
          <button class="main" data-act="confirm" ${mySel ? '' : 'disabled'}>${esc(p.confirm || '确认')}</button>
        </div>
        <p class="hint sm">确认后不能更改，请想好再点。</p>
      </div>`;
    }

    case 'witch': {
      const mySel = sel && sel.key === key ? sel.seat : 0;
      return `<div class="p-card">
        <div class="p-icon">🧪</div>
        <h2>${esc(p.title || '女巫请睁眼')}</h2>
        ${p.noAntidote
          ? `<p class="hint">你已没有解药，今晚只能选择是否使用毒药。</p>`
          : (p.killed
            ? `<p class="hint">今晚被狼人击杀的是</p><div class="p-killed">${seatText(p.killed, players)}</div>`
            : `<p class="hint">今晚没有人被狼人击杀。</p>`)}
        <div class="p-actions">
          ${p.canSave ? `<button class="btn ok block" data-act="save">💊 使用解药 · 救 ${seatText(p.killed, players)}</button>` : ''}
          ${p.canPoison && !poisonOpen ? `<button class="btn danger block" data-act="open-poison">☠️ 使用毒药</button>` : ''}
          ${!poisonOpen ? `<button class="btn ghost block" data-act="witch-none">今晚不用药</button>` : ''}
        </div>
        ${poisonOpen ? `
          <p class="hint">选择要毒杀的玩家（确认后不能更改）</p>
          <div class="p-grid">
            ${(p.targets || []).map((t) => `<button class="p-target ${mySel === t.seat ? 'on' : ''}" data-act="tap" data-seat="${t.seat}">
              <b>${t.seat}</b><span>${esc(t.name)}</span>
            </button>`).join('')}
          </div>
          <div class="p-confirm ${mySel ? '' : 'off'}">
            ${mySel ? `毒杀 <b>${seatText(mySel, players)}</b>` : '先点上面的座位'}
            <button class="main danger" data-act="confirm" ${mySel ? '' : 'disabled'}>确认毒杀</button>
          </div>
          <button class="btn ghost block" data-act="close-poison">返回</button>` : ''}
      </div>`;
    }

    case 'hunter': {
      const mySel = sel && sel.key === key ? sel.seat : 0;
      if (sent && sent.key === key) {
        return `<div class="p-card center">
          <div class="p-icon">🏹</div>
          <h2>已发动技能</h2>
          <div class="p-chosen">你带走了 <b>${seatText(sent.seat, players)}</b></div>
          <p class="hint">等待主持人 / 其他玩家…</p>
        </div>`;
      }
      return `<div class="p-card danger-card">
        <div class="p-icon">🏹</div>
        <h2>${esc(p.title || '你已出局（猎人）')}</h2>
        <p class="hint">${esc(p.text || '你可以开枪带走一名玩家。')}</p>
        <div class="p-grid">
          ${(p.targets || []).map((t) => `<button class="p-target ${mySel === t.seat ? 'on' : ''}" data-act="tap" data-seat="${t.seat}">
            <b>${t.seat}</b><span>${esc(t.name)}</span>
          </button>`).join('')}
        </div>
        <div class="p-confirm big-confirm ${mySel ? '' : 'off'}">
          <button class="main" data-act="confirm" ${mySel ? '' : 'disabled'}>${mySel ? `🔫 开枪带走 ${seatText(mySel, players)}` : '先点上面的座位'}</button>
        </div>
        <button class="btn ghost block" data-act="hunter-skip">放弃开枪</button>
        <p class="hint sm">如果今晚是被女巫毒杀，请点「放弃开枪」。</p>
      </div>`;
    }

    case 'over': {
      const win = v.winner;
      const goodWin = win === 'good';
      const iAmWolf = v.you.role === 'wolf';
      const iWin = (goodWin && !iAmWolf) || (!goodWin && iAmWolf);
      const info = v.you.role ? ROLES[v.you.role] : null;
      const reveal = (v.players || []).map((x) => `<span class="over-p">${x.seat} 号 ${esc(x.name)} ${x.alive ? '' : '（出局）'}</span>`).join('');
      return `<div class="p-card center over-card ${iWin ? 'win' : 'lose'}">
        <div class="p-big">${iWin ? '🏆' : '💀'}</div>
        <h2>你${iWin ? '赢' : '输'}了</h2>
        <p class="p-line">${goodWin ? '好人阵营获胜' : '狼人阵营获胜'}</p>
        <div class="p-role-line">你的身份：${info ? info.icon + ' ' + info.name : '—'}</div>
        <div class="over-players">${reveal}</div>
        <p class="hint">等待主持人开始下一局…</p>
      </div>`;
    }

    default:
      return `<div class="p-card center"><p class="hint">${esc(p.text || '等待中…')}</p></div>`;
  }
}

/* 按住查看身份 */
function showRoleOverlay() {
  if (!V || !V.you.role) return;
  const info = ROLES[V.you.role];
  const m = $('#modal');
  m.innerHTML = `<div class="peek hold-peek">
    <div class="peek-top"><span class="peek-seat">${V.you.seat} 号 · ${esc(V.you.name)}</span></div>
    <div class="peek-stage">
      <div class="peek-role ${info.evil ? 'evil' : 'good'} on">
        <div class="peek-icon">${info.icon}</div>
        <div class="peek-name">${info.name}</div>
        <div class="peek-team">${info.evil ? '狼 人 阵 营' : '好 人 阵 营'}</div>
        <p class="peek-desc">${info.desc}</p>
      </div>
    </div>
  </div>`;
  m.hidden = false;
  m.style.background = 'transparent';
}
function hideRoleOverlay() {
  const m = $('#modal');
  if (m && !m.hidden) { m.hidden = true; m.innerHTML = ''; m.style.background = ''; }
}

/* ============================================================
 * 事件
 * ============================================================ */
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el || el.disabled) return;
  const act = el.dataset.act;
  const seat = Number(el.dataset.seat || 0);

  switch (act) {
    case 'enter-room': {
      const v = Net.cleanRoom($('#roomInput').value);
      if (v.length < 4) { toast('房号不对，看看主持人屏幕上写的房号'); return; }
      roomCode = v;
      history.replaceState(null, '', '?r=' + encodeURIComponent(roomCode));
      myName = localStorage.getItem('wwj-name-' + roomCode) || '';
      myToken = localStorage.getItem('wwj-token-' + roomCode) || '';
      connect();
      break;
    }
    case 'join': {
      const input = $('#nameInput');
      myName = (input && input.value || '').trim().slice(0, 10) || myName || '玩家';
      localStorage.setItem('wwj-name-' + roomCode, myName);
      sendJoin();
      break;
    }
    case 'retry-join': { denied = ''; kicked = false; myToken = ''; localStorage.removeItem('wwj-token-' + roomCode); sendJoin(); break; }

    case 'tap': {
      if (!V) return;
      sel = { key: curKey(), seat };
      renderGame();
      break;
    }
    case 'confirm': {
      if (!V || !sel) return;
      const p = V.prompt || {};
      let kind = p.kind;
      if (p.type === 'hunter') kind = 'shoot';
      if (p.type === 'witch') kind = 'poison';
      if (!kind) return;
      sent = { key: curKey(), seat: sel.seat };
      sel = null;
      net.send({ t: 'act', kind, target: sent.seat });
      renderGame();
      break;
    }
    case 'save': net.send({ t: 'act', kind: 'save' }); break;
    case 'witch-none': net.send({ t: 'act', kind: 'witch_none' }); break;
    case 'open-poison': poisonOpen = true; sel = null; renderGame(); break;
    case 'close-poison': poisonOpen = false; sel = null; renderGame(); break;
    case 'hunter-skip': sent = { key: curKey(), seat: 0 }; net.send({ t: 'act', kind: 'shoot', target: 0 }); renderGame(); break;
    case 'ack': net.send({ t: 'act', kind: 'ack' }); break;
    case 'explode-open': explodeOpen = true; explodeSel = 0; explodeSent = false; renderGame(); break;
    case 'explode-tap': explodeSel = seat; renderGame(); break;
    case 'explode-cancel': explodeOpen = false; explodeSel = 0; renderGame(); break;
    case 'explode-confirm': {
      if (!explodeSel || !V || !V.explode) return;
      explodeSent = true;
      net.send({ t: 'act', kind: 'explode', target: explodeSel });
      renderGame();
      break;
    }
    default: break;
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    if ($('#roomInput')) $('[data-act="enter-room"]').click();
    else if ($('#nameInput')) $('[data-act="join"]').click();
  }
});

// 按住看身份
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest && e.target.closest('[data-hold="role"]')) { e.preventDefault(); showRoleOverlay(); }
});
['pointerup', 'pointercancel'].forEach((t) => document.addEventListener(t, hideRoleOverlay));
window.addEventListener('blur', hideRoleOverlay);

/* ============================================================
 * 联机
 * ============================================================ */
function sendJoin() {
  if (!net) { connect(); wantJoin = true; return; }
  if (!net.isOpen()) { wantJoin = true; net.reconnect(); toast('正在连接房间，连上就自动加入…'); return; }
  wantJoin = false;
  net.send({ t: 'join', name: myName, token: myToken || '' });
}

function connect() {
  $('#roomChip').textContent = '房间 ' + roomCode;
  renderJoinScreen();
  if (net) { net.destroy(); net = null; }

  net = Net.createPlayer({
    room: roomCode,
    onOpen() {
      connBadge(true);
      // 连接（或重连）后：用 token 回到自己的座位；如果刚点过「加入」也立即发送
      if (myToken || wantJoin || joined) {
        wantJoin = false;
        net.send({ t: 'join', name: myName, token: myToken || '' });
      }
    },
    onClose() { connBadge(false); },
    onStatus(s) { connBadge(s); },
    onMessage(msg) {
      if (!msg) return;
      if (msg.t === 'rehello') {
        // 主持人重新加载了页面，重新报一次身份（带 token 回到原座位）
        net.send({ t: 'join', name: myName, token: myToken || '' });
        return;
      }
      if (msg.t === 'joined') {
        joined = true; mySeat = msg.seat; myToken = msg.token;
        localStorage.setItem('wwj-token-' + roomCode, myToken);
        localStorage.setItem('wwj-name-' + roomCode, myName);
        renderGame();
      } else if (msg.t === 'view') {
        V = msg.v;
        if (!joined) { joined = true; mySeat = V.you.seat; }
        renderGame();
      } else if (msg.t === 'deny') {
        denied = msg.reason || ''; joined = false;
        renderDeniedScreen();
      } else if (msg.t === 'kicked') {
        kicked = true; joined = false; myToken = '';
        localStorage.removeItem('wwj-token-' + roomCode);
        renderKicked();
        net.destroy();
      }
    },
  });
}

/* 启动 */
if (roomCode) connect();
else renderRoomScreen();

/* 保持屏幕常亮（有的手机会自动熄屏导致掉线） */
(async () => {
  try {
    if ('wakeLock' in navigator) await navigator.wakeLock.request('screen');
  } catch (e) {}
})();
