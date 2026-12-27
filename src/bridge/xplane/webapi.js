// Minimal client for X-Plane 12's built-in web API (12.1.1+): REST for lookups,
// WebSocket for subscriptions and writes. No dependencies (Node 22+ has WebSocket).
export class XPlaneClient {
  constructor(base = 'http://localhost:8086') {
    this.base = base.replace(/\/$/, '');
    this.ids = new Map();      // name -> id
    this.names = new Map();    // id -> name
    this.values = new Map();   // name -> latest value
    this.listeners = new Set();
    this.reqId = 1;
  }

  async rest(path) {
    const r = await fetch(`${this.base}/api/v3${path}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error_message || `X-Plane web API ${r.status} on ${path}`);
    return j.data;
  }

  async capabilities() {
    const r = await fetch(`${this.base}/api/capabilities`);
    return r.json();
  }

  async lookup(names) {
    for (const n of names) {
      if (this.ids.has(n)) continue;
      const d = await this.rest(`/datarefs?filter[name]=${encodeURIComponent(n)}`);
      if (!d?.[0]) throw new Error(`Dataref ${n} not found (is a flight loaded?)`);
      this.ids.set(n, d[0].id); this.names.set(d[0].id, n);
    }
  }

  async get(name) {
    await this.lookup([name]);
    return this.rest(`/datarefs/${this.ids.get(name)}/value`);
  }

  // Starts a new flight (X-Plane 12.4+). See the Flight Initialization API.
  async startFlight(init) {
    const r = await fetch(`${this.base}/api/v3/flight`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: init }) });
    if (!r.ok) throw new Error(`X-Plane did not start the flight: ${r.status} ${await r.text()}`);
  }

  // X-Plane refuses connections for a while when it has just loaded a flight.
  async connectSoon(seconds = 90) {
    for (let i = 0; ; i++) {
      try { return await this.connect(); } catch (e) { if (i >= seconds / 2) throw e; await new Promise(r => setTimeout(r, 2000)); }
    }
  }

  connect() {
    const url = this.base.replace(/^http/, 'ws') + '/api/v3';
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.onopen = () => { this.ws = ws; resolve(); };
      ws.onerror = e => reject(new Error(`WebSocket error: ${e.message || 'cannot connect to ' + url}`));
      ws.onclose = () => { this.ws = null; for (const l of this.listeners) l({ closed: true }); };
      ws.onmessage = m => {
        const msg = JSON.parse(m.data);
        if (msg.type === 'dataref_update_values') {
          for (const [id, v] of Object.entries(msg.data)) {
            const n = this.names.get(Number(id));
            if (n) this.values.set(n, v);
          }
          for (const l of this.listeners) l({ update: true });
        } else if (msg.type === 'result' && !msg.success) {
          console.error('X-Plane rejected a request:', msg.error_message || JSON.stringify(msg));
        }
      };
    });
  }

  send(type, params) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify({ req_id: this.reqId++, type, params }));
    return true;
  }

  async subscribe(names) {
    await this.lookup(names);
    this.send('dataref_subscribe_values', { datarefs: names.map(n => ({ id: this.ids.get(n) })) });
  }

  // writes: [[name, value]] or [[name, value, index]]
  set(writes) {
    return this.send('dataref_set_values', {
      datarefs: writes.map(([n, value, index]) => (index === undefined ? { id: this.ids.get(n), value } : { id: this.ids.get(n), index, value })),
    });
  }

  // Runs a sim command once (like pressing a button), e.g. sim/autopilot/servos_on.
  // duration: seconds to hold it.
  async command(name, duration = 0) {
    if (!this.cmdIds) this.cmdIds = new Map();
    if (!this.cmdIds.has(name)) {
      const d = await this.rest(`/commands?filter[name]=${encodeURIComponent(name)}`);
      if (!d?.[0]) throw new Error(`Command ${name} not found`);
      this.cmdIds.set(name, d[0].id);
    }
    const r = await fetch(`${this.base}/api/v3/command/${this.cmdIds.get(name)}/activate`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ duration }),
    });
    if (!r.ok) throw new Error(`Command ${name} failed: ${r.status} ${await r.text()}`);
  }

  close() { try { this.ws?.close(); } catch {} }
}
