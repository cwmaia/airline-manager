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

  close() { try { this.ws?.close(); } catch {} }
}
