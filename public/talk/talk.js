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
    pill(status.sim, `${status.aircraft}, ${status.sim}`, 'No simulator connected'), pill(status.key, 'Claude ready', 'No API key'),
    pill(status.speech, 'Speech ready', 'Speech not installed'), pill(!micError, 'Microphone on', micError),
    ...(status.sim ? [pill(status.talkButton, 'Talk button ready', 'No talk button')] : []));
  $('plan').textContent = `${status.plan ?? 'No SimBrief plan loaded'}. Credit used since start: about $${(status.cost ?? 0).toFixed(2)}`;
  $('forget').hidden = !status.key;
  const o = status.options;
  if (o) { for (const k of ['model', 'voice', 'talkKey', 'talkCommand', 'talkative', 'project']) if (document.activeElement !== $(k)) $(k).value = o[k]; for (const k of ['takeoffCallouts', 'sayCopilot', 'keepSound', 'voiceOnly']) $(k).checked = o[k]; }
}
const first = await (await fetch('/api/talk/status')).json();
for (const [k, v] of Object.entries(first.models)) $('model').add(new Option(v, k));
for (const v of first.voices) $('voice').add(new Option(v[0].toUpperCase() + v.slice(1), v));
for (const k of first.keys) $('talkKey').add(new Option(k[0].toUpperCase() + k.slice(1), k));
show(first);
for (const k of ['model', 'voice', 'talkKey', 'talkCommand', 'talkative', 'project']) $(k).onchange = tell(() => post('options', { [k]: $(k).value }), 'Saved');
for (const k of ['takeoffCallouts', 'sayCopilot', 'keepSound', 'voiceOnly']) $(k).onchange = tell(() => post('options', { [k]: $(k).checked }), 'Saved');
$('keyform').onsubmit = tell(async () => { await post('key', { key: $('key').value }); $('key').value = ''; show({ key: true }); }, 'Key saved on this PC');
$('forget').onclick = tell(async () => { await post('forget-key'); show({ key: false }); }, 'Key removed');
$('reload').onclick = tell(async () => show(await post('plan')), 'Plan loaded');
$('type').onsubmit = e => { e.preventDefault(); const t = $('text').value; $('text').value = ''; wake(); post('ask', { text: t }).catch(x => note(x.message, true)); };

let mic = null, sound = [], holding = false;
// ---- playing: one sound at a time, urgent ones first
const out = new AudioContext();
const wake = () => { if (out.state === 'suspended') out.resume(); };
let queue = [], playing = null;
function stop() { queue = queue.filter(q => q.urgent); if (playing && !playing.urgent) { playing.stop(); playing = null; } speechSynthesis.cancel(); quiet(); }
const quiet = () => { if (!playing) mic?.port.postMessage('unmute'); };
function next() {
  if (playing || !queue.length) return;
  if (holding && !queue[0].urgent) return;                   // it would talk into the open microphone
  const s = queue.shift();
  const done = () => { if (playing === s) { playing = null; quiet(); next(); } };
  mic?.port.postMessage('mute');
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

// ---- which microphone and speaker. Browsers can hand out new ids, so the name is kept too.
const chosen = kind => { try { return JSON.parse(localStorage.getItem(kind)) ?? { id: '', name: '' }; } catch { return { id: '', name: '' }; } };
const say = (t, bad) => { $('soundMsg').textContent = t; $('soundMsg').className = `msg ${bad ? 'bad' : 'ok'}`; };
const DEVICES = { micDevice: 'audioinput', outDevice: 'audiooutput' };
async function find(box) {
  const want = chosen(box), all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === DEVICES[box] && d.label && !['default', 'communications'].includes(d.deviceId));
  const got = want.id ? all.find(d => d.deviceId === want.id) ?? all.find(d => d.label === want.name) : null;
  $(box).replaceChildren(new Option('Windows default', ''), ...all.map(d => new Option(d.label, d.deviceId)));
  if (want.id && !got) $(box).add(new Option(`${want.name} (not connected, using the default)`, want.id));
  $(box).value = got?.deviceId ?? want.id;
  return got?.deviceId ?? '';
}
async function setOut() {
  if (!out.setSinkId) { $('outDevice').disabled = $('testOut').disabled = true; return say('This browser can only use the Windows default speaker. Use Edge or Chrome to choose one.', true); }
  const id = await find('outDevice');
  if (out.sinkId !== id) await out.setSinkId(id);
}
const choose = (box, fn, name) => async () => {
  localStorage.setItem(box, JSON.stringify({ id: $(box).value, name: $(box).selectedOptions[0].text }));
  try { await fn(); say(`${name} saved. Press Test to check it.`); } catch { say(`I can't use that ${name.toLowerCase()}`, true); }
};
$('micDevice').onchange = choose('micDevice', () => openMic(), 'Microphone');
$('outDevice').onchange = choose('outDevice', setOut, 'Speaker');
let settle;
navigator.mediaDevices.ondevicechange = () => { clearTimeout(settle); settle = setTimeout(async () => {
  await setOut().catch(() => say("I can't use that speaker", true));
  if (await find('micDevice') !== mic?.device) openMic();
}, 500); };
$('testOut').onclick = () => {
  wake();
  [660, 880].forEach((hz, i) => {
    const tone = out.createOscillator(), vol = out.createGain(), t = out.currentTime + 0.1 + i * 0.35;
    tone.frequency.value = hz; vol.gain.setValueAtTime(0.25, t); vol.gain.exponentialRampToValueAtTime(0.001, t + 0.33);
    tone.connect(vol).connect(out.destination); tone.start(t); tone.stop(t + 0.35);
  });
  say('You should hear two tones now');
};
$('testMic').onclick = async () => {
  if (!mic) return say(micError || 'No microphone', true);
  wake(); mic.wake(); stop();
  $('testMic').disabled = true;
  const parts = [], rec = new MediaRecorder(mic.stream), peak = watchLevel($('level'));
  rec.ondataavailable = e => parts.push(e.data);
  say('Say something. I listen for three seconds and play it back.');
  try {
    const ended = new Promise(r => { rec.onstop = r; });
    rec.start(); setTimeout(() => rec.state !== 'inactive' && rec.stop(), 3000);
    await ended;
    if (peak() < SILENT) say('I heard nothing from this microphone', true);
    else {
      const node = out.createBufferSource();
      node.buffer = await out.decodeAudioData(await new Blob(parts).arrayBuffer());
      node.connect(out.destination); node.start();
      say('I heard you. This is how it sounded.');
    }
  } catch { say('The microphone test failed', true); }
  peak(); $('testMic').disabled = false;
};
// Shows the sound level in a bar until it is asked for the loudest moment.
const SILENT = 0.01;
function watchLevel(bar) {
  const { meter } = mic, data = new Float32Array(meter.fftSize);
  let top = 0, timer = setInterval(() => { meter.getFloatTimeDomainData(data); const now = data.reduce((a, v) => Math.max(a, Math.abs(v)), 0); top = Math.max(top, now); bar.value = Math.sqrt(now); }, 50);
  return () => { clearInterval(timer); bar.value = 0; return top; };
}

// ---- microphone
let opening = 0;
async function openMic() {
  const turn = ++opening;
  if (mic) { mic.stream.getTracks().forEach(t => t.stop()); mic.context.close(); mic = null; hold(false); }
  try {
    const device = await find('micDevice');
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(device ? { deviceId: { exact: device } } : {}), channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    const ctx = new AudioContext({ sampleRate: 16000 });
    await ctx.audioWorklet.addModule('/mic.js');
    if (turn !== opening) { stream.getTracks().forEach(t => t.stop()); ctx.close(); return; }
    const source = ctx.createMediaStreamSource(stream), meter = ctx.createAnalyser();
    mic = Object.assign(new AudioWorkletNode(ctx, 'mic', { numberOfOutputs: 0 }), { stream, meter, device });
    source.connect(mic); source.connect(meter);
    if (playing) mic.port.postMessage('mute');
    mic.port.onmessage = e => (e.data === 'end' ? sendSound() : sound.push(e.data));
    mic.wake = () => ctx.state === 'suspended' && ctx.resume();
    stream.getAudioTracks()[0].onended = () => { micError = 'Microphone lost'; mic = null; show({}); setTimeout(openMic, 3000); };
    micError = '';
    await find('micDevice');                                 // names are only known once the microphone is allowed
    await setOut().catch(() => say("I can't use that speaker", true));
  } catch (e) { if (turn !== opening) return; micError = e.name === 'NotAllowedError' ? 'Microphone blocked' : 'No microphone'; }
  show({});
}
const heard = (t, bad) => { $('heard').textContent = t; $('heard').className = `msg ${bad ? 'bad' : 'ok'}`; };
let level = null, loudest = 0;
function hold(down) {
  if (down === holding) return;
  holding = down;
  $('talk').classList.toggle('on', down);
  $('talk').textContent = down ? 'Listening...' : 'Hold to talk';
  if (down) { stop(); sound = []; mic?.wake(); level = mic && watchLevel($('live')); heard(mic ? '' : `${micError || 'No microphone'}. Choose one under Sound.`, true); }
  else { loudest = level?.() ?? 0; level = null; }
  mic?.port.postMessage(down);
  if (!down) next();
}
async function sendSound() {
  const n = sound.reduce((a, b) => a + b.length, 0), pcm = new Int16Array(n);
  let i = 0;
  for (const b of sound) for (const v of b) pcm[i++] = Math.max(-1, Math.min(1, v)) * 32767;
  sound = [];
  if (n < 16000 * 0.8) return heard('Hold the button while you speak, and let go when you are done', true);  // half a second of it is from before the press
  const silent = loudest < SILENT;
  if (silent) heard('No sound came from your microphone. Choose another one under Sound, or check its mute switch.', true);
  const r = await fetch('/api/talk/heard', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: pcm });
  const j = await r.json();
  if (!r.ok) heard(j.error, true); else if (!j.text) silent || heard("I heard sound but no words. Try again a little closer to the microphone.", true); else heard(`I heard: ${j.text}`);
}
const press = down => { if (down) { wake(); post('hush').catch(() => {}); } hold(down); };
$('talk').onpointerdown = e => { $('talk').setPointerCapture(e.pointerId); press(true); };
$('talk').onpointerup = $('talk').onpointercancel = () => press(false);
const typing = e => /INPUT|SELECT|BUTTON/.test(e.target.tagName) && e.target.id !== 'talk';
// a button or list keeps the focus after a click, and would then take the space bar
addEventListener('click', e => { if (e.detail && e.target.tagName === 'BUTTON') e.target.blur(); });
addEventListener('change', e => { if (e.target.tagName === 'SELECT') e.target.blur(); });
addEventListener('keydown', e => { if (e.code === 'Space' && !typing(e)) { e.preventDefault(); if (!e.repeat) press(true); } });
addEventListener('keyup', e => { if (e.code === 'Space' && !typing(e)) { e.preventDefault(); press(false); } });

// ---- live events
const LABEL = { you: 'You', crew: 'Claude', callout: 'Callout' };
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
events.onerror = () => show({ sim: null });
openMic();
