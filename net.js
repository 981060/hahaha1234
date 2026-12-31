/* 联机层：PeerJS（WebRTC 数据通道）
 * 主持人端（公共屏幕 / 主持人控制台）用固定 Peer id = 前缀 + 房号，等待手机连入；
 * 玩家端扫码打开 player.html?r=房号，自动连接到主持人，断线会自动重连。
 * 语音 / 状态全部走这条点对点通道，不经过任何服务器；PeerJS 公共服务只负责牵线。
 */
'use strict';

const Net = (() => {
  const PREFIX = 'wwj-';
  const ICE = {
    iceServers: [
      { urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
    ],
  };
  const CHARS = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  function rndRoom(len) {
    const a = new Uint8Array(len);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
    else for (let i = 0; i < len; i++) a[i] = (Math.random() * 256) | 0;
    return Array.from(a, (n) => CHARS[n % CHARS.length]).join('');
  }
  const newRoom = () => rndRoom(5);
  const cleanRoom = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 8);

  /* ---------------- 主持人端 ---------------- */
  function createHost({ room, onStatus, onPeerOpen, onPeerClose, onMessage, onRoomChange }) {
    let peer = null, curRoom = room, closedByUs = false;
    const conns = new Map();

    function open() {
      try { if (peer) peer.destroy(); } catch (e) {}
      peer = new Peer(PREFIX + curRoom, { config: ICE });

      peer.on('open', () => onStatus && onStatus(true));

      peer.on('connection', (conn) => {
        const id = conn.peer;
        conn.on('open', () => { conns.set(id, conn); onPeerOpen && onPeerOpen(id, conn); });
        conn.on('data', (msg) => onMessage && onMessage(id, msg));
        const drop = () => { if (conns.get(id) === conn) conns.delete(id); onPeerClose && onPeerClose(id); };
        conn.on('close', drop);
        conn.on('error', drop);
      });

      peer.on('disconnected', () => {
        onStatus && onStatus(false);
        // 与信令服务器断线不影响已连上的手机，只是新玩家暂时进不来
        if (!closedByUs && peer && !peer.destroyed) {
          setTimeout(() => {
            if (closedByUs || !peer || peer.destroyed) return;
            if (!peer.open) { try { peer.reconnect(); } catch (e) {} }
          }, 1500);
        }
      });

      peer.on('error', (err) => {
        const type = err && err.type;
        if (type === 'unavailable-id') {
          // 房号撞了（极少见）→ 换一个房号，二维码会刷新
          curRoom = newRoom();
          onRoomChange && onRoomChange(curRoom);
          open();
          return;
        }
        onStatus && onStatus(false);
        if (type !== 'peer-unavailable' && !closedByUs) {
          setTimeout(() => {
            if (closedByUs || !peer || peer.destroyed) return;
            if (!peer.open) open();
          }, 2500);
        }
      });
    }
    open();

    return {
      get room() { return curRoom; },
      send(peerId, msg) {
        const c = conns.get(peerId);
        if (c && c.open) { try { c.send(msg); return true; } catch (e) {} }
        return false;
      },
      destroy() { closedByUs = true; conns.clear(); try { peer && peer.destroy(); } catch (e) {} },
    };
  }

  /* ---------------- 玩家端 ---------------- */
  function createPlayer({ room, onOpen, onClose, onMessage, onStatus }) {
    const curRoom = cleanRoom(room);
    let peer = null, conn = null, retryTimer = null, lastSeen = 0, opened = false, dead = false;

    function schedule(ms) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(start, ms);
    }

    function start() {
      if (dead) return;
      clearTimeout(retryTimer);
      try { if (peer) peer.destroy(); } catch (e) {}
      peer = new Peer({ config: ICE });
      peer.on('open', () => {
        if (dead) return;
        conn = peer.connect(PREFIX + curRoom, { reliable: true, serialization: 'json' });
        conn.on('open', () => {
          opened = true; lastSeen = Date.now();
          onStatus && onStatus(true);
          onOpen && onOpen();
        });
        conn.on('data', (msg) => {
          lastSeen = Date.now();
          if (!msg || msg.t === 'ping') return;
          onMessage && onMessage(msg);
        });
        conn.on('close', () => { if (opened) { opened = false; onClose && onClose(); } schedule(1500); });
        conn.on('error', () => {});
      });
      peer.on('error', (err) => {
        const type = err && err.type;
        if (type === 'peer-unavailable') { onStatus && onStatus('room'); schedule(2000); }
        else { onStatus && onStatus(false); schedule(2500); }
      });
    }

    start();

    // 心跳 + 掉线重连（手机锁屏后回来最常见）
    setInterval(() => {
      if (dead) return;
      if (document.hidden) return;
      if (!opened) return;
      if (Date.now() - lastSeen > 12000) { start(); return; }
      try { conn && conn.open && conn.send({ t: 'ping' }); } catch (e) {}
    }, 4000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && opened && Date.now() - lastSeen > 6000) start();
      if (!document.hidden && !opened) schedule(200);
    });

    return {
      room: curRoom,
      send(msg) { if (conn && conn.open) { try { conn.send(msg); return true; } catch (e) {} } return false; },
      isOpen: () => !!opened,
      reconnect() { schedule(50); },
      destroy() { dead = true; clearTimeout(retryTimer); try { peer && peer.destroy(); } catch (e) {} },
    };
  }

  return { newRoom, cleanRoom, iceServers: ICE.iceServers, createHost, createPlayer, PREFIX };
})();
