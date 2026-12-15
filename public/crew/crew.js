const $ = s => document.querySelector(s);

async function api(path, body) {
  const r = await fetch(path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}

function say(el, text, kind = '') { el.textContent = text; el.className = `msg ${kind}`; }

function pill(text, kind) {
  const s = document.createElement('span');
  s.className = `pill ${kind}`;
  s.textContent = text;
  return s;
}

async function status() {
  const box = $('#status');
  try {
    const s = await api('/api/crew/status');
    box.replaceChildren(
      s.xplane.reachable ? pill(`X-Plane: ${s.xplane.aircraft}`, 'ok') : pill(`X-Plane: ${s.xplane.error}`, 'bad'),
      s.simbrief ? pill('SimBrief: set', 'ok') : pill('SimBrief: add your username', 'bad'),
    );
  } catch (e) { box.replaceChildren(pill(e.message, 'bad')); }
}

function fill(settings) {
  for (const el of $('#settings').elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split('.');
    el.value = b ? settings[a][b] : settings[a];
  }
}

async function loadSettings() {
  const { settings, savedAt } = await api('/api/crew/settings');
  fill(settings);
  $('#where').textContent = savedAt;
}

$('#settings').addEventListener('submit', async e => {
  e.preventDefault();
  const patch = {};
  for (const el of e.target.elements) {
    if (!el.name) continue;
    const [a, b] = el.name.split('.');
    const v = el.type === 'number' ? Number(el.value) : el.value.trim();
    if (b) (patch[a] ??= {})[b] = v; else patch[a] = v;
  }
  try { fill((await api('/api/crew/settings', patch)).settings); say($('#smsg'), 'Saved.', 'ok'); status(); }
  catch (err) { say($('#smsg'), err.message, 'err'); }
});

$('#fetch').addEventListener('click', async () => {
  say($('#pmsg'), 'Fetching…');
  try {
    const { briefing, plan } = await api('/api/crew/simbrief/fetch', {});
    $('#brief').textContent = briefing;
    $('#routeText').textContent = plan.route ? `Route: ${plan.route}` : '';
    $('#route').replaceChildren(...plan.waypoints.map(w => {
      const li = document.createElement('li');
      li.textContent = w.kind === 'airport' ? w.ident : `${w.ident} at ${w.altFt} ft`;
      return li;
    }));
    $('#plan').hidden = false;
    $('#send').disabled = false;
    $('#g1000').disabled = false;
    say($('#pmsg'), plan.generatedAt ? `Plan made ${new Date(plan.generatedAt).toLocaleString()}.` : '', 'ok');
  } catch (e) { say($('#pmsg'), e.message, 'err'); }
});

$('#send').addEventListener('click', async () => {
  say($('#pmsg'), 'Sending…');
  try {
    const r = await api('/api/crew/simbrief/send', {});
    const parts = [`Saved ${r.fms.split(/[\\/]/).pop()} to FMS plans.`];
    if (r.load?.ok) parts.push(`Fuel ${r.load.fuelKg ?? '-'} kg, payload ${r.load.payloadKg ?? '-'} kg set.`);
    else if (r.load) parts.push(`Fuel and payload not set: ${r.load.reason}.`);
    if (r.load?.note) parts.push(r.load.note + '.');
    say($('#pmsg'), parts.join(' '), r.load && !r.load.ok ? 'err' : 'ok');
  } catch (e) { say($('#pmsg'), e.message, 'err'); }
});

$('#g1000').addEventListener('click', async () => {
  say($('#pmsg'), 'Pressing the G1000 keys…');
  try {
    const r = await api('/api/crew/g1000/load', {});
    say($('#pmsg'), r.looksLoaded ? `Loaded ${r.file}. The GPS shows ${r.gpsWaypoint}.` : `Pressed the keys for ${r.file} (catalog entry ${r.catalogPosition} of ${r.catalogSize}) but the GPS shows "${r.gpsWaypoint || 'nothing'}". Check the MFD.`, r.looksLoaded ? 'ok' : 'err');
  } catch (e) { say($('#pmsg'), e.message, 'err'); }
});

$('#refresh').addEventListener('click', status);
loadSettings().catch(e => say($('#smsg'), e.message, 'err'));
status();
