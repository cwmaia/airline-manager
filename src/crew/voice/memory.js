// What the crew knows beyond Claude itself: the handbook that comes with the
// program, the captain's own handbook and the logbook kept on this PC.
import { readFileSync, writeFileSync, appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const read = p => { try { return readFileSync(p, 'utf8'); } catch { return ''; } };
const MAX_FLIGHTS = 20, MAX_NOTES = 60;

export class Memory {
  constructor(home) { this.home = home; this.path = join(home, 'logbook.jsonl'); }

  entries() {
    return read(this.path).split('\n').flatMap(l => { try { const e = JSON.parse(l); return typeof e.text === 'string' && Number.isFinite(e.t) ? [e] : []; } catch { return []; } });
  }
  add(kind, text) {
    const e = { t: Date.now(), kind, text: String(text).replace(/\s+/g, ' ').trim().slice(0, 400) };
    if (!e.text) throw new Error('Nothing to write down');
    mkdirSync(this.home, { recursive: true });
    // two notes in the same millisecond must still be told apart
    const last = this.entries().at(-1);
    if (last && last.t >= e.t) e.t = last.t + 1;
    appendFileSync(this.path, `${JSON.stringify(e)}\n`);
    return e;
  }
  remove(t) { writeFileSync(this.path, this.entries().filter(e => e.t !== t).map(e => `${JSON.stringify(e)}\n`).join('')); }

  // Text for Claude. The newest entries matter most, so old ones drop off first.
  text() {
    const all = this.entries(), flights = all.filter(e => e.kind === 'flight').slice(-MAX_FLIGHTS), notes = all.filter(e => e.kind !== 'flight').slice(-MAX_NOTES);
    const list = a => (a.length ? a.map(e => `- ${new Date(e.t).toISOString().slice(0, 10)}: ${e.text}`).join('\n') : '- nothing yet');
    return [
      read(new URL('./handbook.md', import.meta.url)).trim(), read(join(this.home, 'handbook.md')).trim(),
      `# Logbook\nWritten by you on earlier flights. When two notes disagree, the newer one counts.\n\n## Flights\n${list(flights)}\n\n## Notes\n${list(notes)}`,
    ].filter(Boolean).join('\n\n');
  }
}
