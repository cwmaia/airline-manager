// Tiny document store on SQLite: one table per collection, rows hold JSON.
// The game keeps live state in memory and flushes changed docs every tick,
// which keeps the sim code simple and the schema easy to move to Postgres later.
import { DatabaseSync } from 'node:sqlite';

export const COLLECTIONS = ['meta', 'airlines', 'pilots', 'aircraft', 'jobs', 'flights', 'influence', 'events'];

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode=WAL');
    for (const c of COLLECTIONS) {
      this.db.exec(`CREATE TABLE IF NOT EXISTS ${c} (id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
    }
    this.dirty = new Map(); // `${coll}\u0000${id}` -> doc | null (delete)
  }
  loadAll(coll) {
    return this.db.prepare(`SELECT data FROM ${coll}`).all().map(r => JSON.parse(r.data));
  }
  put(coll, doc) { this.dirty.set(`${coll}\u0000${doc.id}`, doc); }
  del(coll, id) { this.dirty.set(`${coll}\u0000${id}`, null); }
  flush() {
    if (!this.dirty.size) return 0;
    const n = this.dirty.size;
    this.db.exec('BEGIN');
    try {
      for (const [key, doc] of this.dirty) {
        const [coll, id] = key.split('\u0000');
        if (doc) this.db.prepare(`INSERT INTO ${coll}(id,data) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data`).run(id, JSON.stringify(doc));
        else this.db.prepare(`DELETE FROM ${coll} WHERE id=?`).run(id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    this.dirty.clear();
    return n;
  }
  close() { this.flush(); this.db.close(); }
}
