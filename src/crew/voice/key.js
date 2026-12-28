// A talk key that works while the simulator has the keyboard. Windows is asked
// about this one key only, whether it is down; no other key is looked at.
import { spawn } from 'node:child_process';

export const KEYS = { off: 0, 'right ctrl': 0xA3, 'scroll lock': 0x91, pause: 0x13, f13: 0x7C };

const script = code => `Add-Type -Namespace Crew -Name Key -MemberDefinition '[DllImport("user32.dll")] public static extern short GetAsyncKeyState(int k);'
$was = $false; $n = 0
while ($true) {
  $down = ([Crew.Key]::GetAsyncKeyState(${code}) -band 0x8000) -ne 0
  if ($down -ne $was) { [Console]::Out.WriteLine($(if ($down) { 'down' } else { 'up' })); $was = $down }
  if (++$n % 100 -eq 0 -and -not (Get-Process -Id ${process.pid} -ErrorAction SilentlyContinue)) { exit }
  Start-Sleep -Milliseconds 15
}`;

export class TalkKey {
  constructor(onTalk, { run = spawn, platform = process.platform } = {}) { Object.assign(this, { onTalk, run, platform }); this.child = null; this.down = false; }
  set(name) {
    this.close();
    if (!KEYS[name] || this.platform !== 'win32') return;
    const child = this.child = this.run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script(KEYS[name])], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', d => {
      const lines = (rest + d).split(/\r?\n/); rest = lines.pop();
      if (this.child === child) for (const l of lines) if (l === 'down' || l === 'up') this.#press(l === 'down');
    });
    const gone = e => { if (this.child !== child) return; this.child = null; this.#press(false); console.error(`The talk key stopped working${e?.message ? `: ${e.message}` : ''}`); };
    child.on('error', gone); child.on('exit', () => gone());
  }
  get ready() { return Boolean(this.child); }
  #press(down) { if (down !== this.down) this.onTalk(this.down = down); }
  close() { const c = this.child; this.child = null; this.#press(false); c?.kill(); }
}
