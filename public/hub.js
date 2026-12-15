// Pixel hub: talks to the airline server's JSON API. No build step.
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const num = n => Math.round(n).toLocaleString('en-US');

let S = null;          // last /api/state
let allAirports = null; // [[code, lat, lon, size]]
let aiStatus = null;
let apByCode = new Map();
const gameNow = () => (S ? S.now + (Date.now() - S.fetchedAt) * S.timeScale : Date.now());

async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
  return data;
}
function toast(msg, bad = true) {
  const li = document.createElement('li');
  li.className = 'important';
  li.innerHTML = `<time>now</time><span class="${bad ? 'bad' : 'ok'}">${esc(msg)}</span>`;
  $('#log').prepend(li);
  li.scrollIntoView({ block: 'nearest' });
}
const act = (fn) => async (...a) => { try { await fn(...a); await refresh(); } catch (e) { toast(e.message); } };

// ---------- setup ----------
let setupPick = null;
function airportPicker(input, list, onPick) {
  let t;
  input.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(async () => {
      const res = input.value.trim().length < 2 ? [] : await api(`/api/airports/search?q=${encodeURIComponent(input.value)}`);
      list.innerHTML = res.map(a => `<li><button type="button" data-code="${a.code}">${esc(a.code)}${a.iata ? ` / ${esc(a.iata)}` : ''} · ${esc(a.name)}${a.city ? `, ${esc(a.city)}` : ''} (${esc(a.country)})</button></li>`).join('');
    }, 200);
  });
  list.addEventListener('click', e => {
    const b = e.target.closest('button[data-code]');
    if (!b) return;
    list.querySelectorAll('button').forEach(x => x.classList.toggle('sel', x === b));
    onPick(b.dataset.code, b.textContent);
  });
}
airportPicker($('#setupHub'), $('#setupResults'), (code, label) => { setupPick = code; $('#setupHub').value = label; });
$('#setupForm').addEventListener('submit', async e => {
  e.preventDefault();
  const hub = setupPick || $('#setupHub').value.trim().split(/\s/)[0];
  try {
    await api('/api/setup', { airlineName: $('#setupName').value, hub });
    await refresh();
  } catch (err) { $('#setupMsg').textContent = err.message; }
});

// ---------- rendering ----------
function stat(label, value) { return `<div class="stat"><b>${value}</b><span>${label}</span></div>`; }
function dur(ms) {
  ms = Math.max(0, ms);
  const m = Math.floor(ms / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  return d ? `${d}d ${h % 24}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
}

function avatar(seed) {
  // Tiny deterministic 8x8 pixel face from the pilot's id.
  let h = 0; for (const c of seed) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const skins = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac'], hairs = ['#1d2b53', '#6b3e26', '#ffcf3f', '#d6336c', '#aab4d4', '#3f9b55'];
  const skin = skins[h % 5], hair = hairs[(h >> 3) % 6], cap = (h >> 6) % 2;
  const px = [];
  const r = (x, y, w, hh, f) => px.push(`<rect x="${x}" y="${y}" width="${w}" height="${hh}" fill="${f}"/>`);
  r(0, 0, 8, 8, '#7ee0ff'); r(2, 2, 4, 5, skin); r(2, 1, 4, 1, hair); r(1, 2, 1, 3, hair); r(6, 2, 1, 3, hair);
  if (cap) { r(1, 0, 6, 2, '#1d2b53'); r(3, 0, 2, 1, '#ffcf3f'); }
  r(3, 4, 1, 1, '#1d2b53'); r(5, 4, 1, 1, '#1d2b53'); r(3, 6, 2, 1, '#d6336c'); r(1, 7, 6, 1, '#ff6b35');
  return `<svg class="avatar" viewBox="0 0 8 8" shape-rendering="crispEdges">${px.join('')}</svg>`;
}

function render() {
  const me = S.airline;
  document.title = `${me.name} hub`;
  $('#title').textContent = `${me.name} ops hub`;
  $('#subtitle').textContent = `Hub ${me.hub}. Your airline runs itself. You set the plan.`;
  const held = S.airports.filter(a => a.holder === me.id).length;
  const flying = S.flights.filter(f => f.mine).length;
  $('#stats').innerHTML = stat('Funds', money(me.funds)) + stat('This week revenue', money(me.week.revenue)) +
    stat('Flights in the air', flying) + stat('Airports held', held) + stat('Week resets in', `<span id="weekLeft">${dur(S.weekEndsAt - gameNow())}</span>`);
  $('#speed').value = String(S.timeScale);
  $('#legend').innerHTML = S.airlines.map(a => `<span class="swatch" style="background:${a.color}"></span>${esc(a.name)}`).join(', ');

  // crew (skip while the user is using a control in that section)
  const focusIn = sel => document.activeElement?.closest?.(sel);
  if (!focusIn('#crew')) {
  const fleetById = Object.fromEntries(S.fleet.map(a => [a.id, a]));
  $('#crew').innerHTML = S.pilots.map(p => {
    const ac = fleetById[p.aircraftId];
    const state = p.planning ? 'planning' : p.state;
    const flight = p.flightId && S.flights.find(f => f.id === p.flightId);
    const where = flight ? `${flight.from} → ${flight.to}, lands in ${dur(flight.arriveAt - gameNow())}` : p.state === 'resting' ? `Resting at ${p.location}, back in ${dur(p.restUntil - gameNow())}` : `At ${p.location}`;
    const next = p.nextRank ? Math.min(100, ((p.hours - S.ranks[p.rankId].hours) / (p.nextRank.hours - S.ranks[p.rankId].hours)) * 100) : 100;
    const here = S.fleet.filter(a => a.location === p.location && !a.flightId && (!a.pilotId || a.pilotId === p.id));
    return `<div class="card" data-pilot="${p.id}">
      <div class="top">${avatar(p.id)}<div class="who"><b>${esc(p.name)}</b><small>${esc(p.rank)} · ${esc(p.personality)} · $${p.wage}/h</small></div><span class="badge ${state}">${state}</span></div>
      <div class="row"><span>Where</span>${esc(where)}</div>
      <div class="row"><span>Hours</span>${p.hours.toFixed(1)} h${p.nextRank ? ` (${esc(p.nextRank.name)} at ${p.nextRank.hours})` : ''}</div>
      <div class="meter" title="Progress to next rank"><i style="width:${next}%"></i></div>
      <div class="row"><span>Flights</span>${p.stats.flights} · ${money(p.stats.revenue)} earned</div>
      ${flight?.route ? `<div class="row"><span>Route</span><button class="g s" data-plan-flight="${flight.id}">${esc(flight.route.length > 34 ? flight.route.slice(0, 32) + '…' : flight.route)}</button></div>` : ''}
      ${p.lastRadio ? `<div class="radio">“${esc(p.lastRadio)}”</div>` : ''}
      <label>Focus<select data-focus>${Object.entries(S.focuses).map(([k, v]) => `<option value="${k}" ${k === p.focus ? 'selected' : ''} title="${esc(v)}">${k}: ${esc(v)}</option>`).join('')}</select></label>
      <label>Aircraft<select data-assign ${p.state === 'flying' || p.planning ? 'disabled' : ''}>
        <option value="">None (grounded)</option>
        ${(ac && !here.includes(ac) ? [ac, ...here] : here).map(a => `<option value="${a.id}" ${a.id === p.aircraftId ? 'selected' : ''}>${esc(a.typeName)} ${esc(a.tail)}</option>`).join('')}
      </select></label>
      <div class="acts" style="margin-top:4px"><button class="g s" data-fire ${p.state === 'flying' ? 'disabled' : ''}>Let go</button></div>
    </div>`;
  }).join('') || '<p class="note">No pilots. Hire one to get flying.</p>';
  }

  // fleet
  const pilotsById = Object.fromEntries(S.pilots.map(p => [p.id, p]));
  $('#fleet').innerHTML = S.fleet.map(a => `<div class="fleetrow"><div><b>${esc(a.typeName)}</b> ${esc(a.tail)}<small>${a.flightId ? 'Flying' : `Parked at ${esc(a.location)}`} · ${a.pilotId ? esc(pilotsById[a.pilotId]?.name) : 'no pilot'} · ${num(a.km)} km</small></div>
    <button class="g s" data-sell="${a.id}" ${a.flightId ? 'disabled' : ''}>Sell</button></div>`).join('') || '<p class="note">No aircraft.</p>';

  // airports
  const ir = S.influenceRules;
  $('#infRules').textContent = `Score is this week's influence plus ${ir.lastWeekWeight * 100}% of last week's. To hold an airport you need first place, at least ${money(ir.minScoreToHold)}, and a ${S.ranks[ir.holdRank].name} or better landing there this week or last. Holders earn ${ir.holderFee * 100}% of other airlines' job pay there. Resets Monday 00:00 UTC.`;
  const name = id => S.airlines.find(a => a.id === id);
  $('#apt tbody').innerHTML = S.airports.slice(0, 40).map(a => {
    const us = a.standings.find(s => s.airlineId === me.id);
    const rival = a.standings.find(s => s.airlineId !== me.id);
    const h = a.holder && name(a.holder);
    const status = a.holder === me.id ? '<span class="ok">Held</span>' : !us ? '<span class="note">Not started</span>'
      : !us.eligible && us.score >= ir.minScoreToHold ? '<span class="warn">Needs a ranked pilot</span>'
      : rival && rival.score > us.score ? `<span class="bad">Behind by ${money(rival.score - us.score)}</span>` : `<span class="warn">${money(Math.max(0, ir.minScoreToHold - us.score))} to go</span>`;
    return `<tr><td><button class="g s" data-airport="${a.code}">${esc(a.code)}</button> ${esc(a.name)}${me.focusAirports.includes(a.code) ? ' ★' : ''}</td>
      <td>${h ? `<span class="swatch" style="background:${h.color}"></span>${esc(h.name)}` : '<span class="note">Nobody</span>'}</td>
      <td class="num">${us ? money(us.score) : '-'}</td><td class="num">${rival ? money(rival.score) : '-'}</td><td>${status}</td></tr>`;
  }).join('');
  $('#targets').innerHTML = me.focusAirports.map(c => `<span class="chip">${esc(c)}<button class="g" data-untarget="${c}" aria-label="Remove ${c}">×</button></span>`).join('') || '<span class="note">None yet</span>';

  // AI status
  if (aiStatus && !focusIn('#ai')) {
    const opts = [['anthropic', 'Claude (API key)'], ['claude-code', 'Claude (your login, via Claude Code)'], ['ollama', 'Local model (Ollama)'], ['rules', 'Rule-based (offline)']];
    $('#ai').innerHTML = `<div class="grid2" style="grid-template-columns:1fr">${opts.map(([k, l]) => `<label class="inline" style="color:var(--ink)"><input type="radio" name="ai" value="${k}" ${aiStatus.provider === k ? 'checked' : ''} style="width:auto;min-height:0"> ${l}</label>`).join('')}</div>
      <p class="note">${aiStatus.ok ? `<span class="ok">Ready</span>` : `<span class="bad">Not ready</span>: ${esc(aiStatus.reason || '')}`}${aiStatus.model ? ` · model ${esc(aiStatus.model)}` : ''}${aiStatus.provider !== 'rules' ? ` · ${aiStatus.callsLastHour}/${aiStatus.maxCallsPerHour} calls this hour · ${aiStatus.llm} decisions, ${aiStatus.fallback} fell back to rules` : ''}</p>
      ${aiStatus.lastError && aiStatus.provider !== 'rules' ? `<p class="note bad">Last error: ${esc(aiStatus.lastError)}</p>` : ''}
      <p class="note">Rival airlines always use the rule-based brain. Any AI failure falls back to rules for that decision.</p>`;
  }
  if (!$('#planType').options.length) $('#planType').innerHTML = S.aircraftTypes.map(t => `<option value="${t.id}">${esc(t.name)} (${esc(t.icaoHint)}, ${esc(t.rules)})</option>`).join('');
  renderLog();
  drawMap();
}

let logKey = '';
function renderLog() {
  const evs = S.events.slice().reverse();
  const key = evs[0]?.id + evs.length;
  if (key === logKey) return;
  logKey = key;
  $('#log').innerHTML = evs.map(e => {
    const t = new Date(e.t).toISOString().slice(5, 16).replace('T', ' ');
    if (e.kind === 'radio') return `<li class="radio-line"><time>${t}</time><span class="who">${esc(e.who)}:</span> ${esc(e.text)}<span class="prov">${esc(e.provider)}</span></li>`;
    return `<li class="${e.important ? 'important' : ''}"><time>${t}</time>${esc(e.text)}</li>`;
  }).join('');
}

// ---------- radar map ----------
const cv = $('#map'), cx = cv.getContext('2d');
let view = null;
function computeView() {
  const me = S.airline;
  const hub = apByCode.get(me.hub);
  const pts = [[hub[1], hub[2]]];
  for (const f of S.flights.filter(f => f.mine)) pts.push([f.pos.lat, f.pos.lon]);
  for (const p of S.pilots) { const a = apByCode.get(p.location); if (a) pts.push([a[1], a[2]]); }
  let [minLat, maxLat, minLon, maxLon] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const [la, lo] of pts) { minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); minLon = Math.min(minLon, lo); maxLon = Math.max(maxLon, lo); }
  const cLat = (minLat + maxLat) / 2, cLon = (minLon + maxLon) / 2;
  const k = Math.cos((cLat * Math.PI) / 180);
  let spanLon = Math.max(14, (maxLon - minLon) * 1.4, ((maxLat - minLat) * 1.4 * 2) / k);
  const spanLat = (spanLon * k) / 2;
  view = { cLat, cLon, spanLon, spanLat, k };
}
const proj = (lat, lon) => [((lon - view.cLon) / view.spanLon + 0.5) * cv.width, (0.5 - (lat - view.cLat) / view.spanLat) * cv.height];

function drawMap() {
  if (!allAirports || !S) return;
  if (!view || drawMap.n++ % 30 === 0) computeView();
  const W = cv.width, H = cv.height;
  cx.fillStyle = '#0b1a3a'; cx.fillRect(0, 0, W, H);
  // grid every 5 degrees
  cx.fillStyle = '#16305e';
  for (let lon = Math.ceil((view.cLon - view.spanLon / 2) / 5) * 5; lon < view.cLon + view.spanLon / 2; lon += 5) cx.fillRect(Math.round(proj(0, lon)[0]), 0, 2, H);
  for (let lat = Math.ceil((view.cLat - view.spanLat / 2) / 5) * 5; lat < view.cLat + view.spanLat / 2; lat += 5) cx.fillRect(0, Math.round(proj(lat, 0)[1]), W, 2);
  // airports: the dots trace the land
  const held = new Map(S.airports.filter(a => a.holder).map(a => [a.code, S.airlines.find(x => x.id === a.holder)?.color]));
  for (const [code, lat, lon, size] of allAirports) {
    const [x, y] = proj(lat, lon);
    if (x < -4 || y < -4 || x > W + 4 || y > H + 4) continue;
    const s = size >= 3 ? 4 : size >= 2 ? 3 : 2;
    cx.fillStyle = held.get(code) || (size >= 3 ? '#7ee0ff' : size >= 2 ? '#3f7fae' : '#2a5585');
    cx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
    if (held.has(code)) { cx.strokeStyle = held.get(code); cx.lineWidth = 2; cx.strokeRect(Math.round(x) - 6, Math.round(y) - 6, 12, 12); }
  }
  // hub marker
  const hub = apByCode.get(S.airline.hub);
  const [hx, hy] = proj(hub[1], hub[2]);
  cx.fillStyle = '#ffcf3f'; cx.fillRect(Math.round(hx) - 2, Math.round(hy) - 9, 4, 18); cx.fillRect(Math.round(hx) - 9, Math.round(hy) - 2, 18, 4);
  // flights
  const colors = Object.fromEntries(S.airlines.map(a => [a.id, a.color]));
  const t = gameNow();
  for (const f of S.flights) {
    const a = apByCode.get(f.from), b = apByCode.get(f.to);
    if (!a || !b) continue;
    const pts = (f.path || [[a[1], a[2]], [b[1], b[2]]]).map(([la, lo]) => proj(la, lo));
    const [x, y] = proj(f.pos.lat, f.pos.lon);
    cx.globalAlpha = f.mine ? 0.8 : 0.35;
    cx.fillStyle = colors[f.airlineId];
    for (let k = 1; k < pts.length; k++) {
      const [x1, y1] = pts[k - 1], [x2, y2] = pts[k];
      const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1) / 8));
      for (let i = 0; i <= steps; i++) cx.fillRect(Math.round(x1 + (x2 - x1) * i / steps), Math.round(y1 + (y2 - y1) * i / steps), 2, 2);
      if (f.mine && k < pts.length - 1) { cx.fillRect(Math.round(x2) - 2, Math.round(y2) - 2, 4, 4); }
    }
    cx.globalAlpha = 1;
    const s = f.mine ? 8 : 6;
    cx.fillStyle = '#0a1230'; cx.fillRect(Math.round(x - s / 2) - 1, Math.round(y - s / 2) - 1, s + 2, s + 2);
    cx.fillStyle = colors[f.airlineId]; cx.fillRect(Math.round(x - s / 2), Math.round(y - s / 2), s, s);
    if (f.mine) { cx.fillStyle = '#fff'; cx.font = '14px "Pixelify Sans", sans-serif'; cx.fillText(f.to, Math.round(x + 7), Math.round(y - 6)); }
  }
}
drawMap.n = 0;
cv.addEventListener('click', e => {
  if (!view || !allAirports) return;
  const r = cv.getBoundingClientRect();
  const mx = ((e.clientX - r.left) / r.width) * cv.width, my = ((e.clientY - r.top) / r.height) * cv.height;
  let best = null, bd = 14 ** 2;
  for (const a of allAirports) { const [x, y] = proj(a[1], a[2]); const d = (x - mx) ** 2 + (y - my) ** 2; if (d < bd || (d < bd * 1.5 && best && a[3] > best[3])) { bd = Math.min(bd, d); best = a; } }
  if (best) openAirport(best[0]);
});

// ---------- flight plans ----------
const nm = km => Math.round(km / 1.852);
const altLabel = (ft, rules) => (rules === 'IFR' && ft >= 18000 ? `FL${String(Math.round(ft / 100)).padStart(3, '0')}` : `${num(ft)} ft`);
function planHtml(p, fmsUrl) {
  const wps = p.waypoints;
  const type = S?.aircraftTypes.find(t => t.id === p.aircraftType);
  return `<div class="plan-sum">
      <div><b>${esc(p.from)} → ${esc(p.to)}</b><span>${p.rules ? esc(p.rules) : 'Imported'}${type ? ` · ${esc(type.name)} (${esc(type.icaoHint)})` : ''}</span></div>
      <div><b>${nm(p.routeKm)} nm</b><span>${num(p.routeKm)} km${p.directKm ? `, direct ${nm(p.directKm)} nm` : ''}</span></div>
      ${p.cruiseFt ? `<div><b>${altLabel(p.cruiseFt, p.rules)}</b><span>cruise${p.topFt && p.topFt < p.cruiseFt ? `, short hop tops at ${num(p.topFt)} ft` : ''}</span></div>` : ''}
      ${p.eteMin ? `<div><b>${Math.floor(p.eteMin / 60)}:${String(p.eteMin % 60).padStart(2, '0')}</b><span>en route at ${p.cruiseKt} kt</span></div>` : ''}
      ${p.fuel ? `<div><b>${num(p.fuel.blockKg)} kg</b><span>block fuel (trip ${num(p.fuel.tripKg)}, reserve ${num(p.fuel.reserveKg)})</span></div>` : ''}
      ${p.depRunway || p.arrRunway ? `<div><b>${esc(p.depRunway?.id || p.depRunway || '-')} / ${esc(p.arrRunway?.id || p.arrRunway || '-')}</b><span>departure / arrival runway</span></div>` : ''}
    </div>
    <div class="route">${esc(p.route)}</div>
    <div class="scroll"><table style="margin-top:10px"><tr><th>Waypoint</th><th>Type</th><th class="num">Leg</th><th class="num">Course</th><th class="num">Altitude</th></tr>
    ${wps.map((w, i) => `<tr><td><b>${esc(w.ident)}</b> ${w.name ? `<span class="note">${esc(w.name)}</span>` : ''}${w.freqKhz ? ` <span class="note">${w.kind === 'vor' ? (w.freqKhz / 1000).toFixed(2) : w.freqKhz}</span>` : ''}</td>
      <td>${esc(w.kind.toUpperCase())}</td><td class="num">${i ? `${nm(w.legKm)} nm` : ''}</td><td class="num">${w.courseDeg !== undefined ? `${String(w.courseDeg).padStart(3, '0')}°T` : ''}</td>
      <td class="num">${w.kind === 'airport' ? `${num(w.elev ?? w.altFt ?? 0)} ft elev` : w.altFt ? num(w.altFt) + ' ft' : ''}</td></tr>`).join('')}</table></div>
    ${(p.notes || []).map(n => `<p class="note">${esc(n)}</p>`).join('')}
    ${fmsUrl ? `<div class="acts"><a href="${fmsUrl}" download><button class="p" type="button">Download X-Plane .fms</button></a><span class="note">Put it in X-Plane 12/Output/FMS plans/</span></div>` : ''}`;
}
async function openFlightPlan(flightId) {
  try {
    const p = await api(`/api/flightplan?flight=${flightId}`);
    openDialog(`<h2>Flight plan</h2>${planHtml(p, `/api/flightplan.fms?flight=${flightId}`)}`);
  } catch (e) { toast(e.message); }
}
let planFromCode = null, planToCode = null;
airportPicker($('#planFrom'), $('#planFromResults'), (code, label) => { planFromCode = code; $('#planFrom').value = label; $('#planFromResults').innerHTML = ''; });
airportPicker($('#planTo'), $('#planToResults'), (code, label) => { planToCode = code; $('#planTo').value = label; $('#planToResults').innerHTML = ''; });
const codeOf = (picked, input) => picked || input.value.trim().split(/\s/)[0].toUpperCase();
$('#planForm').addEventListener('submit', async e => {
  e.preventDefault();
  const q = `from=${encodeURIComponent(codeOf(planFromCode, $('#planFrom')))}&to=${encodeURIComponent(codeOf(planToCode, $('#planTo')))}&type=${$('#planType').value}`;
  try { $('#planOut').innerHTML = planHtml(await api(`/api/flightplan?${q}`), `/api/flightplan.fms?${q}`); }
  catch (err) { $('#planOut').innerHTML = `<p class="bad">${esc(err.message)}</p>`; }
});
$('#planFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  if (!file) return;
  try { $('#planOut').innerHTML = planHtml(await api('/api/flightplan/import', { text: await file.text() })); }
  catch (err) { $('#planOut').innerHTML = `<p class="bad">${esc(err.message)}</p>`; }
});

// ---------- dialogs ----------
const dlg = $('#dlg');
$('#dlgClose').onclick = () => dlg.close();
function openDialog(html) { $('#dlgBody').innerHTML = html; if (!dlg.open) dlg.showModal(); }

async function openAirport(code) {
  try {
    const a = await api(`/api/airport?code=${code}`);
    const me = S.airline;
    openDialog(`<h2>${esc(a.code)} · ${esc(a.name)}</h2><p class="note">${esc(a.city || '')} ${esc(a.country)} · elevation ${num(a.elev)} ft</p>
      <h3 style="margin-top:12px">Standings</h3>
      ${a.standings.length ? `<table><tr><th>Airline</th><th class="num">Score</th><th class="num">This week</th><th>Eligible</th></tr>${a.standings.map(s => `<tr><td><span class="swatch" style="background:${s.color}"></span>${esc(s.name)}${a.holder === s.airlineId ? ' (holder)' : ''}</td><td class="num">${money(s.score)}</td><td class="num">${money(s.thisWeek)}</td><td>${s.eligible ? 'yes' : 'no'}</td></tr>`).join('')}</table>` : '<p class="note">No airline has delivered here yet.</p>'}
      <h3 style="margin-top:12px">Job board (${a.jobs.length})</h3>
      <div class="scroll"><table><tr><th>To</th><th class="num">km</th><th>Load</th><th class="num">Pay</th></tr>${a.jobs.slice(0, 30).map(j => `<tr><td>${esc(j.to)}</td><td class="num">${num(j.km)}</td><td>${j.kind === 'pax' ? `${j.amount} pax` : `${j.amount} kg`} · ${esc(j.tag)}</td><td class="num">${money(j.pay)}</td></tr>`).join('')}</table></div>
      <div class="acts">${me.focusAirports.includes(a.code) ? '' : `<button data-target-add="${a.code}">Make it a target</button>`}</div>`);
  } catch (e) { toast(e.message); }
}

function openHire() {
  openDialog(`<h2>Hire a pilot</h2><p class="note">New faces every game day. The hire fee is about 20 flight hours of their wage.</p>
    <div class="crew" style="margin-top:12px">${S.candidates.map(c => `<div class="card"><div class="top">${avatar(c.id)}<div class="who"><b>${esc(c.name)}</b><small>${esc(S.ranks[c.rankId].name)} · ${esc(c.personality)} · ${c.hours} h</small></div></div>
      <div class="row"><span>Wage</span>$${Math.round(S.ranks[c.rankId].wage * c.wageMult)}/h</div><div class="row"><span>Hire fee</span>${money(c.hireFee)}</div>
      <button class="p" data-hire="${c.id}" ${S.airline.funds < c.hireFee ? 'disabled' : ''}>Hire</button></div>`).join('') || '<p class="note">Nobody is looking right now. Check back tomorrow.</p>'}</div>`);
}

function openBuy() {
  openDialog(`<h2>Buy aircraft</h2><p class="note">Delivered to ${esc(S.airline.hub)}. Sells back for 60%.</p><div class="types" style="margin-top:12px">${S.aircraftTypes.map(t => `<div class="card">
    <div class="top"><div class="who"><b>${esc(t.name)}</b><small>${esc(t.blurb)}</small></div><b>${money(t.price)}</b></div>
    <div class="row"><span>Cruise</span>${t.cruiseKmh} km/h · range ${num(t.rangeKm)} km</div>
    <div class="row"><span>Load</span>${t.seats} seats · ${num(t.cargoKg)} kg cargo</div>
    <div class="row"><span>Running cost</span>$${t.costPerKm}/km${t.minRank ? ` · needs a ${esc(S.ranks[t.minRank].name)}` : ''}</div>
    <button class="p" data-buy="${t.id}" ${S.airline.funds < t.price ? 'disabled' : ''}>Buy</button></div>`).join('')}</div>`);
}

// ---------- events ----------
document.addEventListener('change', act(async e => {
  const card = e.target.closest('[data-pilot]');
  if (e.target.matches('[data-focus]')) await api('/api/focus', { pilotId: card.dataset.pilot, focus: e.target.value });
  if (e.target.matches('[data-assign]')) await api('/api/assign', { pilotId: card.dataset.pilot, aircraftId: e.target.value || null });
  if (e.target.name === 'ai') { aiStatus = await api('/api/ai', { provider: e.target.value }); }
  if (e.target.id === 'speed') await api('/api/time', { scale: Number(e.target.value) });
}));
document.addEventListener('click', act(async e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.id === 'hireBtn') return openHire();
  if (b.id === 'buyBtn') return openBuy();
  if (b.dataset.airport) return openAirport(b.dataset.airport);
  if (b.dataset.planFlight) return openFlightPlan(b.dataset.planFlight);
  if (b.dataset.hire) { await api('/api/hire', { candidateId: b.dataset.hire }); dlg.close(); }
  if (b.dataset.buy) { await api('/api/buy', { type: b.dataset.buy }); dlg.close(); }
  if (b.dataset.sell && confirmInline(b, 'Sell?')) await api('/api/sell', { aircraftId: b.dataset.sell });
  if (b.hasAttribute('data-fire') && confirmInline(b, 'Sure?')) await api('/api/fire', { pilotId: b.closest('[data-pilot]').dataset.pilot });
  if (b.dataset.untarget) await api('/api/targets', { airports: S.airline.focusAirports.filter(c => c !== b.dataset.untarget) });
  if (b.dataset.targetAdd) { await api('/api/targets', { airports: [...S.airline.focusAirports, b.dataset.targetAdd] }); dlg.close(); }
}));
// Two-step confirm without browser dialogs: first click arms the button.
function confirmInline(b, label) {
  if (b.dataset.armed) return true;
  b.dataset.armed = '1'; const old = b.textContent; b.textContent = label;
  setTimeout(() => { delete b.dataset.armed; b.textContent = old; }, 3000);
  return false;
}
airportPicker($('#targetSearch'), $('#targetResults'), act(async code => {
  await api('/api/targets', { airports: [...S.airline.focusAirports, code] });
  $('#targetSearch').value = ''; $('#targetResults').innerHTML = '';
}));

// ---------- loop ----------
let busy = false;
async function refresh() {
  if (busy) return;
  busy = true;
  try {
    const st = await api('/api/state');
    st.fetchedAt = Date.now();
    S = st.setup ? st : null;
    $('#setup').hidden = !!S; $('#app').hidden = !S;
    if (S) {
      if (!allAirports) { allAirports = await api('/api/airports/all'); apByCode = new Map(allAirports.map(a => [a[0], a])); }
      render();
    }
  } catch (e) { console.error(e); } finally { busy = false; }
}
async function refreshAi() { try { aiStatus = await api('/api/ai'); } catch {} }
await refreshAi();
await refresh();
setInterval(refresh, 3000);
setInterval(refreshAi, 15000);
setInterval(() => { if (S) { drawMap(); const w = $('#weekLeft'); if (w) w.textContent = dur(S.weekEndsAt - gameNow()); } }, 500);
const es = new EventSource('/api/events');
es.onmessage = () => refresh();
