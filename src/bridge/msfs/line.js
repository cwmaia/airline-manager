// The copilot program's end of the line to the talking crew: a named pipe with
// one JSON object per line. See "Flight Simulator" in docs/bridge.md.
//   const line = await openLine({ hello: { aircraft, can, limits }, onOrder: async o => ({ ok, say }) });
//   line.readings({ altFt, iasKt, ... });   several times a second
//   line.state(true, 'cruise');  line.say('Turning final');  line.close();
import { createServer, connect } from 'node:net';
import { createInterface } from 'node:readline';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const MSFS_PIPE = process.env.MSFS_COPILOT_PIPE || (process.platform === 'win32' ? '\\\\.\\pipe\\afk-copilot-msfs' : join(tmpdir(), 'afk-copilot-msfs.sock'));

const answers = path => new Promise(r => { const c = connect(path, () => { c.destroy(); r(true); }); c.on('error', () => r(false)); });

export async function openLine({ hello, onOrder, path = MSFS_PIPE }) {
  const guests = new Set(), text = m => `${JSON.stringify(m)}\n`;
  let state = { event: 'state', flying: false, phase: 'idle' };
  const send = m => { for (const g of guests) g.write(text(m)); };
  const server = createServer(guest => {
    guests.add(guest);
    guest.on('close', () => guests.delete(guest)).on('error', () => guests.delete(guest));   // the crew app went away; the flight goes on
    guest.write(text({ event: 'hello', ...hello }) + text(state));
    createInterface({ input: guest }).on('line', async l => {
      let o; try { o = JSON.parse(l); } catch { return; }
      if (typeof o?.do !== 'string') return;
      const r = await Promise.resolve().then(() => onOrder(o)).catch(e => ({ ok: false, say: `That did not work: ${e.message}` }));
      if (guests.has(guest)) guest.write(text({ id: o.id, ok: Boolean(r?.ok), say: r?.say, ...(r?.pass === true ? { pass: true } : {}) }));
    }).on('error', () => {});
  });
  const listen = () => new Promise((ok, no) => { server.once('error', no); server.listen(path, () => { server.off('error', no); ok(); }); });
  try { await listen(); } catch (e) {
    if (e.code !== 'EADDRINUSE' || process.platform === 'win32' || await answers(path)) throw e;
    rmSync(path); await listen();                             // left behind by a program that is gone
  }
  return {
    // a reader that falls behind gets fewer readings, not older ones
    readings: s => { for (const g of guests) if (g.writableLength < 65536) g.write(text({ event: 'readings', state: s })); },
    state: (flying, phase) => { state = { event: 'state', flying, phase }; send(state); },
    say: (say, important = false) => send({ event: 'say', say, important }),
    done: (job, ok) => send({ event: 'done', job, ok }),
    hello: h => { hello = h; send({ event: 'hello', ...h }); },
    close: () => { for (const g of guests) g.destroy(); server.close(); },
  };
}
