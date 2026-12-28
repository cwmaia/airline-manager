// Keeps the last half second of sound, so the first word isn't clipped, and
// passes sound on only while the talk button is held. While the crew is speaking
// that half second is dropped, so it doesn't hear itself through the speakers.
class Mic extends AudioWorkletProcessor {
  constructor() {
    super();
    this.before = []; this.on = false; this.mute = false;
    this.port.onmessage = e => {
      if (typeof e.data === 'string') { this.mute = e.data === 'mute'; if (this.mute) this.before = []; return; }
      this.on = e.data;
      if (this.on) { for (const b of this.before) this.port.postMessage(b); this.before = []; } else this.port.postMessage('end');
    };
  }
  process([input]) {
    const c = input[0];
    if (!c) return true;
    const b = new Float32Array(c);
    if (this.on) this.port.postMessage(b); else if (!this.mute) { this.before.push(b); if (this.before.length > 40) this.before.shift(); }
    return true;
  }
}
registerProcessor('mic', Mic);
