// Watches the captain's joystick without touching it: stick.held is true while it is clearly pushed.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
export function watchStick(onChange = () => {}, onAxes = () => {}) {
  const stick = { held: false, state: 'starting', close: () => p?.kill() };
  if (process.platform !== 'win32') { stick.state = 'none'; return stick; }
  const p = spawn('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', fileURLToPath(new URL('./stick.ps1', import.meta.url)), '-ParentId', String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const word = w => { if (w.startsWith('axes ')) { stick.axes = w.slice(5); return onAxes(stick.axes); } if (w === stick.state) return; stick.state = w; stick.held = w === 'held'; onChange(w); };
  let rest = ''; p.stdout.on('data', b => { rest += b; const l = rest.split(/\r?\n/); rest = l.pop(); l.filter(Boolean).forEach(word); });
  p.on('error', () => word('none')); p.on('exit', () => word('none')); process.on('exit', () => p.kill());
  return stick;
}
