const $ = id => document.getElementById(id);
const post = async (path, data) => {
  const r = await fetch(`/api/talk/${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data ?? {}) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j;
};
const note = (t, bad) => { $('msg').textContent = t; $('msg').className = `msg ${bad ? 'bad' : 'ok'}`; };
const tell = (fn, done) => async e => { e?.preventDefault(); try { await fn(); note(done); } catch (x) { note(x.message, true); } };

// ---- status and settings
let status = {}, micError = '';
function show(s) {
  status = { ...status, ...s };
  const pill = (ok, good, bad) => { const p = document.createElement('span'); p.className = `pill ${ok ? 'ok' : 'bad'}`; p.textContent = ok ? good : bad; return p; };
  $('pills').replaceChildren(
    pill(status.xplane, status.aircraft, 'X-Plane not connected'), pill(status.key, 'Claude ready', 'No API key'),
    pill(status.speech, 'Speech ready', 'Speech not installed'), pill(!micError, 'Microphone on', micError),
    ...(status.xplane ? [pill(status.talkButton, 'Talk button ready', 'Talk command not found')] : []));
  $('plan').textContent = `${status.plan ?? 'No SimBrief plan loaded'}. Credit used since start: about $${(status.cost ?? 0).toFixed(2)}`;
  $('forget').hidden = !status.key;
  const o = status.options;
  if (o) { for (const k of ['model', 'voice', 'talkCommand', 'talkative', 'project']) if (document.activeElement !== $(k)) $(k).value = o[k]; for (const k of ['takeoffCallouts', 'sayCopilot']) $(k).checked = o[k]; }
}
const first = await (await fetch('/api/talk/status')).json();
for (const [k, v] of Object.entries(first.models)) $('model').add(new Option(v, k));
for (const v of first.voices) $('voice').add(new Option(v[0].toUpperCase() + v.slice(1), v));
show(first);
for (const k of ['model', 'voice', 'talkCommand', 'talkative', 'project']) $(k).onchange = tell(() => post('options', { [k]: $(k).value }), 'Saved');
for (const k of ['takeoffCallouts', 'sayCopilot']) $(k).onchange = tell(() => post('options', { [k]: $(k).checked }), 'Saved');
$('keyform').onsubmit = tell(async () => { await post('key', { key: $('key').value }); $('key').value = ''; show({ key: true }); }, 'Key saved on this PC');
$('forget').onclick = tell(async () => { await post('forget-key'); show({ key: false }); }, 'Key removed');
$('reload').onclick = tell(async () => show(await post('plan')), 'Plan loaded');
$('type').onsubmit = e => { e.preventDefault(); const t = $('text').value; $('text').value = ''; wake(); post('ask', { text: t }).catch(x => note(x.message, true)); };

// ---- playing: one sound at a time, urgent ones first
const out = new AudioContext();
const wake = () => { if (out.state === 'suspended') out.resume(); };
let queue = [], playing = null;
function stop() { queue = queue.filter(q => q.urgent); if (playing && !playing.urgent) { playing.stop(); playing = null; } speechSynthesis.cancel(); }
function next() {
  if (playing || !queue.length) return;
  const s = queue.shift();
  const done = () => { if (playing === s) { playing = null; next(); } };
  if (s.pcm) {
    const raw = Uint8Array.from(atob(s.pcm), c => c.charCodeAt(0)), pcm = new Int16Array(raw.buffer), buf = out.createBuffer(1, pcm.length, s.rate), ch = buf.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 32768;
    const node = out.createBufferSource();
    node.buffer = buf; node.connect(out.destination); node.onended = done;
    s.stop = () => { node.onended = null; node.stop(); };
    playing = s; node.start();
  } else {                                                   // speech not installed: Windows' own voice
    const u = new SpeechSynthesisUtterance(s.text);
    u.onend = u.onerror = done; s.stop = () => { u.onend = u.onerror = null; speechSynthesis.cancel(); };
    playing = s; speechSynthesis.speak(u);
  }
}
function play(s) {
  wake();
  if (s.urgent) { queue.splice(queue.filter(q => q.urgent).length, 0, s); if (playing && !playing.urgent) { playing.stop(); playing = null; } } else queue.push(s);
  next();
}

// ---- microphone
let mic = null, sound = [], holding = false;
async function openMic() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false, noiseSuppression: true, autoGainControl: true } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('/mic.js');
    mic = new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 });
    ctx.createMediaStreamSource(stream).connect(mic);
    mic.port.onmessage = e => (e.data === 'end' ? sendSound() : sound.push(e.data));
    mic.wake = () => ctx.state === 'suspended' && ctx.resume();
    stream.getAudioTracks()[0].onended = () => { micError = 'Microphone lost'; mic = null; show({}); setTimeout(openMic, 3000); };
    micError = '';
  } catch (e) { micError = e.name === 'NotAllowedError' ? 'Microphone blocked' : 'No microphone'; }
  show({});
}
function hold(down) {
  if (down === holding) return;
  holding = down;
  $('talk').classList.toggle('on', down);
  $('talk').textContent = down ? 'Listening...' : 'Hold to talk';
  if (down) { stop(); sound = []; mic?.wake(); }
  mic?.port.postMessage(down);
}
async function sendSound() {
  const n = sound.reduce((a, b) => a + b.length, 0), pcm = new Int16Array(n);
  let i = 0;
  for (const b of sound) for (const v of b) pcm[i++] = Math.max(-1, Math.min(1, v)) * 32767;
  sound = [];
  const r = await fetch('/api/talk/heard', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm });
  const j = await r.json();
  if (!r.ok) note(j.error, true); else if (!j.text) note("I didn't catch that", true); else note('');
}
const press = down => { if (down) { wake(); post('hush').catch(() => {}); } hold(down); };
$('talk').onpointerdown = e => { $('talk').setPointerCapture(e.pointerId); press(true); };
$('talk').onpointerup = $('talk').onpointercancel = () => press(false);
const typing = e => /INPUT|SELECT|BUTTON/.test(e.target.tagName) && e.target.id !== 'talk';
addEventListener('keydown', e => { if (e.code === 'Space' && !typing(e)) { e.preventDefault(); if (!e.repeat) press(true); } });
addEventListener('keyup', e => { if (e.code === 'Space' && !typing(e)) { e.preventDefault(); press(false); } });

// ---- live events
const LABEL = { you: 'You', crew: 'First officer', callout: 'Callout', 'copilot program': 'Copilot' };
const events = new EventSource('/api/talk/events');
const on = (t, fn) => events.addEventListener(t, e => fn(JSON.parse(e.data)));
on('status', show);
on('talk', d => hold(d.down));
on('hush', stop);
on('sound', s => { play(s); if (s.ms) $('speed').textContent = `Answered in ${(s.ms / 1000).toFixed(1)} s`; });
on('line', l => {
  const li = document.createElement('li'), b = document.createElement('b');
  li.className = l.who === 'you' ? 'you' : ''; b.textContent = `${LABEL[l.who] ?? l.who}: `; li.append(b, l.text);
  $('log').append(li);
  while ($('log').children.length > 200) $('log').firstChild.remove();
  $('log').scrollTop = $('log').scrollHeight;
});
on('check', c => {
  $('checkbox').hidden = false;
  $('checks').replaceChildren(...c.items.map(i => { const li = document.createElement('li'), m = document.createElement('span'); m.className = i.ok ? 'ok' : i.ok === false ? 'bad' : 'warn'; m.textContent = i.ok ? 'OK ' : i.ok === false ? 'FIX ' : 'LOOK '; li.append(m, i.say); return li; }));
});
function logbook(all) {
  if (!all.length) { const li = document.createElement('li'); li.textContent = 'Empty so far. Ask me to remember something.'; return $('logbook').replaceChildren(li); }
  $('logbook').replaceChildren(...all.slice().reverse().map(e => {
    const li = document.createElement('li'), text = document.createElement('span'), b = document.createElement('button');
    text.textContent = `${new Date(e.t).toLocaleDateString()}: ${e.text}`;
    b.className = 'g s'; b.textContent = 'Forget'; b.onclick = tell(async () => logbook(await post('forget', { t: e.t })), 'Forgotten');
    li.append(text, b);
    return li;
  }));
}
on('logbook', logbook);
logbook(await (await fetch('/api/talk/logbook')).json());
events.onerror = () => show({ xplane: false });
openMic();
