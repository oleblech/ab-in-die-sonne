import { PLACES, LIFT_MIN, FERRY } from './places.js';
import { PHOTOS } from './photos.js';
import { ALPS } from './alps.js';

const $ = (id) => document.getElementById(id);
const MODELS = ['icon_seamless', 'meteoswiss_icon_ch2', 'ecmwf_ifs025'];
const LEVELS = [1000, 975, 950, 925, 900, 850, 800, 700];
const H0 = 8, H1 = 17; // betrachtete Tagesstunden
const DAYS = 7;
// Kontrasttag: am Startort wenig Sonne (h), am Ziel viel, begrenzte Bewölkung (Achtel) und Fahrzeit (min)
const RULE = { homeMax: 2, sunMin: 5, oktaMax: 4, driveMax: 95 };
const de = (n, d = 1) => n.toLocaleString('de-DE', { minimumFractionDigits: d, maximumFractionDigits: d });
const clock = (min) => `${Math.floor(min / 60)}:${String(Math.round(min) % 60).padStart(2, '0')}`;
const mins = (m) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Startwerte: 8 l/100 km und Diesel (ADAC-Durchschnitt, 23.12.2026), in der App änderbar
const CAR = { l: 8, p: 2.06 };
const S = { start: load('start'), day: 0, picked: false, hour: 12, sel: null, all: false, filter: null, wx: null, grid: null, drive: {}, km: {}, car: load('car') || CAR, d3: true, alps: true };
let loadNo = 0;

function load(k) { try { return JSON.parse(localStorage.getItem('sonne.' + k)); } catch { return null; } }
function save(k, v) { try { localStorage.setItem('sonne.' + k, JSON.stringify(v)); } catch { /* Speicher voll oder gesperrt */ } }

function berlinNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  const t = new URLSearchParams(location.search).get('jetzt')?.match(/^(\d\d?):(\d\d)$/); // zum Ausprobieren: ?jetzt=07:00
  if (t) return { date: `${p.year}-${p.month}-${p.day}`, min: +t[1] * 60 + +t[2] };
  return { date: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}

async function getJSON(url, tries = 3) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.json();
    } catch (e) {
      if (i >= tries - 1) throw e;
      await new Promise((f) => setTimeout(f, 700 * 2 ** i));
    }
  }
}

// ---------- Daten ----------
async function fetchWeather(start) {
  const lat = start.lat.toFixed(2), lon = start.lon.toFixed(2);
  const key = `${berlinNow().date}|${lat},${lon}`;
  const c = load('wx6');
  if (c && c.key === key && Date.now() - c.at < 30 * 60e3) return c.data;
  const api = 'https://api.open-meteo.com/v1/forecast?timezone=Europe%2FBerlin&forecast_days=' + DAYS;
  const levelVars = LEVELS.flatMap((l) => [`relative_humidity_${l}hPa`, `geopotential_height_${l}hPa`, `cloud_cover_${l}hPa`]).join(',');
  const [home, spots, prof] = await Promise.all([
    getJSON(`${api}&latitude=${lat}&longitude=${lon}&hourly=sunshine_duration,temperature_2m,cloud_cover,cloud_cover_low,cloud_cover_mid&models=${MODELS}`),
    getJSON(`${api}&latitude=${PLACES.map((p) => p.lat)}&longitude=${PLACES.map((p) => p.lon)}&elevation=${PLACES.map((p) => p.ele)}&hourly=sunshine_duration,temperature_2m,cloud_cover,cloud_cover_low,cloud_cover_mid&models=${MODELS}`),
    getJSON(`${api}&latitude=${lat}&longitude=${lon}&hourly=${levelVars}`),
  ]);
  const data = { dates: prof.hourly.time.filter((_, i) => i % 24 === 0).map((t) => t.slice(0, 10)), homeEle: prof.elevation, home: slim(home, prof.elevation), spots: spots.map((d, i) => slim(d, PLACES[i].ele)), prof: prof.hourly };
  delete data.prof.time;
  save('wx6', { key, at: Date.now(), data });
  return data;
}
// Gewicht je Modell und Begrenzung nach Höhenlage, abgestimmt auf Stationsmessungen von November und Dezember 2026:
// Im Tiefland melden die Modelle unter dichten Wolken zu viel Sonne, in der Höhe liegt das grobe Modell zu hoch.
const LOWLAND = 900, WEIGHT = { low: [1, 2, 1], high: [1, 1, 0] };
const capSun = (v, cloud, ele) => (v == null ? null : ele < LOWLAND ? Math.min(v, 1 - (cloud ?? 0) / 100) : v);
// je Modell: Sonnenstunden-Anteil, Temperatur und Bewölkung pro Stunde
function slim(d, ele) {
  const h = d.hourly;
  return MODELS.map((m, n) => {
    const thick = (h[`cloud_cover_low_${m}`] || []).map((v, i) => Math.max(v ?? 0, h[`cloud_cover_mid_${m}`]?.[i] ?? 0));
    return { w: WEIGHT[ele < LOWLAND ? 'low' : 'high'][n], sun: (h[`sunshine_duration_${m}`] || []).map((v, i) => capSun(v == null ? null : v / 3600, thick[i - 1], ele)), t: h[`temperature_2m_${m}`] || [], cc: h[`cloud_cover_${m}`] || [], thick };
  });
}
const avg = (a) => { const b = a.filter((v) => v != null); return b.length ? b.reduce((x, y) => x + y, 0) / b.length : null; };
// Open-Meteo summiert die vorangegangene Stunde: Wert um 13:00 gilt für 12 bis 13 Uhr
const mix = (s, get) => {
  const b = s.map((m) => [get(m), m.w]).filter(([v]) => v != null), w = b.reduce((x, [, k]) => x + k, 0);
  return w ? b.reduce((x, [v, k]) => x + v * k, 0) / w : avg(b.map(([v]) => v));
};
const sunAt = (s, day, hour) => mix(s, (m) => m.sun[day * 24 + hour + 1]) ?? 0;
const okta = (s, day, hour) => { const c = mix(s, (m) => m.cc[day * 24 + hour]); return c == null ? null : Math.round(c / 12.5); };
// Gemeinsame Einordnung aus Sonnenminuten und Bewölkung, damit alle Anzeigen dasselbe sagen.
// fog = Nebelobergrenze, ele = Höhe des Ortes: Liegt der Ort klar darüber, stammen die Wolken wohl vom Nebel darunter.
const SKY = { sun: 'Sonne', mix: 'Sonne und Wolken', veil: 'Sonne durch Schleierwolken', unsure: 'unsicher', grey: 'bewölkt', low: 'kaum Sonne' };
function skyAt(s, day, hour, fog, ele) {
  const v = sunAt(s, day, hour), k = okta(s, day, hour);
  if (v < 0.3) return k == null || k >= 6 ? 'grey' : 'low';
  if (k == null || k <= 4) return 'sun';
  if (k <= 6) return 'mix';
  if ((mix(s, (m) => m.thick[day * 24 + hour]) ?? 100) < 50) return 'veil';
  return fog && v >= 0.5 && ele - fog >= 150 ? 'sun' : 'unsure';
}
const tempAt = (s, day, hour) => avg(s.map((m) => m.t[day * 24 + hour]));

async function fetchDrive(start) {
  const pts = [[start.lon.toFixed(3), start.lat.toFixed(3)], ...PLACES.map((p) => [p.park[1], p.park[0]])];
  const d = await getJSON(`https://router.project-osrm.org/table/v1/driving/${pts.map((p) => p.join(',')).join(';')}?sources=0&annotations=duration,distance`, 2);
  const pick = (row, div) => Object.fromEntries(PLACES.map((p, i) => [p.id, row?.[i + 1] == null ? null : Math.round(row[i + 1] / div)]));
  return { min: pick(d.durations[0], 60), km: pick(d.distances?.[0], 1000) };
}

// Sonnenschein als Gitter über die Region, für die Karte
const GRID = { lat0: 47.0, lat1: 48.0, nLat: 11, lon0: 8.8, lon1: 10.6, nLon: 13 };
const GRID_MODELS = MODELS.slice(0, 2);
async function fetchGrid() {
  const key = berlinNow().date, c = load('grid3');
  if (c && c.key === key && Date.now() - c.at < 60 * 60e3) return c.data;
  const la = [], lo = [];
  for (let i = 0; i < GRID.nLat; i++) for (let j = 0; j < GRID.nLon; j++) { la.push((GRID.lat1 - (i * (GRID.lat1 - GRID.lat0)) / (GRID.nLat - 1)).toFixed(2)); lo.push((GRID.lon0 + (j * (GRID.lon1 - GRID.lon0)) / (GRID.nLon - 1)).toFixed(2)); }
  const d = await getJSON(`https://api.open-meteo.com/v1/forecast?timezone=Europe%2FBerlin&forecast_days=${DAYS}&hourly=sunshine_duration,cloud_cover_low,cloud_cover_mid&models=${GRID_MODELS}&latitude=${la}&longitude=${lo}`, 2);
  const data = d.map((q) => {
    const m = slim(q, q.elevation).slice(0, GRID_MODELS.length);
    return q.hourly.time.map((_, i) => Math.round((mix(m, (x) => x.sun[i]) ?? 0) * 100));
  });
  save('grid3', { key, at: Date.now(), data });
  return data;
}

// ---------- Nebel ----------
// Oberkante der untersten feuchten Schicht, wenn es darüber trocken ist. Sonst null.
function fogTop(day, hour) {
  const i = day * 24 + hour, P = S.wx.prof;
  if (sunAt(S.wx.home, day, hour) >= 0.5) return null; // Sonne am Startort spricht gegen Nebel
  const L = LEVELS.map((l) => ({ z: P[`geopotential_height_${l}hPa`][i], rh: P[`relative_humidity_${l}hPa`][i], cc: P[`cloud_cover_${l}hPa`][i] })).filter((x) => x.z != null && x.rh != null && x.z > S.wx.homeEle - 60);
  const wet = (x) => x.rh >= 97 || x.cc >= 60;
  const a = L.findIndex(wet);
  if (a < 0 || L[a].z > S.wx.homeEle + 700) return null;
  let b = a; while (b + 1 < L.length && wet(L[b + 1])) b++;
  const up = L[b + 1];
  if (!up || up.z > 2300 || !L.slice(b + 1).some((x) => x.z < 2600 && x.rh < 80)) return null;
  return Math.round((L[b].z + up.z) / 2);
}
const round50 = (v) => Math.round(v / 50) * 50;

// ---------- Auswertung ----------
const travel = (p) => (S.drive[p.id] == null ? null : S.drive[p.id] + (p.lift ? LIFT_MIN : 0));
function sumSun(s, day, fromMin = 0) {
  let t = 0;
  for (let h = H0 - 2; h < H1 + 3; h++) t += sunAt(s, day, h) * Math.min(1, Math.max(0, h + 1 - fromMin / 60));
  return t;
}
function evalDay(day) {
  const now = berlinNow(), nowMin = S.wx.dates[day] === now.date ? now.min : 0;
  const home = sumSun(S.wx.home, day, nowMin), homeFull = sumSun(S.wx.home, day);
  const rows = PLACES.map((p, i) => {
    const s = S.wx.spots[i], tr = travel(p), from = nowMin ? nowMin + (tr ?? 90) : 0;
    const sun = sumSun(s, day, from);
    const full = sumSun(s, day);
    // Ein Modell stimmt zu, wenn es für sich allein einen (etwas lockereren) Kontrast sieht
    const votes = MODELS.map((_, m) => (S.wx.home[m].sun[day * 24 + 12] == null || s[m].sun[day * 24 + 12] == null ? null : sumSun([S.wx.home[m]], day) < RULE.homeMax + 1 && sumSun([s[m]], day) >= RULE.sunMin - 1));
    let first = null, warm = -99;
    for (let h = H0; h < H1; h++) {
      const v = sunAt(s, day, h);
      if (first == null && v >= 0.5 && (h + 1) * 60 > from) first = Math.max(h * 60, from);
      if (v >= 0.3) warm = Math.max(warm, tempAt(s, day, h) ?? -99);
    }
    // Zeitfenster vor Ort: erste bis letzte Sonnenstunde, begrenzt durch die Bahnzeiten
    let last = null; const sky = [];
    for (let h = H0; h < H1; h++) if (sunAt(s, day, h) >= 0.5) { last = (h + 1) * 60; if (first != null && h * 60 >= first - 59) sky.push(okta(s, day, h)); }
    let win = null;
    if (first != null && last != null) {
      const a = Math.max(first, p.lift ? p.lift.open + LIFT_MIN : 0), b = Math.min(last, p.lift ? p.lift.close : 1440);
      if (b - a >= 45) win = { a, b, go: tr == null ? null : a - tr, back: tr == null ? null : b + tr };
    }
    const o = avg(sky), kinds = {}; let ok = 0, okN = 0;
    for (let h = H0; h < H1; h++) if (sunAt(s, day, h) >= 0.3) { const q = skyAt(s, day, h, fogTop(day, h), p.ele); kinds[q] = (kinds[q] || 0) + 1; const c = okta(s, day, h); if (c != null) { ok += c; okN++; } }
    const main = Object.entries(kinds).sort((x, y) => y[1] - x[1])[0]?.[0];
    const look = full < 1 || !main ? 'kaum Sonne' : main === 'unsure' ? 'viele Wolken, Sonne unsicher' : main === 'sun' ? (okN && ok / okN <= 2 ? 'strahlend blau' : okN && ok / okN <= 4 ? 'leicht bewölkt' : 'sonnig') : SKY[main];
    const late = !!nowMin && full >= 1 && last != null && from > last - 45;
    const hit = homeFull < RULE.homeMax && full >= RULE.sunMin && o != null && o <= RULE.oktaMax && S.drive[p.id] != null && S.drive[p.id] <= RULE.driveMax && win && (!nowMin || (sun >= 2 && win.go >= nowMin - 5));
    return { p, i, sun, tr, hit, late, first, win, look, warm, yes: votes.filter((v) => v === true).length, of: votes.filter((v) => v !== null).length, score: sun - (1.6 * (tr ?? 90)) / 60 };
  }).sort((a, b) => b.score - a.score);
  let fog = [];
  for (let h = H0; h < H1; h++) { const f = fogTop(day, h); if (f) fog.push(f); }
  const best = rows[0];
  const hits = rows.filter((r) => r.hit), near = [...hits].sort((a, b) => a.tr - b.tr)[0], top = [...hits].sort((a, b) => b.sun - a.sun)[0];
  // Das zweite Ziel lohnt nur, wenn es spürbar mehr Sonne bringt
  const picks = !near ? [] : top !== near && top.sun - near.sun >= 0.5 ? [near, top] : [near];
  return { home, homeFull, rows, best, picks, foggy: fog.length >= 3, fogMean: fog.length ? round50(avg(fog)) : null, nowMin };
}
const dayName = (i, long) => {
  if (S.wx.dates[i] === berlinNow().date) return 'Heute';
  const d = new Date(S.wx.dates[i] + 'T12:00:00');
  return d.toLocaleDateString('de-DE', { weekday: long ? 'long' : 'short' }).replace('.', '');
};

// ---------- Oberfläche ----------
const sunIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="5.2" fill="#f5a300"/><g stroke="#f5a300" stroke-width="2.2" stroke-linecap="round"><path d="M12 1.8v2.4M12 19.8v2.4M1.8 12h2.4M19.8 12h2.4M4.8 4.8l1.7 1.7M17.5 17.5l1.7 1.7M4.8 19.2l1.7-1.7M17.5 6.5l1.7-1.7"/></g></svg>';
const cloudPath = 'M7 18.5h10.2a4 4 0 0 0 .5-8 6 6 0 0 0-11.4-1.3A4.7 4.7 0 0 0 7 18.5z';
const cloudIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${cloudPath}" fill="#a7b3c0"/></svg>`;
const halfIcon = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="16" cy="8" r="4.6" fill="#f5c453"/><path d="${cloudPath}" fill="#c3ccd6"/></svg>`;
const sure = (r) => (r.of >= 2 && r.yes === r.of ? 'ziemlich sicher' : r.yes * 2 > r.of ? 'wahrscheinlich' : 'noch wackelig');
const sel = () => PLACES.find((p) => p.id === S.sel);

function render() {
  $('startName').textContent = S.start?.name || 'wählen';
  $('presets').innerHTML = `<button data-gps>Mein Standort</button>`;
  $('allBtn').hidden = document.querySelector('.timebar').hidden = !S.start;
  if (!S.wx) return;
  const all = S.wx.dates.map((_, i) => evalDay(i)), E = all[S.day];
  const kind = (e) => (e.picks.length ? ['go', sunIcon, 'hin!', 'Kontrasttag, hinfahren lohnt sich'] : e.homeFull >= 3 ? ['half', halfIcon, 'sonnig', `auch in ${S.start.name} sonnig`] : ['', cloudIcon, 'trüb', 'kein klarer Kontrast']);
  $('days').innerHTML = all.map((e, i) => { const k = kind(e); return `<button data-day="${i}" class="${k[0]}" aria-pressed="${i === S.day}" aria-label="${dayName(i, true)}: ${esc(k[3])}"><span>${dayName(i)}</span>${k[1]}<small>${k[2]}</small></button>`; }).join('');
  renderVerdict(E, all); renderDetails(E); renderPins(E); renderTime();
}

const pickCard = (r, label) => `<button class="pick" data-pick="${r.p.id}"><span class="lab">${label}</span><span class="nm">${sunIcon}<b>${r.p.name}</b><b class="hh">${de(r.sun)} h</b></span><span class="sub">${mins(S.drive[r.p.id])} Fahrt${r.p.lift ? ` + Bahn (${r.p.lift.price || 'Preis unbekannt'})` : ', keine Bahn nötig'}</span>${fuel(r.p) == null ? '' : `<span class="sub">Sprit etwa ${fuel(r.p)} € hin und zurück</span>`}<span class="sub">Los um <b>${clock(r.win.go)}</b> · ${sure(r)}</span></button>`;

function renderVerdict(E, all) {
  const v = $('verdict'), d = dayName(S.day, true), b = E.best, home = esc(S.start.name);
  const homeRow = `<div class="homerow">${E.homeFull >= 3 ? halfIcon : cloudIcon}<b>${home}</b><b class="hh">${de(E.nowMin ? E.home : E.homeFull)} h</b></div>`;
  v.className = 'card verdict' + (E.picks.length ? ' go' : '');
  if (E.picks.length) {
    const [a, c] = E.picks;
    v.innerHTML = `<h2>${d} ${E.foggy ? 'raus aus dem Nebel' : 'raus in die Sonne'}</h2>${homeRow}${pickCard(a, c ? 'Am nächsten' : 'Bestes Ziel')}${c ? pickCard(c, 'Am sonnigsten') : ''}`;
    return;
  }
  const none = !all.some((e) => e.picks.length);
  let h, t;
  if (none && !S.picked) {
    const near = all.map((e, i) => ({ e, i, gap: e.best.sun - e.homeFull })).filter((q) => q.e.best.sun >= 3).sort((x, y) => y.gap - x.gap)[0];
    h = 'Diese Woche verpasst du nichts';
    t = `Kein Tag, an dem es in ${home} grau und oben richtig sonnig ist.` + (near && near.gap >= 1 ? ` Am nächsten dran ist ${dayName(near.i, true)}: ${near.e.best.p.name} ${de(near.e.best.sun)} h, ${home} ${de(near.e.homeFull)} h.` : '');
  } else if (E.nowMin && b.sun < 1) { h = 'Heute lohnt es sich nicht mehr'; t = 'Bis du oben bist, ist die Sonne weg.'; }
  else if (E.homeFull >= 3) { h = `${d} scheint sie auch bei dir`; t = `${de(E.homeFull)} h Sonne in ${home}. Du musst nirgends hinfahren.`; }
  else if (b.sun >= 3) { h = `${d} kein klarer Kontrast`; t = `Am ehesten ${b.p.name} mit ${de(b.sun)} h Sonne, ${b.look}. In ${home} sind es ${de(E.homeFull)} h.`; }
  else { h = `${d} ist es überall trüb`; t = 'Auch oben kommt kaum Sonne durch. Du verpasst nichts.'; }
  v.innerHTML = `<h2>${h}</h2><p>${t}</p>`;
}

function renderDetails(E) {
  const r = E.rows.find((q) => q.p.id === S.sel), box = $('detail');
  box.innerHTML = r ? placeCard(r) + '<div class="card side"><h2>Blick von der Seite</h2><svg id="side" role="img"></svg><label class="time"><span class="tm"></span><input type="range" class="hour" min="8" max="17" step="1" aria-label="Uhrzeit"></label><p id="sideText"></p></div>' : '';
  S.E = E; S.row = r;
  $('allBtn').textContent = S.all ? 'Liste ausblenden' : 'Alle 14 Ziele zeigen'; $('allBtn').setAttribute('aria-expanded', S.all);
  $('allBox').hidden = !S.all;
  if (!S.all) return;
  const tags = [...new Set(PLACES.flatMap((p) => p.tags))];
  $('filters').innerHTML = tags.map((t) => `<button data-tag="${t}" aria-pressed="${S.filter === t}">${t}</button>`).join('');
  $('list').innerHTML = E.rows.filter((q) => !S.filter || q.p.tags.includes(S.filter)).map((q) => `<button class="card row" data-pick="${q.p.id}"><b>${q.p.name}</b><b class="hh">${de(q.sun)} h</b><span class="sub">${q.look}</span><span class="sub">${S.drive[q.p.id] == null ? 'Fahrzeit unbekannt' : mins(S.drive[q.p.id])}${q.p.lift ? ' + Bahn' : ''}</span></button>`).join('');
}

function placeCard(r) {
  const p = r.p, m = PHOTOS[p.id] || [], nav = `https://www.google.com/maps/dir/?api=1&destination=${p.park.join(',')}&travelmode=driving`;
  const ext = (u, t, c = '') => `<a class="${c}" href="${u}" target="_blank" rel="noopener">${t}</a>`;
  return `<article class="card place" id="place"><div class="ph">${m.map((f) => `<figure><img src="${esc(f.src)}" alt="${esc(f.alt)}" loading="lazy"><figcaption>${esc(f.alt)} · Foto: ${ext(esc(f.page), esc(f.by))}, ${esc(f.lic)}</figcaption></figure>`).join('')}</div>
  <div class="body"><div class="ttl"><h2>${p.name}</h2><b class="hh">${de(r.sun)} h</b><span class="sub">${p.area} · ${p.ele} m</span><span class="sub">${S.drive[p.id] == null ? 'Fahrzeit unbekannt' : mins(S.drive[p.id])}${p.lift ? ' + Bahn' : ''}</span></div>
  <p>${p.text}</p><div class="acts">${p.cam ? ext(p.cam, 'Live-Webcam', 'main') : ''}${p.url ? ext(p.url, 'Website', p.cam ? '' : 'main') : ''}${ext(nav, 'Route')}</div>
  ${dayChart(r)}<dl class="facts"><div><dt>Losfahren</dt><dd>${r.win?.go != null ? clock(r.win.go) : r.late ? 'heute zu spät' : r.tr == null ? 'k. A.' : 'lohnt nicht'}</dd></div><div><dt>Bis zu</dt><dd>${r.warm > -99 ? `${Math.round(r.warm)} °C` : 'k. A.'}</dd></div><div><dt>Himmel</dt><dd>${r.look}</dd></div></dl>${costTable(p)}</div></article>`;
}

// ---------- Kosten ----------
const fuel = (p) => (S.km[p.id] == null ? null : Math.round(((2 * S.km[p.id]) / 100) * S.car.l * S.car.p)); // hin und zurück
const swiss = (p) => ['kasten', 'ebenalp', 'chaeserrugg'].includes(p.id);
const costShort = (p) => (!p.lift ? 'keine Bahn nötig' : p.lift.price ? `Bahn ${p.lift.price}` : 'Bahnpreis unbekannt');
function costTable(p) {
  const rows = [], eur = fuel(p);
  if (eur != null) rows.push(['Sprit, hin und zurück', `ca. ${eur} €`, `2 × ${S.km[p.id]} km auf der Straße, für das ganze Auto.`]);
  if (p.lift) rows.push(['Seilbahn, nötig', p.lift.price || 'unbekannt', p.lift.priceNote + ', pro Erwachsenem.', p.lift.priceUrl]);
  const f = swiss(p) && FERRY.find((q) => Math.hypot((q.lat - S.start.lat) * 111, (q.lon - S.start.lon) * 75) < 5);
  if (f) rows.push([`Fähre ${f.name}, optional`, f.price, `${f.note} Reisezeit etwa ${mins(f.total[p.id])} statt ${mins(S.drive[p.id])}.`, f.url]);
  if (!rows.length) return '<p><b>Kosten:</b> keine Seilbahn nötig, Spritkosten gerade nicht verfügbar.</p>';
  return `<table class="cost"><caption>Kosten</caption>${rows.map((r) => `<tr><th scope="row">${r[0]}<small>${r[2]}${r[3] ? ` <a href="${r[3]}" target="_blank" rel="noopener">Quelle</a>` : ''}</small></th><td>${r[1]}</td></tr>`).join('')}</table>
  <p class="car">Dein Auto: <label><input data-car="l" inputmode="decimal" value="${de(S.car.l)}" aria-label="Verbrauch in Litern je 100 Kilometer"> l/100 km</label> <label><input data-car="p" inputmode="decimal" value="${de(S.car.p, 2)}" aria-label="Spritpreis in Euro je Liter"> €/l</label></p>`;
}

// ---------- Tagesgrafik: Achtel, Sonne, Zeitfenster ----------
function dayChart(r) {
  const s = S.wx.spots[r.i], A = 7, B = 19, W = 360, x = (min) => 4 + ((min / 60 - A) / (B - A)) * (W - 8), cw = x(60) - x(0);
  let o = '';
  for (let h = A; h < B; h++) {
    const k = okta(s, S.day, h), v = sunAt(s, S.day, h), cx = x(h * 60) + cw / 2;
    o += `<circle cx="${cx}" cy="14" r="8" fill="#cfe4f7" stroke="#6b7a8c"/>`;
    if (k >= 8) o += `<circle cx="${cx}" cy="14" r="8" fill="#6b7a8c"/>`;
    else if (k > 0) { const w = (k / 8) * 2 * Math.PI; o += `<path d="M${cx} 14V6A8 8 0 ${k > 4 ? 1 : 0} 1 ${cx + 8 * Math.sin(w)} ${14 - 8 * Math.cos(w)}Z" fill="#6b7a8c"/>`; }
    o += `<text x="${cx}" y="36" text-anchor="middle">${k ?? '–'}/8</text><rect x="${x(h * 60) + 1.5}" y="44" width="${cw - 3}" height="40" rx="2" fill="#eef1f4"/><rect x="${x(h * 60) + 1.5}" y="${84 - 40 * v}" width="${cw - 3}" height="${40 * v}" rx="2" fill="${skyAt(s, S.day, h, fogTop(S.day, h), r.p.ele) === 'unsure' ? '#fbe3a6' : '#ffb81c'}"/>`;
    if ((h - A) % 2 === 0) o += `<text x="${x(h * 60)}" y="124" text-anchor="${h === A ? 'start' : 'middle'}">${h}</text>`;
  }
  o += `<text x="${W - 4}" y="124" text-anchor="end">19 Uhr</text>`;
  const w = r.win; let label = 'Kein lohnendes Zeitfenster';
  if (w) {
    const seg = (a, b, c) => { const l = Math.max(A * 60, a), q = Math.min(B * 60, b); return q > l ? `<rect x="${x(l)}" y="92" width="${x(q) - x(l)}" height="18" fill="${c}"/>` : ''; };
    if (w.go != null) o += seg(w.go, w.a, '#274b8f') + seg(w.b, w.back, '#274b8f');
    o += seg(w.a, w.b, '#ffb81c');
    if (w.b - w.a >= 120) o += `<text x="${(x(w.a) + x(w.b)) / 2}" y="105" text-anchor="middle" style="font-weight:700;fill:#1c2533">${mins(w.b - w.a)} vor Ort</text>`;
    label = `Vor Ort ${clock(w.a)} bis ${clock(w.b)}`;
  }
  let hours = ''; for (let h = H0; h < H1; h++) hours += `${h} Uhr ${okta(s, S.day, h) ?? '?'} Achtel, `;
  return `<figure><svg class="dchart" viewBox="0 0 ${W} 128" role="img" aria-label="${label}. Bewölkung: ${hours}">${o}</svg><figcaption class="fine">Oben Bewölkung in Achteln, Mitte Sonnenschein je Stunde (blass: unsicher, weil dichte Wolken vorhergesagt sind), unten dein Zeitfenster (blau Fahrt, gelb vor Ort).</figcaption></figure>`;
}

// ---------- Uhrzeit und Seitenansicht ----------
function setHour(h) { h = Math.min(H1, Math.max(H0, h)); if (h !== S.hour) { S.hour = h; renderTime(); } }
function renderTime() {
  if (!S.wx) return;
  document.querySelectorAll('.hour').forEach((i) => { i.value = S.hour; i.setAttribute('aria-valuetext', `${S.hour} Uhr`); });
  document.querySelectorAll('.tm').forEach((e) => { e.textContent = `${dayName(S.day)} ${S.hour} Uhr`; });
  renderFog(); renderSunLayer(); renderSide();
}
function renderSide() {
  const svg = $('side'), r = S.row; if (!svg || !r) return;
  const W = 360, H = 190, p = r.p, top = Math.max(1500, p.ele + 450), y = (z) => 172 - ((z - 300) / (top - 300)) * 150;
  const f = fogTop(S.day, S.hour), up = sunAt(S.wx.spots[r.i], S.day, S.hour), low = sunAt(S.wx.home, S.day, S.hour), spot = S.wx.spots[r.i];
  const su = skyAt(spot, S.day, S.hour, f, p.ele), sl = f ? 'fog' : skyAt(S.wx.home, S.day, S.hour), ku = okta(spot, S.day, S.hour), kl = okta(S.wx.home, S.day, S.hour);
  const bright = ['sun', 'mix', 'veil'], sunny = bright.includes(su), cloud = { grey: 1, unsure: 1, mix: 1 };
  const yl = y(S.wx.homeEle), yp = y(p.ele), grey = !sunny && !bright.includes(sl) && !(f && f < p.ele && su !== 'grey');
  let s = `<defs><linearGradient id="sk" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${grey ? '#aab6c2' : '#6fb0ea'}"/><stop offset="1" stop-color="${grey ? '#d3dae1' : '#d8ebfa'}"/></linearGradient><filter id="bl" x="-10%" y="-50%" width="120%" height="200%"><feGaussianBlur stdDeviation="4"/></filter></defs><rect width="${W}" height="${H}" rx="8" fill="url(#sk)"/>`;
  if (sunny || su === 'unsure') s += `<g opacity="${su === 'unsure' ? 0.35 : su === 'veil' ? 0.7 : 1}"><circle cx="282" cy="26" r="22" fill="#ffd45e" opacity=".45"/><circle cx="282" cy="26" r="13" fill="#ffb81c"/></g>`;
  s += `<path d="M150 ${yl} L205 ${(yl + yp) / 2 + 14} L232 ${(yl + yp) / 2 + 2} L282 ${yp} L312 ${yp + 16} L360 ${yp + 42} V${H} H150Z" fill="#6f8f63"/><path d="M282 ${yp} L312 ${yp + 16} L330 ${yp + 26} L300 ${yp + 30} L276 ${yp + 22} L258 ${yp + 26} L252 ${yp + 22}Z" fill="#fff"/>`;
  s += `<rect x="0" y="${yl}" width="152" height="${H - yl}" fill="#4f8fc0"/>`;
  if (f) s += `<g filter="url(#bl)"><rect x="-20" y="${y(f)}" width="${W + 40}" height="${H - y(f) + 20}" fill="#eef1f4" opacity=".9"/></g><text x="10" y="${y(f) - 7}" class="fogt">Nebel bis ca. ${round50(f)} m</text>`;
  if (!f && cloud[sl]) s += `<g filter="url(#bl)" fill="#dfe5eb"><ellipse cx="66" cy="62" rx="74" ry="${sl === 'mix' ? 9 : 15}"/><ellipse cx="106" cy="54" rx="44" ry="${sl === 'mix' ? 7 : 13}"/></g>`;
  if (cloud[su]) s += `<g filter="url(#bl)" fill="#dfe5eb"><ellipse cx="${su === 'mix' ? 322 : 282}" cy="${su === 'mix' ? 44 : 32}" rx="${su === 'mix' ? 40 : 84}" ry="${su === 'mix' ? 9 : 16}"/></g>`;
  const tag = (x, yy, a, b) => `<circle cx="${x}" cy="${yy}" r="4" fill="#274b8f" stroke="#fff" stroke-width="1.5"/><text x="${x}" y="${yy - 20}" text-anchor="middle" class="pl">${a}</text><text x="${x}" y="${yy - 8}" text-anchor="middle" class="ps">${b}</text>`;
  s += tag(70, yl, esc(S.start.name), f ? 'Nebel' : `${SKY[sl]}${kl == null ? '' : `, ${kl}/8`}`) + tag(282, yp, p.name, `${SKY[su]}${ku == null ? '' : `, ${ku}/8`}`);
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`); svg.innerHTML = s;
  let t;
  if (f && Math.abs(f - p.ele) < 150) t = `Um ${S.hour} Uhr endet der Nebel ungefähr auf Höhe von ${p.name}. Das kann knapp werden, schau vorher auf die Webcam.`;
  else if (f && f < p.ele) t = `Um ${S.hour} Uhr endet der Nebel bei etwa ${round50(f)} m. ${p.name} liegt ${round50(p.ele - f)} m darüber${su === 'sun' ? ' in der Sonne' : sunny ? `: ${SKY[su]}` : su === 'unsure' ? ', ob dort die Sonne scheint, ist aber unsicher' : ', aber auch dort kommt kaum Sonne durch'}.${su === 'sun' && ku >= 7 ? ' Die Achtel zählen den Nebel darunter vermutlich mit.' : ''}`;
  else if (f) t = `Um ${S.hour} Uhr reicht der Nebel bis etwa ${round50(f)} m. ${p.name} steckt noch drin.`;
  else if (su === 'unsure') t = `Um ${S.hour} Uhr ist unsicher, ob oben die Sonne durchkommt: Vorhergesagt sind dichte Wolken (${ku}/8), aber auch Sonnenschein. Schau vorher auf die Webcam.`;
  else t = `Um ${S.hour} Uhr: unten ${SKY[sl]}, oben ${SKY[su]}.`;
  svg.setAttribute('aria-label', t); $('sideText').textContent = t;
}

// ---------- Karte ----------
let map = null, mapReady = false, homePin; const pins = {};
// Übersicht: Blick vom Bodensee nach Süden auf die Alpen
const view = () => ({ center: [innerWidth < 900 ? 9.62 : 9.72, 47.45], zoom: innerWidth < 900 ? 7.65 : 8.8, pitch: S.d3 ? 58 : 0, bearing: 180 });
function initMap() {
  if (!window.maplibregl) { $('map').textContent = 'Karte konnte nicht geladen werden.'; return; }
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  try {
    map = new maplibregl.Map({ container: 'map', style: 'https://tiles.openfreemap.org/styles/positron', ...view(), cooperativeGestures: innerWidth < 900, locale: { 'CooperativeGesturesHandler.MobileHelpText': 'Karte mit zwei Fingern bewegen', 'CooperativeGesturesHandler.WindowsHelpText': 'Strg + Scrollen zum Zoomen', 'CooperativeGesturesHandler.MacHelpText': '⌘ + Scrollen zum Zoomen' }, maxPitch: 75, attributionControl: { compact: true }, fadeDuration: calm ? 0 : 200 });
  } catch { $('map').textContent = 'Dieses Gerät kann die 3D-Karte nicht anzeigen.'; return; }
  mouseRotate();
  map.on('style.load', () => {
    const dem = { type: 'raster-dem', tiles: ['https://tiles.mapterhorn.com/{z}/{x}/{y}.webp'], encoding: 'terrarium', tileSize: 512, maxzoom: 12, attribution: '© <a href="https://mapterhorn.com/attribution">Mapterhorn</a>' };
    map.addSource('dem', dem); map.addSource('dem2', dem);
    const sym = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
    // Landschaftsfarben nach Höhe: Tal grün, Wald dunkler, Fels, Schnee
    map.addLayer({ id: 'land', type: 'color-relief', source: 'dem2', paint: { 'color-relief-color': ['interpolate', ['linear'], ['elevation'], 380, '#b9d79a', 650, '#a3c884', 1000, '#86b06f', 1400, '#9db184', 1750, '#c9c3a6', 2100, '#e9e7e0', 2500, '#ffffff'] } }, 'water');
    map.setPaintProperty('water', 'fill-color', '#5fa5d6');
    for (const id of ['landcover_wood', 'landuse_residential', 'park']) if (map.getLayer(id)) map.setPaintProperty(id, 'fill-opacity', 0.25);
    map.addLayer({ id: 'relief', type: 'hillshade', source: 'dem2', paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#42566e', 'hillshade-highlight-color': '#fff6de', 'hillshade-illumination-direction': 190 } }, sym);
    map.addLayer({ id: 'fog', type: 'color-relief', source: 'dem2', layout: { visibility: 'none' }, paint: { 'color-relief-opacity': 1, 'color-relief-color': fogColor(800) } }, sym);
    const gx = (GRID.lon1 - GRID.lon0) / (GRID.nLon - 1) / 2, gy = (GRID.lat1 - GRID.lat0) / (GRID.nLat - 1) / 2, L = GRID.lon0 - gx, R = GRID.lon1 + gx, N = GRID.lat1 + gy, B = GRID.lat0 - gy;
    map.addSource('sun', { type: 'image', url: BLANK, coordinates: [[L, N], [R, N], [R, B], [L, B]] });
    map.addLayer({ id: 'sun', type: 'raster', source: 'sun', layout: { visibility: 'none' }, paint: { 'raster-opacity': 1, 'raster-fade-duration': 0 } }, 'fog');
    map.addSource('route', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
    map.addLayer({ id: 'route', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#274b8f', 'line-width': 4 } }, sym);
    map.setTerrain({ source: 'dem', exaggeration: 1.5 });
    map.setSky({ 'sky-color': '#8fbce8', 'horizon-color': '#f3efe2', 'fog-color': '#e8edf2', 'sky-horizon-blend': 0.6, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.85 });
    addAlps();
    if (innerWidth < 900) map.once('idle', () => document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'));
    mapReady = true; renderTime(); drawRoute();
  });
  for (const p of PLACES) {
    const el = document.createElement('button'); el.className = 'pin'; el.textContent = p.name; el.onclick = () => select(p.id);
    pins[p.id] = el; new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([p.lon, p.lat]).addTo(map);
  }
  const h = document.createElement('div'); h.className = 'pin home'; h.textContent = 'Start';
  homePin = new maplibregl.Marker({ element: h, anchor: 'bottom' });
  placeHome();
}
function placeHome() { if (map && homePin && S.start) homePin.setLngLat([S.start.lon, S.start.lat]).addTo(map); }
// Drehen mit rechter Maustaste oder Ctrl: Die angefasste Stelle folgt der Maus. Drehpunkt ist die Kartenmitte.
function mouseRotate() {
  map.dragRotate.disable();
  const el = map.getCanvasContainer(), pivot = document.createElement('div'); let last = null;
  pivot.className = 'pivot'; pivot.hidden = true; el.append(pivot);
  // Lage auf der geneigten Bodenebene, vom Drehpunkt aus gesehen
  const ground = (x, y) => {
    const r = map.getCanvas().getBoundingClientRect(), p = (map.getPitch() * Math.PI) / 180, D = r.height / 2 / Math.tan((18.435 * Math.PI) / 180);
    const sx = x - r.left - r.width / 2, up = r.top + r.height / 2 - y;
    const Y = (up * D) / Math.max(0.15 * D, D * Math.cos(p) - up * Math.sin(p));
    return { a: Math.atan2((sx * (D + Y * Math.sin(p))) / D, Y), r: Math.hypot(sx, Y) };
  };
  const stop = () => { last = null; pivot.hidden = true; };
  el.addEventListener('contextmenu', (e) => e.preventDefault());
  el.addEventListener('mousedown', (e) => {
    if (!(e.button === 2 || (e.button === 0 && e.ctrlKey))) return;
    e.preventDefault(); map.stop(); last = [e.clientX, e.clientY]; pivot.hidden = false;
  });
  addEventListener('mousemove', (e) => {
    if (!last) return;
    if (!e.buttons) return stop();
    const a = ground(last[0], last[1]), b = ground(e.clientX, last[1]), dy = e.clientY - last[1]; last = [e.clientX, e.clientY];
    let d = ((b.a - a.a) * 180) / Math.PI; d = ((d + 540) % 360) - 180;
    d *= Math.min(1, Math.min(a.r, b.r) / 80); // direkt am Drehpunkt sanft statt ruckartig
    map.jumpTo({ bearing: map.getBearing() - d, pitch: Math.min(75, Math.max(0, map.getPitch() - dy * 0.4)) });
  });
  addEventListener('mouseup', stop);
}
// Gipfel, Pässe, Täler und Gebirgsgruppen mit Erklärung zum Antippen
function tri(fill) {
  const c = document.createElement('canvas'); c.width = c.height = 28; const g = c.getContext('2d');
  g.beginPath(); g.moveTo(14, 4); g.lineTo(25, 24); g.lineTo(3, 24); g.closePath(); g.fillStyle = fill; g.strokeStyle = '#fff'; g.lineWidth = 3; g.lineJoin = 'round'; g.stroke(); g.fill();
  return g.getImageData(0, 0, 28, 28);
}
function dot() {
  const c = document.createElement('canvas'); c.width = c.height = 24; const g = c.getContext('2d');
  g.beginPath(); g.arc(12, 12, 7, 0, 7); g.fillStyle = '#8a3b12'; g.strokeStyle = '#fff'; g.lineWidth = 3; g.stroke(); g.fill();
  return g.getImageData(0, 0, 24, 24);
}
function addAlps() {
  map.addImage('peak', tri('#1c2533'), { pixelRatio: 2 }); map.addImage('pass', dot(), { pixelRatio: 2 });
  map.addSource('alps', { type: 'geojson', data: ALPS });
  const halo = { 'text-halo-color': '#ffffffe6', 'text-halo-width': 1.6 };
  const add = (kind, layout, color) => {
    for (const r of [9, 8, 7, 0]) map.addLayer({ id: `alp-${kind}-${r}`, type: 'symbol', source: 'alps', minzoom: r, filter: ['all', ['==', ['get', 'kind'], kind], ['==', ['get', 'r'], r]], layout: { 'text-field': ['get', 'label'], 'text-optional': false, 'text-padding': 4, ...layout }, paint: { 'text-color': color, ...halo } });
  };
  add('group', { 'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-letter-spacing': 0.25 }, '#5b4a7a');
  add('valley', { 'text-font': ['Noto Sans Italic'], 'text-size': 14, 'text-letter-spacing': 0.05 }, '#1d5c3a');
  add('pass', { 'text-font': ['Noto Sans Regular'], 'text-size': 12, 'icon-image': 'pass', 'text-anchor': 'left', 'text-offset': [0.8, 0], 'text-justify': 'left' }, '#8a3b12');
  add('peak', { 'text-font': ['Noto Sans Bold'], 'text-size': 12.5, 'icon-image': 'peak', 'text-anchor': 'top', 'text-offset': [0, 0.7] }, '#1c2533');
  const ids = map.getStyle().layers.map((l) => l.id).filter((i) => i.startsWith('alp-'));
  S.alpIds = ids;
  const word = { peak: 'Gipfel', pass: 'Pass', valley: 'Tal', group: 'Gebirge' };
  map.on('click', (e) => {
    const f = map.queryRenderedFeatures([[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]], { layers: ids })[0]; if (!f) return;
    const q = f.properties;
    new maplibregl.Popup({ maxWidth: '260px', offset: 10 }).setLngLat(f.geometry.coordinates).setHTML(`<b>${esc(q.name)}</b><small>${word[q.kind]}${q.ele ? ` · ${q.ele} m` : ''}</small><p>${esc(q.text)}</p>`).addTo(map);
  });
  map.on('mousemove', (e) => { map.getCanvas().style.cursor = map.queryRenderedFeatures(e.point, { layers: ids }).length ? 'pointer' : ''; });
}
const fogColor = (z) => ['interpolate', ['linear'], ['elevation'], 0, 'rgba(206,213,221,0.5)', z - 90, 'rgba(222,228,234,0.52)', z, 'rgba(238,242,246,0.42)', z + 70, 'rgba(255,255,255,0)'];
function renderFog() {
  if (!mapReady) return;
  const f = fogTop(S.day, S.hour);
  if (f) map.setPaintProperty('fog', 'color-relief-color', fogColor(f));
  // Sichtbarkeit statt Deckkraft: Weiche Übergänge bleiben im 3D-Zwischenspeicher der Karte stecken
  map.setLayoutProperty('fog', 'visibility', f ? 'visible' : 'none');
}
const BLANK = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const cvS = document.createElement('canvas'), cvB = document.createElement('canvas');
// Wolken grau und durchscheinend, Sonne als warmes Licht. Am Rand läuft die Fläche aus.
function renderSunLayer() {
  if (!mapReady || !S.grid || !S.wx) return;
  const { nLat, nLon } = GRID, g = cvS.getContext('2d'); cvS.width = nLon; cvS.height = nLat;
  const im = g.createImageData(nLon, nLat);
  // Rund um Startort und Ziele zählt deren Einordnung aus mehreren Modellen, dazwischen das Gitter
  const SHOW = { sun: 1, mix: 0.75, veil: 0.75, unsure: 0.4, low: 0.2, grey: 0 }, f = fogTop(S.day, S.hour);
  const known = [[S.start.lat, S.start.lon, f ? 0 : SHOW[skyAt(S.wx.home, S.day, S.hour)]], ...PLACES.map((p, n) => [p.lat, p.lon, SHOW[skyAt(S.wx.spots[n], S.day, S.hour, f, p.ele)]])];
  S.grid.forEach((q, k) => {
    const i = Math.floor(k / nLon), j = k % nLon, lat = GRID.lat1 - (i * (GRID.lat1 - GRID.lat0)) / (nLat - 1), lon = GRID.lon0 + (j * (GRID.lon1 - GRID.lon0)) / (nLon - 1);
    let sum = 0.25 * Math.min(1, (q[S.day * 24 + S.hour + 1] || 0) / 100), wt = 0.25;
    for (const [a, b, u] of known) { const w = Math.exp(-(((a - lat) * 111) ** 2 + ((b - lon) * 75) ** 2) / 225); sum += w * u; wt += w; }
    const v = sum / wt;
    const edge = i === 0 || j === 0 || i === nLat - 1 || j === nLon - 1 ? 0 : 1;
    const c = [128 + 127 * v, 139 + 58 * v, 154 - 84 * v], a = v < 0.5 ? 0.5 - 0.58 * v : 0.21 + 0.1 * (v - 0.5) * 2;
    im.data.set([c[0], c[1], c[2], 255 * a * edge], k * 4);
  });
  g.putImageData(im, 0, 0);
  cvB.width = nLon * 24; cvB.height = nLat * 24; const b = cvB.getContext('2d');
  b.imageSmoothingEnabled = true; b.imageSmoothingQuality = 'high'; b.drawImage(cvS, 0, 0, cvB.width, cvB.height);
  map.getSource('sun').updateImage({ url: cvB.toDataURL() });
  map.setLayoutProperty('sun', 'visibility', 'visible');
}
function renderPins(E) {
  for (const r of E.rows) {
    const el = pins[r.p.id]; if (!el) continue;
    const big = S.sel === r.p.id || (E.picks.length ? E.picks.includes(r) : r === E.best), d = S.drive[r.p.id];
    el.innerHTML = big ? `<b>${r.p.name}</b><span>${de(r.sun)} h Sonne${d == null ? '' : ` · ${mins(d)}`}</span>` : `${Math.round(r.sun)} h`;
    el.setAttribute('aria-label', `${r.p.name}, ${de(r.sun)} Stunden Sonne`);
    el.className = el.className.replace(/ ?\b(s1|s2|sel|big)\b/g, '') + (big ? ' big' : '') + (r.sun >= 5 ? ' s2' : r.sun >= 3 ? ' s1' : '') + (S.sel === r.p.id ? ' sel' : '');
  }
  placeHome();
}
let routeNo = 0;
async function drawRoute() {
  if (!mapReady) return;
  const n = ++routeNo, src = map.getSource('route'), p = PLACES.find((q) => q.id === S.sel);
  src.setData({ type: 'FeatureCollection', features: [] });
  if (!p || !S.start) return;
  try {
    const d = await getJSON(`https://router.project-osrm.org/route/v1/driving/${S.start.lon.toFixed(3)},${S.start.lat.toFixed(3)};${p.park[1]},${p.park[0]}?overview=full&geometries=geojson`, 1);
    if (n === routeNo) src.setData({ type: 'Feature', properties: {}, geometry: d.routes[0].geometry });
  } catch { /* Route ist nur Beiwerk */ }
}
function select(id) {
  S.sel = id; render(); drawRoute();
  const p = sel(), calm = matchMedia('(prefers-reduced-motion: reduce)').matches; if (!p) return;
  if (map) map[calm ? 'jumpTo' : 'flyTo']({ center: [p.lon, p.lat], zoom: 10.8, pitch: S.d3 ? 64 : 0, bearing: 160, ...(calm ? {} : { duration: 2400 }) });
  $('place')?.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' });
}
function overview() {
  if (!map) return;
  map.easeTo({ ...view(), duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1200 });
}

// ---------- Ablauf ----------
async function refresh() {
  const n = ++loadNo, start = S.start;
  render();
  if (!start) { // noch kein Startort gewählt
    $('verdict').innerHTML = '<h2>Wo startest du?</h2><p>Wähle deinen Startort. Dann siehst du, an welchen Tagen sich die Fahrt in die Sonne lohnt.</p>';
    $('startBox').hidden = false; $('startBtn').setAttribute('aria-expanded', 'true'); return;
  }
  if (!S.wx) $('verdict').innerHTML = '<p>Vorhersage wird geladen …</p>';
  const [wx, dr] = await Promise.allSettled([fetchWeather(start), fetchDrive(start)]);
  if (n !== loadNo) return;
  S.drive = dr.status === 'fulfilled' ? dr.value.min : {}; S.km = dr.status === 'fulfilled' ? dr.value.km : {};
  if (wx.status === 'rejected') {
    S.wx = null; $('days').innerHTML = $('list').innerHTML = $('detail').innerHTML = '';
    $('verdict').className = 'card verdict err';
    $('verdict').innerHTML = '<h2>Keine Vorhersage</h2><p>Der Wetterdienst antwortet gerade nicht.</p><button id="retry">Noch einmal versuchen</button>';
    $('retry').onclick = refresh; return;
  }
  S.wx = wx.value;
  if (!S.picked) { const i = S.wx.dates.findIndex((_, k) => evalDay(k).picks.length); S.day = i >= 0 ? i : berlinNow().min > 14 * 60 ? 1 : 0; }
  render(); drawRoute();
}
// Die Ziele liegen alle rund um den Bodensee, weit entfernte Startorte ergeben keinen Tagesausflug
const kmToRegion = (p) => Math.hypot((p.lat - 47.5) * 111, (p.lon - 9.6) * 75);
const MAX_KM = 200;
function setStart(s) {
  if (kmToRegion(s) > MAX_KM) { $('results').textContent = 'Dieser Ort liegt zu weit weg. Die Ziele sind Tagesausflüge rund um den Bodensee.'; return; }
  S.start = s; S.picked = false; save('start', s); $('startBox').hidden = true; $('startBtn').setAttribute('aria-expanded', 'false'); $('results').textContent = ''; refresh();
}

$('startBtn').onclick = () => { const b = $('startBox'); b.hidden = !b.hidden; $('startBtn').setAttribute('aria-expanded', String(!b.hidden)); };
$('presets').onclick = (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (!navigator.geolocation) { $('results').textContent = 'Dieser Browser kann den Standort nicht bestimmen.'; return; }
  $('results').textContent = 'Standort wird bestimmt …';
  navigator.geolocation.getCurrentPosition((g) => setStart({ name: 'Mein Standort', lat: g.coords.latitude, lon: g.coords.longitude }), () => { $('results').textContent = 'Standort nicht freigegeben. Gib unten einen Ort ein.'; }, { timeout: 12000, maximumAge: 6e5 });
};
$('searchForm').onsubmit = async (e) => {
  e.preventDefault(); const q = $('q').value.trim(), out = $('results'); if (q.length < 2) return;
  out.textContent = 'Suche …';
  try {
    const d = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(q)}&count=20&language=de`, 2);
    const hits = (d.results || []).map((r) => ({ ...r, lat: r.latitude, lon: r.longitude })).filter((r) => kmToRegion(r) <= MAX_KM).slice(0, 5);
    out.textContent = hits.length ? '' : 'Kein Ort in der Bodenseeregion gefunden.';
    for (const r of hits) { const b = document.createElement('button'); b.textContent = [r.name, r.admin1, r.country_code].filter(Boolean).join(', '); b.onclick = () => setStart({ name: r.name, lat: r.latitude, lon: r.longitude }); out.append(b); }
  } catch { out.textContent = 'Die Ortssuche antwortet gerade nicht.'; }
};
$('days').onclick = (e) => { const b = e.target.closest('[data-day]'); if (b) { S.day = +b.dataset.day; S.picked = true; render(); $('days').children[S.day].focus({ preventScroll: true }); } };
document.querySelector('.app').addEventListener('click', (e) => { const b = e.target.closest('[data-pick]'); if (b) select(b.dataset.pick); });
document.addEventListener('input', (e) => { if (e.target.matches('.hour')) { stopPlay(); setHour(+e.target.value); } });
document.addEventListener('change', (e) => {
  const k = e.target.dataset?.car; if (!k) return;
  const v = parseFloat(e.target.value.replace(',', '.'));
  if (v > 0 && v < (k === 'l' ? 40 : 10)) { S.car = { ...S.car, [k]: v }; save('car', S.car); }
  render();
});
$('allBtn').onclick = () => { S.all = !S.all; render(); };
$('filters').onclick = (e) => { const t = e.target.dataset.tag; if (t) { S.filter = S.filter === t ? null : t; render(); } };
let playing = null;
function stopPlay() { clearInterval(playing); playing = null; $('play').textContent = 'Abspielen'; }
$('play').onclick = () => {
  if (playing) return stopPlay();
  if (S.hour >= H1) setHour(H0);
  $('play').textContent = 'Stopp';
  playing = setInterval(() => { if (S.hour >= H1) stopPlay(); else setHour(S.hour + 1); }, 900);
};
$('btnAll').onclick = overview;
$('btnAlps').onclick = () => { S.alps = !S.alps; $('btnAlps').setAttribute('aria-pressed', S.alps); (S.alpIds || []).forEach((i) => map.setLayoutProperty(i, 'visibility', S.alps ? 'visible' : 'none')); };
$('btn3d').onclick = () => { S.d3 = !S.d3; $('btn3d').setAttribute('aria-pressed', S.d3); map?.easeTo({ pitch: S.d3 ? 60 : 0 }); };
initMap();
refresh();
fetchGrid().then((g) => { S.grid = g; renderTime(); }).catch(() => { $('legend').textContent = 'Sonnenkarte gerade nicht verfügbar.'; });
