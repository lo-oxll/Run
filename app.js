'use strict';
const $ = id => document.getElementById(id);
const say = t => { $('msg').textContent = t; };
const map = L.map('map').setView([24.7, 46.7], 6);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
const color = t => t === 'run' ? '#d9480f' : '#1864ab';
const trackLayer = L.layerGroup().addTo(map);

// ---------- Tracking ----------
const fresh = () => ({ date: Date.now(), ms: 0, run: 0, walk: 0, segs: [] });
let s = fresh(), running = false, watch = null, last = null, seen = 0, tick = 0;
let prev = 0, seenWall = 0, follow = true;
let speeds = [], manual = null, line = null, me = null, lock = null, audio = null, nextKm = 1, off = false;

const fmt = ms => { const t = Math.floor(ms / 1000), h = Math.floor(t / 3600);
  return (h ? h + ':' : '') + [Math.floor(t / 60) % 60, t % 60].map(n => String(n).padStart(2, '0')).join(':'); };

function render() {
  const d = s.run + s.walk, p = d > 50 ? s.ms / d : 0; // ms per meter = seconds per km
  $('dist').textContent = (d / 1000).toFixed(2);
  $('time').textContent = fmt(s.ms);
  $('pace').textContent = p ? fmt(p * 1000) : '--';
  $('run').textContent = Math.round(s.run);
  $('walk').textContent = Math.round(s.walk);
}
function draw(type, pts) { return L.polyline(pts, { color: color(type), weight: 6 }).addTo(trackLayer); }

function advance() {
  if (!running) return;
  const now = Date.now(); s.ms += now - prev; prev = now;
}
// A GPS gap over 30s adds no distance, so it must add no time either
function trimGap() {
  advance();
  const now = Date.now();
  if (running && now - seenWall > 30000) { s.ms = Math.max(0, s.ms - (now - seenWall)); seenWall = now; last = null; }
}
const setLive = on => { document.body.classList.toggle('live', on); if (on && planning) $('plan').onclick(); map.invalidateSize(); };

function alertUser(text) {
  navigator.vibrate?.(300);
  if (audio) {
    const o = audio.createOscillator(); o.connect(audio.destination);
    o.start(); o.stop(audio.currentTime + 0.25);
  }
  if (window.speechSynthesis) { const u = new SpeechSynthesisUtterance(text); u.lang = 'ar'; speechSynthesis.speak(u); }
  say(text);
}

function onPos({ coords: c, timestamp }) {
  const here = L.latLng(c.latitude, c.longitude);
  if (!me) { me = L.circleMarker(here, { radius: 8 }).addTo(map); map.setView(here, 17); }
  $('gps').textContent = `دقة GPS: ${Math.round(c.accuracy)} م (${c.accuracy > 25 ? 'ضعيفة' : 'جيدة'})`;
  me.setLatLng(here);
  if (!running) return;
  if (c.accuracy > 25) return say('إشارة GPS ضعيفة، القراءة مهملة');
  say('');
  checkOffRoute(here);
  trimGap();
  if (!last || timestamp - seen > 30000) { // first fix or long gap: new segment, no distance
    last = { ll: here, t: timestamp }; seen = timestamp; seenWall = Date.now(); line = null; speeds = []; return;
  }
  const d = map.distance(last.ll, here);
  const dt = (timestamp - last.t) / 1000;
  if (dt <= 0) return;
  if (d / Math.max((timestamp - seen) / 1000, 1) > 10 && d > 30) return; // impossible jump
  seen = timestamp; seenWall = Date.now();
  if (d < Math.max(5, c.accuracy * 0.5)) return; // standing still
  speeds.push(c.speed > 0 ? c.speed : d / dt); if (speeds.length > 3) speeds.shift();
  const kmh = speeds.reduce((a, b) => a + b) / speeds.length * 3.6;
  const type = manual || (kmh >= 7 ? 'run' : 'walk');
  s[type] += d;
  let seg = s.segs[s.segs.length - 1];
  const point = [here.lat, here.lng, timestamp];
  if (!line || seg.type !== type) {
    seg = { type, pts: [[last.ll.lat, last.ll.lng, last.t], point] };
    s.segs.push(seg); line = draw(type, seg.pts.map(p => [p[0], p[1]]));
  } else { seg.pts.push(point); line.addLatLng(here); }
  last = { ll: here, t: timestamp };
  if (follow) map.panTo(here);
  if (s.run + s.walk >= nextKm * 1000) {
    (s.splits ||= []).push(s.ms - (s.mark || 0)); s.mark = s.ms;
    alertUser('أكملت ' + nextKm++ + ' كيلومتر');
  }
  render();
}

function checkOffRoute(here) {
  if (route.length < 2) return;
  const p = map.latLngToLayerPoint(here);
  let best = Infinity, near = null;
  for (let i = 1; i < route.length; i++) {
    const q = L.LineUtil.closestPointOnSegment(p, map.latLngToLayerPoint(route[i - 1]), map.latLngToLayerPoint(route[i]));
    const dist = p.distanceTo(q); if (dist < best) { best = dist; near = q; }
  }
  const far = map.distance(here, map.layerPointToLatLng(near)) > 40;
  if (far && !off) alertUser('خرجت عن المسار');
  off = far;
}

function startWatch() {
  if (watch !== null) return;
  watch = navigator.geolocation.watchPosition(onPos,
    e => say(e.code === 1 ? 'اسمح بالوصول إلى الموقع من إعدادات المتصفح' : 'تعذر تحديد الموقع'),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
async function wake() { try { lock = await navigator.wakeLock.request('screen'); } catch { say('أبقِ الشاشة مضاءة يدوياً'); } }
const saveDraft = () => { try { localStorage.setItem('draft', JSON.stringify(s)); } catch { say('تعذر الحفظ المؤقت'); } };

$('start').onclick = () => {
  if (!navigator.geolocation) return say('المتصفح لا يدعم تحديد الموقع');
  if (running) trimGap();
  running = !running;
  $('start').textContent = running ? 'إيقاف مؤقت' : 'متابعة';
  $('stop').hidden = false;
  if (running) {
    audio ||= new (window.AudioContext || window.webkitAudioContext)();
    audio.resume();
    startWatch(); wake();
    prev = seenWall = Date.now(); setLive(true);
    tick = setInterval(() => { advance(); render(); saveDraft(); }, 1000);
  } else { clearInterval(tick); last = null; line = null; lock?.release(); render(); saveDraft(); }
};
$('type').onclick = () => {
  manual = manual === null ? 'run' : manual === 'run' ? 'walk' : null;
  $('type').textContent = 'النوع: ' + (manual === 'run' ? 'ركض' : manual === 'walk' ? 'مشي' : 'تلقائي');
};
document.addEventListener('visibilitychange', () => { if (running && document.visibilityState === 'visible') wake(); });

function reset() {
  running = false; clearInterval(tick); lock?.release();
  s = fresh(); last = line = null; manual = null; nextKm = 1; trackLayer.clearLayers();
  localStorage.removeItem('draft'); setLive(false);
  $('start').textContent = 'ابدأ'; $('stop').hidden = true; $('type').textContent = 'النوع: تلقائي'; render();
}
$('stop').onclick = async () => {
  if (!confirm('إنهاء الجلسة؟')) return;
  trimGap();
  if (s.run + s.walk > 0) {
    try { navigator.storage?.persist?.(); await db('readwrite', st => st.put(s)); say('حُفظت الجلسة'); }
    catch { return say('فشل الحفظ، الجلسة ما زالت موجودة. حاول مرة أخرى'); }
  } else say('لا توجد مسافة لحفظها');
  reset();
};

// ---------- History ----------
let dbp;
function db(mode, op) {
  dbp ||= new Promise((ok, no) => {
    const r = indexedDB.open('khatwati', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('s', { keyPath: 'date' });
    r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
  });
  return dbp.then(d => new Promise((ok, no) => {
    const tx = d.transaction('s', mode), req = op(tx.objectStore('s'));
    tx.oncomplete = () => ok(req.result); tx.onerror = tx.onabort = () => no(tx.error);
  }));
}
function gpx(x) {
  const segs = x.segs.map(g => '<trkseg>' + g.pts.map(p =>
    `<trkpt lat="${Number(p[0])}" lon="${Number(p[1])}"><time>${new Date(p[2]).toISOString()}</time></trkpt>`).join('') + '</trkseg>').join('');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="khatwati" xmlns="http://www.topografix.com/GPX/1/1"><trk>${segs}</trk></gpx>`], { type: 'application/gpx+xml' }));
  a.download = `run-${x.date}.gpx`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const el = (tag, text, fn) => { const e = document.createElement(tag); e.textContent = text; if (fn) e.onclick = fn; return e; };
async function history() {
  try {
    const all = (await db('readonly', st => st.getAll())).reverse();
    const week = all.filter(x => x.date > Date.now() - 7 * 864e5).reduce((a, x) => a + x.run + x.walk, 0);
    $('week').textContent = all.length ? `آخر 7 أيام: ${(week / 1000).toFixed(2)} كم` : 'لا توجد جلسات بعد. اضغط "ابدأ" لتسجيل أول جلسة.';
    $('list').replaceChildren(...all.map(x => {
      const li = el('li', ''), row = el('div', ''); row.className = 'row';
      row.append(el('button', 'تصدير GPX', () => gpx(x)), el('button', 'حذف', async () => {
        if (!confirm('حذف الجلسة نهائياً؟')) return;
        await db('readwrite', st => st.delete(x.date)); history();
      }));
      li.append(el('div', `${new Date(x.date).toLocaleDateString('ar')}: ${((x.run + x.walk) / 1000).toFixed(2)} كم في ${fmt(x.ms)} (ركض ${Math.round(x.run)} م، مشي ${Math.round(x.walk)} م)`), row);
      if (x.splits?.length) {
        const more = el('details', '');
        more.append(el('summary', 'تفاصيل الكيلومترات'), ...x.splits.map((ms, i) => el('div', `كم ${i + 1}: ${fmt(ms)} دقيقة/كم`)));
        li.append(more);
      }
      return li;
    }));
  } catch { $('week').textContent = 'تعذر فتح السجل في هذا المتصفح'; }
}
$('histBtn').onclick = () => { history(); $('hist').showModal(); };

// ---------- Backup ----------
const num = n => Number.isFinite(n) && n >= 0;
const valid = x => x && num(x.date) && x.date < 8.64e15 && num(x.ms) && num(x.run) && num(x.walk) &&
  (x.splits === undefined || (Array.isArray(x.splits) && x.splits.every(num))) &&
  Array.isArray(x.segs) && x.segs.every(g => g && (g.type === 'run' || g.type === 'walk') &&
    Array.isArray(g.pts) && g.pts.every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite)));
$('backup').onclick = async () => {
  try {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(await db('readonly', st => st.getAll()))], { type: 'application/json' }));
    a.download = 'khatwati-backup.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  } catch { $('week').textContent = 'تعذر إنشاء النسخة'; }
};
$('restore').onclick = () => $('file').click();
$('file').onchange = async () => {
  const f = $('file').files[0]; $('file').value = '';
  if (!f) return;
  try {
    if (f.size > 2e7) throw 0;
    const data = JSON.parse(await f.text());
    if (!Array.isArray(data) || !data.every(valid)) throw 0;
    const have = new Set(await db('readonly', st => st.getAllKeys()));
    for (const x of data) if (!have.has(x.date)) { await db('readwrite', st => st.put(x)); have.add(x.date); }
    await history();
  } catch { $('week').textContent = 'تعذرت الاستعادة: ملف غير صالح أو التخزين غير متاح'; }
};
$('center').onclick = () => { follow = true; $('center').hidden = true; if (me) map.panTo(me.getLatLng()); };
map.on('dragstart', () => { follow = false; $('center').hidden = false; });

// ---------- Planning ----------
let planning = false, roundTrip = false, markers = [], route = [], req = 0;
const planLine = L.polyline([], { color: '#7048e8', weight: 5, opacity: 0.7 }).addTo(map);

async function plan() {
  const id = ++req;
  let pts = markers.map(m => m.getLatLng());
  if (roundTrip) pts = pts.concat(pts.slice(0, -1).reverse());
  route = pts; planLine.setLatLngs(pts); off = false;
  if (pts.length < 2) { $('planDist').textContent = 'أضف نقطتين على الأقل'; return; }
  let meters = pts.slice(1).reduce((a, p, i) => a + map.distance(pts[i], p), 0), note = 'خط مستقيم، تقريبي';
  const key = localStorage.getItem('orsKey');
  if (key) {
    $('planDist').textContent = 'جارٍ حساب المسار…';
    try {
      const r = await fetch('https://api.openrouteservice.org/v2/directions/foot-walking/geojson', {
        method: 'POST', headers: { Authorization: key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ coordinates: pts.map(p => [p.lng, p.lat]) })
      });
      if (!r.ok) throw new Error(r.status);
      const f = (await r.json()).features[0];
      if (id !== req) return;
      route = f.geometry.coordinates.map(c => L.latLng(c[1], c[0])); planLine.setLatLngs(route);
      meters = f.properties.summary.distance || 0; note = 'حسب الشوارع';
    } catch { note = 'تعذر حساب مسار الشوارع، خط مستقيم'; }
  }
  if (id === req) $('planDist').textContent = `${(meters / 1000).toFixed(2)} كم (${note})`;
}
map.on('click', e => {
  if (!planning) return;
  if (markers.length >= 25) return say('الحد الأعلى 25 نقطة');
  const m = L.marker(e.latlng, { draggable: true, title: 'اسحب للتعديل، اضغط للحذف' }).addTo(map);
  m.on('dragend', plan);
  m.on('click', () => { if (planning) { m.remove(); markers = markers.filter(x => x !== m); plan(); } });
  markers.push(m); plan();
});
$('plan').onclick = () => { planning = !planning; $('plan').setAttribute('aria-pressed', planning); $('planBar').hidden = !planning; map.invalidateSize(); };
$('back').onclick = () => { roundTrip = !roundTrip; $('back').setAttribute('aria-pressed', roundTrip); plan(); };
$('clear').onclick = () => { markers.forEach(m => m.remove()); markers = []; plan(); };
$('keyBtn').onclick = () => {
  const k = prompt('مفتاح openrouteservice (يُحفظ في هذا الجهاز فقط، اتركه فارغاً لحذفه):', localStorage.getItem('orsKey') || '');
  if (k === null) return;
  k.trim() ? localStorage.setItem('orsKey', k.trim()) : localStorage.removeItem('orsKey');
  plan();
};

// ---------- Restore and start ----------
try {
  const d = JSON.parse(localStorage.getItem('draft'));
  if (d?.segs) {
    s = d; d.segs.forEach(g => draw(g.type, g.pts.map(p => [p[0], p[1]])));
    nextKm = Math.floor((s.run + s.walk) / 1000) + 1;
    $('start').textContent = 'متابعة'; $('stop').hidden = false; say('استُعيدت جلسة غير محفوظة'); setLive(true);
  }
} catch { localStorage.removeItem('draft'); }
render();
if (navigator.geolocation) startWatch();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => say('العمل دون اتصال غير متاح'));
