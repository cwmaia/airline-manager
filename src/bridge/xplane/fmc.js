// Programs an airliner's flight computer the way a pilot does: it reads the CDU
// screen, presses the key next to the words it is looking for, and checks the
// screen afterwards. Steps follow X-Plane's FMS and A330 manuals.
const CMD = k => `sim/FMS/${k}`;
const LINE = i => `sim/cockpit2/radios/indicators/fms_cdu1_text_line${i}`;
const LINES = 16;
const sleep = ms => new Promise(r => setTimeout(r, ms));

export const decodeLine = v => (typeof v === 'string' ? Buffer.from(v, 'base64').toString('utf8').replace(/\0.*$/s, '') : '');

// Line 0 is the title; each line select key then owns two lines, a small label
// above its data. Keys on the left half are "l", on the right half "r".
export function lineKey(lines, pattern) {
  for (let i = 1; i <= 12; i++) {
    const m = (lines[i] ?? '').match(pattern);
    if (m) return `ls_${Math.ceil(i / 2)}${m.index + m[0].length / 2 < 12 ? 'l' : 'r'}`;
  }
  return null;
}

// "SBGR/SBRJ" or a file name → key presses
export function typeKeys(text) {
  const special = { '/': 'slash', '-': 'minus', '.': 'period', ' ': 'space' };
  return [...text.toUpperCase()].map(c => {
    if (/[A-Z0-9]/.test(c)) return `key_${c}`;
    if (special[c]) return `key_${special[c]}`;
    throw new Error(`The CDU keyboard has no "${c}"`);
  });
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Fmc {
  constructor(client, style, { gapMs = 250 } = {}) {
    this.x = client; this.style = style; this.gapMs = gapMs;
  }

  async screen() {
    const out = [];
    for (let i = 0; i < LINES; i++) out.push(decodeLine(await this.x.get(LINE(i)).catch(() => '')));
    return out;
  }

  async press(...keys) {
    for (const k of keys) { await this.x.command(CMD(k)); await sleep(this.gapMs); }
  }

  // Messages such as NAV DATA OUT OF DATE sit on the entry line and block
  // typing, and several can be stacked: clear them all first.
  async clearEntry() {
    for (let i = 0; i < 6; i++) {
      if (!/\[.*[^ \]].*\]/.test((await this.screen())[13] ?? '')) return;
      await this.press('key_clear');
    }
  }

  async type(text) { await this.clearEntry(); await this.press(...typeKeys(text)); }

  // Presses the line select key beside `pattern`, turning pages if needed.
  async select(pattern, { pages = 1 } = {}) {
    for (let p = 0; p < pages; p++) {
      const lines = await this.screen();
      const key = lineKey(lines, pattern);
      if (key) { await this.press(key); return true; }
      if (p < pages - 1) await this.press('next');
    }
    return false;
  }

  // Loads Output/FMS plans/<name>.fms. Returns { ok, steps, screen }.
  async loadRoute(plan) {
    const name = `${plan.from}${plan.to}`;
    const steps = [];
    const fail = async reason => ({ ok: false, reason, steps, screen: await this.screen() });
    if (this.style === 'boeing') {
      await this.press('index');
      if (!await this.select(/ROUTE MENU/)) return fail('no ROUTE MENU on the index page');
      steps.push('route menu');
      if (await this.select(/CO ROUTE LIST/) && await this.select(new RegExp(`\\b${escape(name)}\\b`), { pages: 12 })) steps.push(`picked ${name} from the list`);
      else {
        await this.press('fpln');
        await this.type(name);
        if (!await this.select(/CO ROUTE/)) return fail(`${name} is not in the route list`);
        steps.push(`typed ${name} into CO ROUTE`);
      }
      await this.press('exec');
    } else {
      await this.press('key_clear', 'index');
      await this.type(name);
      if (!await this.select(/CO ?RTE/)) return fail('no CO RTE field on the INIT page');
      steps.push(`typed ${name} into CO RTE`);
    }
    // The computer has the route when both airports are on its flight plan pages.
    await this.press('fpln');
    let seen = '';
    for (let p = 0; p < 8; p++) {
      seen += (await this.screen()).slice(0, 13).join('\n') + '\n';
      if (seen.includes(plan.from) && seen.includes(plan.to)) { steps.push('route checked on the flight plan page'); return { ok: true, steps }; }
      await this.press('next');
    }
    return fail('the flight plan page does not show both airports');
  }

  async setCruise(cruiseFt) {
    const fl = String(Math.round(cruiseFt / 100));
    if (this.style === 'boeing') {
      await this.press('crz');
      await this.type(fl);
      if (!await this.select(/CRZ ALT/)) { await this.press('key_clear'); return false; }
      await this.press('exec');
    } else {
      await this.press('index');
      await this.type(fl);
      if (!await this.select(/CRZ FL/)) { await this.press('key_clear'); return false; }
    }
    return (await this.screen()).join('\n').includes(fl);
  }
}
