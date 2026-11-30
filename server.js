#!/usr/bin/env node
/*
 * 魔方比赛成绩系统 · 服务端（零依赖，Node.js 18+）
 *  - 静态页面：/ 登记端，/screen 大屏
 *  - REST API：/api/*
 *  - 实时推送：/api/stream (Server-Sent Events)，任何成绩变更即时广播到所有端
 *  - 数据落盘：data/db.json
 */
'use strict';
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WCA = require('./public/wca.js');

const PORT = parseInt(process.env.PORT || '5173', 10);
const HOST = '0.0.0.0';
const PUB = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');

function defaultDb() {
  return {
    meta: {
      name: '校园魔方公开赛',                                    // 赛事名称（可在登记端「赛事设置」中修改）
      organizer: '主办方名称',
      cutoffAsDnf: true,
      createdAt: Date.now(),
    },
    competitors: [],
    events: [                                                   // format：ao3 = 三次取平均，ao5 = 去掉最好最差取平均
      { id: '3x3', name: '三阶速拧', short: '三阶', format: 'ao5', cutoff: 60, slot: '14:10–15:10', rounds: [{ id: 'r1', name: '初赛', participants: null, format: 'ao3' }, { id: 'f', name: '决赛', participants: null }] },
      { id: 'e5', name: '五阶速拧', short: '五阶', format: 'ao3', cutoff: 240, slot: '13:00–13:30', rounds: [{ id: 'f', name: '决赛', participants: null }] },
      { id: 'pyra', name: '金字塔速拧', short: '金字塔', format: 'ao5', cutoff: 40, slot: '13:40–14:10', rounds: [{ id: 'f', name: '决赛', participants: null }] },
      { id: '3x3face', name: '三阶单面', short: '单面', format: 'ao3', cutoff: 60, slot: '14:10–15:10', rounds: [{ id: 'f', name: '决赛', participants: null }] },
      { id: '2x2', name: '二阶速拧', short: '二阶', format: 'ao5', cutoff: 40, slot: '15:10–15:40', rounds: [{ id: 'f', name: '决赛', participants: null }] },
      { id: 'll', name: '三阶最后一层复原', short: '最后一层', format: 'ao3', cutoff: 30, slot: '15:40–16:00', rounds: [{ id: 'f', name: '决赛', participants: null }] },
    ],
    results: {},
  };
}

let db;
function load() {
  try {
    db = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    if (!db.meta || !db.events || !db.results) throw new Error('bad db');
  } catch (e) {
    db = defaultDb();
    save();
  }
}
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const tmp = DB_FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
      fs.renameSync(tmp, DB_FILE);
    } catch (e) { console.error('[保存失败]', e.message); }
  }, 30);
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

/* ---------- SSE ---------- */
const clients = new Set();
let rev = 0;
function broadcast() {
  rev++;
  const msg = `event: update\ndata: {"rev":${rev}}\n\n`;
  for (const res of clients) {
    try { res.write(msg); } catch (e) { clients.delete(res); }
  }
}
setInterval(() => {
  const msg = ': ping\n\nevent: ping\ndata: {}\n\n';          // 注释行给通用代理看；ping 事件给页面做心跳
  for (const res of clients) { try { res.write(msg); } catch (e) { clients.delete(res); } }
}, 5000);

/* ---------- helpers ---------- */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', c => { size += c.length; if (size > 5e6) { reject(new Error('body too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}
function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
function lanUrls() {
  const out = [];
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const it of ifaces[name] || []) {
      if (it.family !== 'IPv4' || it.internal) continue;
      if (/^169\.254\./.test(it.address)) continue;                    // 链路本地地址，其它设备连不上，不显示
      const kind = /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(it.address) ? 'tailscale' : 'lan';
      out.push({ url: `http://${it.address}:${PORT}`, iface: name, kind });
    }
  }
  out.sort((a, b) => (a.kind === 'lan' ? 0 : 1) - (b.kind === 'lan' ? 0 : 1));
  try {                                                     // 公网地址（由「发布公网.bat」生成）
    const pubFile = path.join(DATA_DIR, 'public-url.txt');
    if (fs.existsSync(pubFile) && Date.now() - fs.statSync(pubFile).mtimeMs < 12 * 3600e3) {
      const u = fs.readFileSync(pubFile, 'utf8').trim();
      if (/^https:\/\/[\w.-]+\.trycloudflare\.com$/.test(u)) out.push({ url: u, iface: 'Cloudflare Tunnel', kind: 'public' });
    }
  } catch (e) {}
  return out;
}
const isLocal = req => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
function state() {
  const { accessCode, ...pubMeta } = db.meta;              // 入场码不随状态下发
  return {
    meta: pubMeta,
    hasCode: !!accessCode,
    competitors: db.competitors,
    events: db.events,
    results: db.results,
    lanUrls: lanUrls(),
    serverTime: Date.now(),
  };
}
function codeOk(req) { return !db.meta.accessCode || req.headers['x-access-code'] === db.meta.accessCode; }
function findEvent(id) { return db.events.find(e => e.id === id); }
function getRound(ev, rid) { return ev && ev.rounds.find(r => r.id === rid); }
function getResultMap(eid, rid, create) {
  if (!db.results[eid]) db.results[eid] = {};
  if (!db.results[eid][rid]) {
    if (!create) return null;
    db.results[eid][rid] = {};
  }
  return db.results[eid][rid];
}
function participantsOf(ev, round) {
  if (round && Array.isArray(round.participants)) return db.competitors.filter(c => round.participants.includes(c.id));
  return db.competitors;
}
const N_OF = (ev, round) => (((round && round.format) || (ev && ev.format) || 'ao5') === 'ao3') ? 3 : 5;   // 该轮次数：3 或 5
function ranked(ev, round) {
  const map = getResultMap(ev.id, round.id, false) || {};
  const entries = participantsOf(ev, round).map(c => ({ id: c.id, attempts: (map[c.id] && map[c.id].attempts) || [], n: N_OF(ev, round), cutoff: ev.cutoff, cutoffAsDnf: db.meta.cutoffAsDnf }));
  return WCA.rank(entries);
}

/* ---------- 名单解析 ---------- */
function parseNames(text) {
  const lines = String(text || '').split(/\r?\n/);
  const out = [];
  for (let line of lines) {
    line = line.trim();
    if (!line) continue;
    let no = null, name = line;
    const lead = line.match(/^#?\s*(\d{1,4})\s*[,\s、，:：\-]?\s*([^\d\s#].*)$/);   // 012 张三 / 012,张三 / 012李四
    const tail = line.match(/^(.+?)\s*[,\s、，:：\-]\s*#?\s*(\d{1,4})$/);          // 张三 012 / 张三,012
    if (lead) { no = parseInt(lead[1], 10); name = lead[2]; }
    else if (tail) { name = tail[1]; no = parseInt(tail[2], 10); }
    name = name.replace(/\s+/g, '').replace(/[#＃]/g, '');
    if (name) out.push({ no, name });
  }
  return out;
}
function nextNumber() {
  const max = db.competitors.reduce((m, c) => Math.max(m, c.no || 0), 0);
  return max + 1;
}

/* ---------- demo ---------- */
const SURNAMES = ['陈', '林', '黄', '张', '李', '王', '刘', '周', '吴', '郑', '冯', '沈', '韩', '杨', '朱', '秦', '许', '何', '吕', '施', '曹', '严', '华', '金', '魏', '陶', '姜'];
const GIVEN = ['一鸣', '子轩', '雨桐', '浩然', '思远', '嘉怡', '俊杰', '可欣', '宇航', '梦琪', '亦凡', '晓东', '静怡', '天佑', '诗涵', '博文', '欣然', '泽宇', '佳宁', '启航', '若彤', '志强', '悦然', '文博', '星宇', '安琪', '昊天', '芷晴'];
function randomName() {
  return SURNAMES[Math.floor(Math.random() * SURNAMES.length)] + GIVEN[Math.floor(Math.random() * GIVEN.length)];
}
function demoAttempts(base, spread) {
  const out = [];
  for (let i = 0; i < 5; i++) {
    if (Math.random() < 0.04) { out.push({ v: null, pen: 'DNF' }); continue; }
    let v = base + (Math.random() - 0.5) * spread;
    v = Math.round(v * 1000) / 1000;
    const pen = Math.random() < 0.08 ? '+2' : 'ok';
    out.push({ v, pen });
  }
  return out;
}
function loadDemo() {
  const now = Date.now();
  const names = new Set();
  while (names.size < 24) names.add(randomName());
  db.competitors = [...names].map((n, i) => ({ id: uid(), no: i + 1, name: n }));
  const bases = { e5: [150, 40], pyra: [12, 6], '3x3': [22, 10], '3x3face': [8, 4], '2x2': [6, 3], ll: [5, 2] };
  db.results = {};
  for (const ev of db.events) {
    db.results[ev.id] = {};
    for (const r of ev.rounds) {
      db.results[ev.id][r.id] = {};
      const [b, s] = bases[ev.id] || [20, 8];
      const list = r.id === 'f' && ev.rounds.length > 1 ? db.competitors.slice(0, 12) : db.competitors;
      r.participants = r.id === 'f' && ev.rounds.length > 1 ? list.map(c => c.id) : null;
      list.forEach((c, i) => {
        db.results[ev.id][r.id][c.id] = { attempts: demoAttempts(b + i * s * 0.15, s), judge: '演示', updatedAt: now - (list.length - i) * 60000 };
      });
    }
  }
  save();
}

/* ---------- CSV ---------- */
function csvEscape(v) {
  const s = String(v === null || v === undefined ? '' : v);
  return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function exportCsv() {
  const lines = [];
  lines.push('项目,轮次,排名,编号,选手,第1次,第2次,第3次,第4次,第5次,单次最佳,平均成绩,裁判');
  for (const ev of db.events) {
    for (const r of ev.rounds) {
      const rows = ranked(ev, r);
      const map = getResultMap(ev.id, r.id, false) || {};
      rows.forEach((row, i) => {
        const c = db.competitors.find(x => x.id === row.id) || {};
        const rec = map[row.id] || {};
        const finals = row.finals.concat(['--', '--', '--', '--', '--']).slice(0, 5).map(t => (typeof t === 'number' ? WCA.fmt(t) : (t || '--')));
        lines.push([
          ev.name, r.name, (row.avg === null || row.avg === undefined) ? '' : i + 1, c.no || '', c.name || '',
          ...finals,
          row.best === null ? '' : WCA.fmt(row.best),
          row.avg === null || row.avg === undefined ? '' : (row.avg === 'DNF' ? 'DNF' : WCA.fmt(row.avg)),
          rec.judge || '',
        ].map(csvEscape).join(','));
      });
    }
  }
  return '\ufeff' + lines.join('\r\n');
}

/* ---------- API ---------- */
async function handleApi(req, res, pathname) {
  const method = req.method;
  const url = new URL(req.url, 'http://x');
  if (pathname === '/api/stream') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();                                   // 头立刻发出，别和正文一起攒
    res.write('retry: 2000\n');
    res.write('event: connected\ndata: {"rev":' + rev + '}\n\n');
    res.write(':' + ' '.repeat(4096) + '\n\n');           // 首帧填充，撑过代理/CDN 的缓冲区
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (method === 'GET' && pathname === '/api/state') return json(res, 200, state());
  if (method === 'GET' && pathname === '/api/health') return json(res, 200, { ok: true, clients: clients.size });
  if (method === 'GET' && pathname === '/api/verify') return json(res, codeOk(req) ? 200 : 401, { ok: codeOk(req) });

  /* ---------- 入场码：设置了之后，除读取外的所有操作都要带 X-Access-Code ---------- */
  if (!codeOk(req)) {
    console.log(`[拒绝] ${new Date().toLocaleTimeString()} ${req.socket.remoteAddress} ${method} ${pathname} 入场码错误或缺失`);
    return json(res, 401, { ok: false, needCode: true, error: '需要入场码' });
  }
  if (method === 'GET' && pathname === '/api/export.csv') {
    const body = exportCsv();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="cube-results.csv"',
      'Cache-Control': 'no-store',
    });
    return res.end(body);
  }
  if (method === 'GET' && pathname === '/api/health') return json(res, 200, { ok: true, clients: clients.size });

  if (method !== 'POST') return json(res, 405, { ok: false, error: 'method not allowed' });
  let body;
  try { body = await readBody(req); } catch (e) { return json(res, 400, { ok: false, error: e.message }); }

  switch (pathname) {
    case '/api/settings': {
      if (body.name !== undefined) db.meta.name = String(body.name).slice(0, 60);
      if (body.organizer !== undefined) db.meta.organizer = String(body.organizer).slice(0, 80);
      if (body.cutoffAsDnf !== undefined) db.meta.cutoffAsDnf = !!body.cutoffAsDnf;
      if (body.accessCode !== undefined) {
        // 尚未设置入场码时，只允许本机首次设置，防止公网上的陌生人抢先设码把主人锁在外面
        if (db.meta.accessCode || isLocal(req)) db.meta.accessCode = String(body.accessCode).trim().slice(0, 32);
        else return json(res, 403, { ok: false, error: '请在本机首次设置入场码' });
      }
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/competitors/add': {
      const list = parseNames(body.names);
      let no = nextNumber();
      const seen = new Set(db.competitors.map(c => c.name));
      const added = [];
      for (const it of list) {
        if (seen.has(it.name)) continue;
        seen.add(it.name);
        const c = { id: uid(), no: it.no || no++, name: it.name };
        if (it.no) no = Math.max(no, it.no + 1);
        db.competitors.push(c);
        added.push(c);
      }
      db.competitors.sort((a, b) => (a.no || 0) - (b.no || 0));
      save(); broadcast();
      return json(res, 200, { ok: true, added: added.length });
    }
    case '/api/competitors/update': {
      const comp = db.competitors.find(c => c.id === body.id);
      if (!comp) return json(res, 404, { ok: false, error: '选手不存在' });
      const name = String(body.name || '').replace(/\s+/g, '').slice(0, 20);
      if (!name) return json(res, 400, { ok: false, error: '姓名不能为空' });
      if (db.competitors.some(c => c.id !== comp.id && c.name === name)) return json(res, 400, { ok: false, error: `已有同名选手「${name}」` });
      let no = null;
      if (body.no !== null && body.no !== undefined && String(body.no).trim() !== '') {
        no = parseInt(body.no, 10);
        if (isNaN(no) || no < 1 || no > 9999) return json(res, 400, { ok: false, error: '编号需为 1–9999 的数字' });
        if (db.competitors.some(c => c.id !== comp.id && c.no === no)) return json(res, 400, { ok: false, error: `编号 #${String(no).padStart(2, '0')} 已被占用` });
      }
      comp.name = name;
      comp.no = no;
      db.competitors.sort((a, b) => (a.no || 0) - (b.no || 0));
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/competitors/delete': {
      const id = body.id;
      db.competitors = db.competitors.filter(c => c.id !== id);
      for (const eid of Object.keys(db.results)) for (const rid of Object.keys(db.results[eid])) delete db.results[eid][rid][id];
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/competitors/clear': {
      db.competitors = []; db.results = {};
      for (const ev of db.events) for (const r of ev.rounds) r.participants = null;
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/events/add': {
      const name = String(body.name || '').trim();
      if (!name) return json(res, 400, { ok: false, error: '项目名不能为空' });
      const ev = {
        id: uid(), name, short: name.slice(0, 4), format: body.format === 'ao3' ? 'ao3' : 'ao5',
        cutoff: WCA.parseTime(body.cutoff) || null, slot: String(body.slot || '').slice(0, 20),
        rounds: [{ id: 'f', name: body.roundName || '决赛', participants: null }],
      };
      db.events.push(ev);
      save(); broadcast();
      return json(res, 200, { ok: true, id: ev.id });
    }
    case '/api/events/update': {
      const ev = findEvent(body.id); if (!ev) return json(res, 404, { ok: false });
      if (body.name !== undefined) ev.name = String(body.name).slice(0, 30);
      if (body.cutoff !== undefined) ev.cutoff = body.cutoff === null || body.cutoff === '' ? null : (WCA.parseTime(body.cutoff) || null);
      if (body.slot !== undefined) ev.slot = String(body.slot).slice(0, 20);
      if (body.format !== undefined) ev.format = body.format === 'ao3' ? 'ao3' : 'ao5';     // 项目默认赛制（各轮可单独覆盖）
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/rounds/update': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      const r = getRound(ev, body.roundId); if (!r) return json(res, 404, { ok: false });
      if (body.format !== undefined) r.format = body.format === 'ao3' ? 'ao3' : 'ao5';       // 单独设置某轮赛制
      if (body.name !== undefined) r.name = String(body.name).slice(0, 10);
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/events/delete': {
      const ev = findEvent(body.id); if (!ev) return json(res, 404, { ok: false });
      db.events = db.events.filter(e => e.id !== ev.id);
      delete db.results[ev.id];
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/rounds/add': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      ev.rounds.push({ id: uid(), name: String(body.name || '决赛').slice(0, 10), participants: null, format: body.format === 'ao3' ? 'ao3' : 'ao5' });
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/rounds/advance': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      const from = getRound(ev, body.fromRound), to = getRound(ev, body.toRound);
      if (!from || !to) return json(res, 404, { ok: false });
      const count = Math.max(1, parseInt(body.count, 10) || 16);
      const rows = ranked(ev, from).filter(r => typeof r.avg === 'number').slice(0, count);
      to.participants = rows.map(r => r.id);
      save(); broadcast();
      return json(res, 200, { ok: true, count: to.participants.length });
    }
    case '/api/rounds/participants': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      const r = getRound(ev, body.roundId); if (!r) return json(res, 404, { ok: false });
      if (body.ids === null) r.participants = null;
      else r.participants = Array.isArray(body.ids) ? body.ids.slice() : null;
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/rounds/reset': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      const r = getRound(ev, body.roundId); if (!r) return json(res, 404, { ok: false });
      if (db.results[ev.id]) delete db.results[ev.id][r.id];
      r.participants = null;
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/result': {
      const ev = findEvent(body.eventId); if (!ev) return json(res, 404, { ok: false });
      const r = getRound(ev, body.roundId); if (!r) return json(res, 404, { ok: false });
      const comp = db.competitors.find(c => c.id === body.competitorId);
      if (!comp) return json(res, 404, { ok: false, error: '选手不存在' });
      const attempts = (Array.isArray(body.attempts) ? body.attempts : []).slice(0, 5).map(a => {
        if (!a) return { v: null, pen: 'ok' };
        if (a.pen === 'DNF' || a.pen === 'DNS') return { v: null, pen: a.pen };
        const v = typeof a.v === 'number' ? Math.round(a.v * 1000) / 1000 : null;
        return { v, pen: a.pen === '+2' ? '+2' : 'ok' };
      });
      while (attempts.length < 5) attempts.push({ v: null, pen: 'ok' });
      const map = getResultMap(ev.id, r.id, true);
      map[comp.id] = { attempts, judge: String(body.judge || '').slice(0, 20), updatedAt: Date.now() };
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/demo': {
      loadDemo();
      broadcast();
      return json(res, 200, { ok: true });
    }
    case '/api/reset-all': {
      db = defaultDb();
      save(); broadcast();
      return json(res, 200, { ok: true });
    }
    default:
      return json(res, 404, { ok: false, error: 'unknown api' });
  }
}

/* ---------- 静态文件 ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
};
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname === '/screen' || pathname === '/m' ? '/screen.html' : pathname;
  const filePath = path.normalize(path.join(PUB, p));
  if (!filePath.startsWith(PUB)) { res.writeHead(403); return res.end('forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('404 Not Found');
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const pathname = decodeURIComponent((req.url || '/').split('?')[0]);
  if (pathname.startsWith('/api/')) {
    handleApi(req, res, pathname).catch(e => {
      console.error('[API错误]', e);
      if (!res.headersSent) json(res, 500, { ok: false, error: 'server error' });
    });
  } else {
    serveStatic(req, res, pathname);
  }
});

load();
server.on('error', e => {
  if (e.code === 'EADDRINUSE') {
    console.log('');
    console.log(`  端口 ${PORT} 已被占用：系统很可能已经在运行了。`);
    console.log(`  直接打开 http://localhost:${PORT}/ 即可（大屏加 /screen）。`);
    console.log(`  如需换端口：在本窗口执行  set PORT=5174 && node server.js`);
    console.log('');
    try { require('child_process').exec(`start "" http://localhost:${PORT}/`); } catch (x) {}
    process.exit(0);
  }
  console.error('[启动失败]', e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  const urls = lanUrls();
  console.log('');
  console.log('  🧩 魔方比赛成绩系统 已启动');
  console.log('  ─────────────────────────────────────');
  console.log(`  本机登记端：  http://localhost:${PORT}`);
  console.log(`  本机大屏：    http://localhost:${PORT}/screen`);
  if (!urls.length) console.log('  （未检测到局域网地址，请确认已连接 Wi-Fi）');
  urls.forEach(u => {
    if (u.kind === 'lan') {
      console.log(`  ★ 手机/其它电脑登记（同一 Wi-Fi，用这个）：  ${u.url}`);
      console.log(`    现场大屏：                                 ${u.url}/screen`);
    } else {
      console.log(`  ○ Tailscale 组网设备专用（未安装 Tailscale 的设备打不开）：  ${u.url}`);
      console.log(`    现场大屏：                                              ${u.url}/screen`);
    }
  });
  console.log('  ─────────────────────────────────────');
  console.log(db.meta.accessCode ? '  登记入场码：已设置（在登记端「赛事设置」里修改）' : '  登记入场码：未设置 —— 发到公网前请务必在登记端「赛事设置」里设置！');
  const pub = urls.find(u => u.kind === 'public');
  if (pub) console.log(`  🌐 公网地址（来自「发布公网.bat」）：  ${pub.url}`);
  console.log('  关闭此窗口即停止服务；数据自动保存在 data/db.json');
  console.log('');
});
