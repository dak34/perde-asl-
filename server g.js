'use strict';
/*
  Perde sunucusu
  - Kadın ile erkeği eşleştirir, oda başına bir kademe motoru çalıştırır.
  - Tüm kararlar (süre, onay, hangi bilginin kime görüneceği) sunucuda verilir.
  - İstemci yalnızca sunucunun gönderdiği "state" görünümünü çizer.
  - Sohbet mesajları kalıcı saklanmaz. Yalnızca şikayet edilince son mesajlar kaydedilir.
*/
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
/* Yalnızca test için: süreleri küçültür. Yayında ayarlama. */
const SCALE = Number(process.env.TIME_SCALE) || 1;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

/* ---------- sabitler ---------- */
const OPTIONS = ['Kitap', 'Sahil yürüyüşü', 'Filtre kahve', 'Eski filmler', 'Fotoğraf', 'Yeni mekan keşfetmek', 'Konser', 'Seyahat', 'Plak dinlemek', 'Seramik', 'Yoga', 'Gece yürüyüşü', 'Kedi', 'Pilates', 'Dizi maratonu', 'Yemek yapmak', 'Müze gezmek', 'Koşu', 'Bisiklet', 'Kamp', 'Köpek', 'Satranç', 'Kutu oyunları', 'Podcast', 'Resim yapmak'];
const MAXPICK = 12;
const QUESTIONS = [
  'Hayatındaki en saçma korku ne?',
  'Bir günlüğüne herhangi bir şehirde yaşayabilsen neresi olurdu?',
  'Seni en çok güldüren şey nedir?',
  'Son zamanlarda öğrendiğin en tuhaf şey ne?',
  'Hafta sonu sabahı kusursuz bir plan neye benzer?',
  'Çocukken ne olmak isterdin?',
  'Bir şarkıyı sonsuza kadar dinleyebilsen hangisi olurdu?'
];
const NICKS = ['Gece Kuşu', 'Mavi Fener', 'Sessiz Martı', 'Pembe Bulut', 'Gizli Bahçe', 'Kayıp Yıldız', 'Yaramaz Kedi', 'Sakin Dalga', 'Uykucu Gölge', 'Meraklı Ceylan', 'Mor Rüzgar', 'Turuncu Balon', 'Yeşil Orman', 'Gümüş Ay', 'Sarı Fener', 'Kırmızı Şemsiye', 'Hafif Esinti', 'Eski Plak', 'Yolcu Bulut', 'Deniz Feneri'];
const AUTO_MSG = 'Neden benimle Instagramını paylaşmadın?';
const T = { CHAT0: 60, PICK: 20, DECIDE: 20, ENTRY: 20, LAST: 45, FLIRT: 180, EXT: 60 };
const VOICE_MAX_BYTES = 44 + 16000 * 2 * 7; // 16 kHz, mono, 16 bit, en fazla 7 saniye
const BAN_MS = 24 * 60 * 60 * 1000;
const STRIKES_FOR_BAN = 3;

/* ---------- kalıcı veri ---------- */
function loadJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA_DIR, file), 'utf8')); } catch (e) { return fallback; }
}
function saveJSON(file, obj) {
  try { fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(obj)); } catch (e) { console.error('kayıt hatası', e.message); }
}
const bans = loadJSON('bans.json', {});       // hid -> bitiş zamanı
const strikes = loadJSON('strikes.json', {}); // hid -> [şikayet eden hid'ler]
function hid(token) { return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16); }
function isBanned(token) {
  const until = bans[hid(token)];
  if (!until) return false;
  if (until < Date.now()) { delete bans[hid(token)]; saveJSON('bans.json', bans); return false; }
  return true;
}

/* ---------- bellek içi durum ---------- */
const users = new Map();   // token -> kullanıcı
const rooms = new Map();   // id -> oda
const queues = { f: [], m: [] };
const ipCount = new Map();

function newUser(token) {
  return {
    token, ws: null, ip: '', connected: false, gender: null, nick: '',
    room: null, lastRoom: null, queued: false, blocked: new Set(), dcTimer: null,
    lastMsg: 0, sentAudio: new Set(), seen: Date.now(),
    interests: [], pickDone: false, vote: null, answer: null, ig: null, handle: null, voiceSent: false
  };
}

/* ---------- yardımcılar ---------- */
function send(ws, obj) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); }
function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function randomNick(avoid) { for (;;) { const n = pick(NICKS); if (n !== avoid) return n; } }
function cleanHandle(v) { return String(v || '').trim().replace(/^@+/, ''); }
function validHandle(v) { return /^[A-Za-z0-9._]{1,30}$/.test(v); }
function otherOf(room, user) { return room.users[0] === user ? room.users[1] : room.users[0]; }
function idxOf(room, user) { return room.users.indexOf(user); }
function onlineCount() { let n = 0; users.forEach(u => { if (u.connected) n++; }); return n; }
function removeFromQueue(u) {
  ['f', 'm'].forEach(g => { const i = queues[g].indexOf(u); if (i >= 0) queues[g].splice(i, 1); });
  u.queued = false;
}

/* ---------- görünüm (istemciye giden veri) ---------- */
function viewFor(room, user) {
  const idx = idxOf(room, user);
  const other = otherOf(room, user);
  const v = {
    type: 'state',
    now: Date.now(),
    me: { nick: user.nick, gender: user.gender },
    partner: { nick: other.nick, gender: other.gender, connected: other.connected },
    stage: room.stage, sub: room.sub, deadline: room.deadline, total: room.total,
    ended: room.ended, endOk: room.endOk,
    endReason: (room.endReasons && room.endReasons[idx]) || room.endReason || '',
    myVote: user.vote, otherVote: other.vote,
    voiceSent: user.voiceSent,
    messages: room.messages.map(m => ({
      from: m.by === -1 ? 'sys' : (m.by === idx ? 'me' : 'them'),
      kind: m.kind, text: m.text || '', id: m.id || null
    })),
    pick: null, interests: null, q: null, ig: null, last: null, handles: null
  };
  if (room.sub === 'pick') v.pick = { mine: user.interests, done: user.pickDone, otherDone: other.pickDone };
  if (room.interestsDone) {
    v.interests = {
      common: room.common,
      mine: user.interests.filter(x => !room.common.includes(x)),
      theirs: other.interests.filter(x => !room.common.includes(x)),
      chatLimit: room.chatLimit
    };
  }
  if (room.stage >= 3) {
    v.q = { text: room.question, mine: user.answer, theirs: room.revealed ? other.answer : null, otherAnswered: !!other.answer, revealed: room.revealed };
  }
  if (room.stage === 4) v.ig = { mine: user.ig, otherDecided: !!other.ig };
  if (room.last) {
    v.last = {
      sharerIsMe: room.last.sharer === user.token,
      asked: room.last.asked,
      dialog: room.last.dialog.map(d => ({ from: d.by === idx ? 'me' : 'them', text: d.text }))
    };
  }
  if (room.handlesRevealed) v.handles = { me: user.handle, them: other.handle };
  return v;
}

function pushUser(room, u) {
  if (!u.ws) return;
  for (const [id, data] of room.audios) {
    if (!u.sentAudio.has(id)) { u.sentAudio.add(id); send(u.ws, { type: 'audio', id, data }); }
  }
  send(u.ws, viewFor(room, u));
}
function pushState(room) { room.users.forEach(u => pushUser(room, u)); }
function sysMsg(room, text) {
  room.messages.push({ by: -1, kind: 'sys', text, ts: Date.now() });
}

/* ---------- süre yönetimi ---------- */
function setPhase(room, sub, seconds, onEnd) {
  clearTimeout(room.timer);
  room.sub = sub;
  room.total = seconds * SCALE;
  room.deadline = Date.now() + seconds * SCALE * 1000;
  room.timer = setTimeout(() => { if (!room.ended) onEnd(room); }, seconds * SCALE * 1000 + 40);
}
function extendPhase(room, seconds, onEnd) {
  clearTimeout(room.timer);
  room.deadline += seconds * SCALE * 1000;
  room.total += seconds * SCALE;
  room.timer = setTimeout(() => { if (!room.ended) onEnd(room); }, Math.max(0, room.deadline - Date.now()) + 40);
}
function limitFor(room) {
  if (room.stage === 5) return T.FLIRT;
  if (room.stage >= 1) return room.chatLimit;
  return T.CHAT0;
}
function startChat(room) { setPhase(room, 'chat', limitFor(room), onChatExpire); }

/* ---------- oda yaşam döngüsü ---------- */
function makeRoom(a, b) {
  removeFromQueue(a); removeFromQueue(b);
  a.nick = randomNick(); b.nick = randomNick(a.nick);
  const room = {
    id: crypto.randomBytes(6).toString('hex'),
    users: [a, b], stage: 0, sub: 'chat', deadline: 0, total: 0, timer: null,
    chatLimit: 60, common: [], interestsDone: false,
    question: pick(QUESTIONS), revealed: false,
    messages: [], audios: new Map(), last: null, handlesRevealed: false,
    ended: false, endOk: false, endReason: '', endReasons: null
  };
  [a, b].forEach(u => {
    u.room = room; u.lastRoom = null; u.sentAudio = new Set();
    u.interests = []; u.pickDone = false; u.vote = null; u.answer = null; u.ig = null; u.handle = null; u.voiceSent = false;
  });
  rooms.set(room.id, room);
  sysMsg(room, 'Perde aralandı. Kademe 1: Yazışma.');
  startChat(room);
  pushState(room);
}

function end(room, reason, ok, perUser) {
  if (room.ended) return;
  room.ended = true; room.endOk = !!ok; room.endReason = reason; room.endReasons = null;
  if (perUser) room.endReasons = room.users.map(u => perUser[u.token] || reason);
  clearTimeout(room.timer);
  room.sub = 'ended';
  room.users.forEach(u => { u.vote = null; u.room = null; u.lastRoom = room; clearTimeout(u.dcTimer); });
  pushState(room);
  setTimeout(() => rooms.delete(room.id), 30 * 60 * 1000).unref();
}

function onChatExpire(room) {
  if (room.ended) return;
  if (room.stage === 5) {
    return end(room, 'Tanışma tamamlandı. Sohbeti Instagram üzerinden sürdürebilirsiniz.', true);
  }
  setPhase(room, 'decide', T.DECIDE, onDecideExpire);
  pushState(room);
}
function onDecideExpire(room) {
  end(room, 'Süre doldu ve devam kararı çıkmadı. Tanışma burada bitti.');
}

function advance(room) {
  room.users.forEach(u => { u.vote = null; });
  switch (room.stage) {
    case 0:
      room.stage = 1;
      sysMsg(room, 'Kademe 2: İlgi alanları. 20 saniye içinde seçin.');
      setPhase(room, 'pick', T.PICK, finishPick);
      break;
    case 1:
      room.stage = 2;
      sysMsg(room, 'Kademe 3: Ses kaydı. Kaydınız gönderilmeden önce değiştirilir.');
      startChat(room);
      break;
    case 2:
      room.stage = 3;
      sysMsg(room, 'Kademe 4: Günün sorusu.');
      startChat(room);
      break;
    case 3:
      room.revealed = true;
      room.stage = 4;
      setPhase(room, 'entry', T.ENTRY, endEntry);
      break;
    default: break;
  }
}

function extra(room) {
  sysMsg(room, 'İkiniz de onayladınız, süre 1 dakika uzadı.');
  if (room.sub === 'decide') setPhase(room, 'chat', T.EXT, onChatExpire);
  else extendPhase(room, T.EXT, onChatExpire);
}

function finishPick(room) {
  if (room.ended || room.sub !== 'pick') return;
  const [a, b] = room.users;
  room.common = OPTIONS.filter(o => a.interests.includes(o) && b.interests.includes(o));
  room.chatLimit = room.common.length >= 8 ? 90 : 60;
  room.interestsDone = true;
  sysMsg(room, room.common.length
    ? room.common.length + ' ortak ilgi alanınız var.' + (room.common.length >= 8 ? ' Her kademe 1,5 dakika sürecek.' : '')
    : 'Ortak ilgi alanınız çıkmadı. Sohbetle bulabilirsiniz.');
  startChat(room);
  pushState(room);
}

function endEntry(room) {
  if (room.ended || room.sub !== 'entry') return;
  const [a, b] = room.users;
  const sa = a.ig === 'share', sb = b.ig === 'share';
  if (sa && sb) return revealHandles(room);
  if (!sa && !sb) return end(room, 'İkiniz de Instagram paylaşmak istemediniz. Tanışma burada bitti.');
  room.last = { sharer: (sa ? a : b).token, dialog: [], asked: false };
  setPhase(room, 'last', T.LAST, r => end(r, 'Süre doldu, anlaşamadınız. Tanışma burada bitti.'));
  pushState(room);
}

function revealHandles(room) {
  room.handlesRevealed = true;
  room.last = null;
  room.stage = 5;
  sysMsg(room, 'Perde ortadan ikiye açıldı. Gerçek flört: 3 dakika.');
  startChat(room);
  pushState(room);
}

/* ---------- eşleştirme ---------- */
function tryMatch(user) {
  const opp = queues[user.gender === 'f' ? 'm' : 'f'];
  const i = opp.findIndex(o => o.connected && !o.blocked.has(user.token) && !user.blocked.has(o.token));
  if (i === -1) {
    queues[user.gender].push(user); user.queued = true;
    send(user.ws, { type: 'queue', online: onlineCount() });
    return;
  }
  const other = opp.splice(i, 1)[0];
  other.queued = false;
  makeRoom(user, other);
}

/* ---------- şikayet ---------- */
function handleReport(user, reason) {
  const room = user.room || user.lastRoom;
  if (!room) return;
  const other = otherOf(room, user);
  const entry = {
    ts: new Date().toISOString(), room: room.id,
    reporter: hid(user.token), reported: hid(other.token),
    reason: String(reason || '').slice(0, 200),
    lastMessages: room.messages.filter(m => m.kind === 'text').slice(-30).map(m => ({ who: m.by === idxOf(room, user) ? 'reporter' : 'reported', text: m.text }))
  };
  try { fs.appendFileSync(path.join(DATA_DIR, 'reports.jsonl'), JSON.stringify(entry) + '\n'); } catch (e) { console.error(e.message); }
  user.blocked.add(other.token); other.blocked.add(user.token);
  const k = hid(other.token);
  const list = new Set(strikes[k] || []);
  list.add(hid(user.token));
  strikes[k] = Array.from(list);
  saveJSON('strikes.json', strikes);
  if (list.size >= STRIKES_FOR_BAN) {
    bans[k] = Date.now() + BAN_MS; saveJSON('bans.json', bans);
    send(other.ws, { type: 'banned' });
    if (other.ws) try { other.ws.close(1008); } catch (e) {}
  }
  if (user.room) {
    end(room, 'Şikayetin alındı. Tanışma sona erdi.', false, { [other.token]: 'Tanışma burada bitti.' });
  }
}

/* ---------- istemci mesajları ---------- */
function handleMessage(ws, msg) {
  const user = ws.user;
  if (msg.type === 'hello') {
    if (user) return;
    const token = String(msg.token || '');
    if (!/^[a-f0-9]{32}$/.test(token)) return ws.close(1008);
    if (isBanned(token)) { send(ws, { type: 'banned' }); return ws.close(1008); }
    let u = users.get(token);
    if (!u) { u = newUser(token); users.set(token, u); }
    if (u.ws && u.ws !== ws) { try { u.ws.close(4000); } catch (e) {} }
    u.ws = ws; u.connected = true; u.ip = ws.ip; clearTimeout(u.dcTimer);
    ws.user = u;
    if (u.room) { pushState(u.room); }
    else if (u.lastRoom) pushUser(u.lastRoom, u);
    else if (u.queued) send(ws, { type: 'queue', online: onlineCount() });
    else send(ws, { type: 'idle' });
    return;
  }
  if (!user) return ws.close(1008);
  const room = user.room;

  switch (msg.type) {
    case 'join': {
      if (user.room || user.queued) return;
      if (msg.adult !== true) return send(ws, { type: 'error', message: '18 yaşından büyük olduğunu onaylamalısın.' });
      if (msg.gender !== 'f' && msg.gender !== 'm') return;
      user.gender = msg.gender; user.lastRoom = null;
      tryMatch(user);
      return;
    }
    case 'again': {
      if (user.room || user.queued || !user.gender) { if (!user.room && !user.queued) send(ws, { type: 'idle' }); return; }
      user.lastRoom = null;
      tryMatch(user);
      return;
    }
    case 'cancel': {
      removeFromQueue(user);
      user.lastRoom = null;
      send(ws, { type: 'idle' });
      return;
    }
    case 'leave': { // bitmiş odadan çık
      if (!user.room) { user.lastRoom = null; send(ws, { type: 'idle' }); }
      return;
    }
    case 'report': {
      handleReport(user, msg.reason);
      return;
    }
  }

  if (!room || room.ended) return;

  switch (msg.type) {
    case 'chat': {
      if (room.sub !== 'chat') return;
      const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 300);
      if (!text) return;
      const now = Date.now();
      if (now - user.lastMsg < 350) return;
      user.lastMsg = now;
      room.messages.push({ by: idxOf(room, user), kind: 'text', text, ts: now });
      if (room.messages.length > 300) room.messages.splice(0, room.messages.length - 300);
      pushState(room);
      return;
    }
    case 'vote': {
      if (room.sub !== 'chat' && room.sub !== 'decide') return;
      const v = msg.vote === null ? null : String(msg.vote);
      if (v !== null && v !== 'next' && v !== 'plus') return;
      if (room.stage === 5 && v === 'next') return;
      user.vote = v;
      const [a, b] = room.users;
      if (a.vote && a.vote === b.vote) {
        const act = a.vote;
        a.vote = b.vote = null;
        if (act === 'next') advance(room); else extra(room);
      }
      pushState(room);
      return;
    }
    case 'end': {
      end(room, 'Tanışmayı bitirdin.', false, { [otherOf(room, user).token]: 'Karşı taraf tanışmayı bitirdi. Tanışma burada bitti.' });
      return;
    }
    case 'pick': {
      if (room.sub !== 'pick' || user.pickDone) return;
      if (!Array.isArray(msg.list)) return;
      const set = new Set(msg.list.filter(x => OPTIONS.includes(x)));
      if (set.size > MAXPICK) return;
      user.interests = OPTIONS.filter(o => set.has(o));
      pushUser(room, user);
      return;
    }
    case 'pickdone': {
      if (room.sub !== 'pick') return;
      user.pickDone = true;
      if (room.users.every(u => u.pickDone)) finishPick(room); else pushState(room);
      return;
    }
    case 'voice': {
      if (room.stage !== 2 || room.sub !== 'chat' || user.voiceSent) return;
      const m = /^data:audio\/wav;base64,([A-Za-z0-9+/=]+)$/.exec(String(msg.data || ''));
      if (!m) return;
      const buf = Buffer.from(m[1], 'base64');
      if (buf.length < 44 || buf.length > VOICE_MAX_BYTES + 64) return send(ws, { type: 'error', message: 'Ses kaydı en fazla 7 saniye olabilir.' });
      if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return;
      if (buf.readUInt16LE(22) !== 1 || buf.readUInt32LE(24) !== 16000 || buf.readUInt16LE(34) !== 16) return;
      const id = crypto.randomBytes(6).toString('hex');
      room.audios.set(id, 'data:audio/wav;base64,' + m[1]);
      room.messages.push({ by: idxOf(room, user), kind: 'voice', id, ts: Date.now() });
      user.voiceSent = true;
      pushState(room);
      return;
    }
    case 'answer': {
      if (room.stage !== 3 || room.sub !== 'chat' || user.answer) return;
      const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 140);
      if (!text) return;
      user.answer = text;
      if (room.users.every(u => u.answer)) room.revealed = true;
      pushState(room);
      return;
    }
    case 'ig': {
      if (room.sub === 'entry') {
        if (user.ig) return;
        if (msg.choice === 'share') {
          const h = cleanHandle(msg.handle);
          if (!validHandle(h)) return send(ws, { type: 'error', message: 'Kullanıcı adı yalnızca harf, rakam, nokta ve alt çizgi içerebilir.' });
          user.ig = 'share'; user.handle = h;
        } else if (msg.choice === 'decline') {
          user.ig = 'decline';
        } else return;
        if (room.users.every(u => u.ig)) endEntry(room); else pushState(room);
        return;
      }
      if (room.sub === 'last' && room.last) {
        if (room.last.sharer === user.token) return;
        if (msg.choice === 'share') {
          const h = cleanHandle(msg.handle);
          if (!validHandle(h)) return send(ws, { type: 'error', message: 'Kullanıcı adı yalnızca harf, rakam, nokta ve alt çizgi içerebilir.' });
          user.ig = 'share'; user.handle = h;
          room.last.dialog.push({ by: idxOf(room, user), text: 'Fikrimi değiştirdim, paylaşıyorum.' });
          revealHandles(room);
        } else if (msg.choice === 'refuse') {
          end(room, 'Anlaşamadınız. Tanışma burada bitti.');
        }
      }
      return;
    }
    case 'ask': {
      if (room.sub !== 'last' || !room.last || room.last.sharer !== user.token || room.last.asked) return;
      room.last.asked = true;
      room.last.dialog.push({ by: idxOf(room, user), text: AUTO_MSG });
      pushState(room);
      return;
    }
    default: return;
  }
}

/* ---------- http + websocket ---------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
    "font-src https://fonts.gstatic.com; img-src 'self' data:; media-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-ancestors 'none'");
  next();
});
app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.get('/api/stats', (req, res) => res.json({ online: onlineCount(), waiting: queues.f.length + queues.m.length }));
/* index.html ister public klasöründe, ister server.js ile aynı klasörde olsun */
const INDEX = [path.join(__dirname, 'public', 'index.html'), path.join(__dirname, 'index.html')].find(p => fs.existsSync(p));
app.get('/', (req, res) => INDEX ? res.sendFile(INDEX) : res.status(404).send('index.html bulunamadı'));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

server.on('upgrade', (req, socket, head) => {
  if (!req.url || req.url.split('?')[0] !== '/ws') return socket.destroy();
  const origin = req.headers.origin;
  if (origin) {
    try { if (new URL(origin).host !== req.headers.host) return socket.destroy(); } catch (e) { return socket.destroy(); }
  }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if ((ipCount.get(ip) || 0) >= 8) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => { ws.ip = ip; wss.emit('connection', ws, req); });
});

wss.on('connection', ws => {
  ipCount.set(ws.ip, (ipCount.get(ws.ip) || 0) + 1);
  ws.hits = [];
  ws.on('message', raw => {
    const now = Date.now();
    ws.hits = ws.hits.filter(t => now - t < 10000);
    ws.hits.push(now);
    if (ws.hits.length > 80) return ws.close(1008);
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (e) { return; }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;
    try { handleMessage(ws, msg); } catch (e) { console.error('mesaj hatası', e); }
  });
  ws.on('close', () => {
    ipCount.set(ws.ip, Math.max(0, (ipCount.get(ws.ip) || 1) - 1));
    const u = ws.user;
    if (!u || u.ws !== ws) return;
    u.connected = false; u.ws = null; u.seen = Date.now();
    removeFromQueue(u);
    if (u.room) {
      const room = u.room;
      pushState(room);
      u.dcTimer = setTimeout(() => {
        if (!u.connected && u.room === room) end(room, 'Karşı taraf ayrıldı. Tanışma burada bitti.');
      }, 20000);
    }
  });
  ws.on('error', () => {});
});

/* eski oturumları temizle */
setInterval(() => {
  const limit = Date.now() - 60 * 60 * 1000;
  users.forEach((u, k) => { if (!u.connected && !u.room && !u.queued && (u.seen || 0) < limit) users.delete(k); });
}, 10 * 60 * 1000).unref();
process.on('uncaughtException', e => console.error('beklenmeyen hata', e));
process.on('unhandledRejection', e => console.error('beklenmeyen red', e));

server.listen(PORT, () => console.log('Perde ' + PORT + ' portunda çalışıyor' + (SCALE !== 1 ? ' (TIME_SCALE=' + SCALE + ')' : '')));

module.exports = { server };
