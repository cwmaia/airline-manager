# Read-only: says "held" when the joystick is pushed more than 30% away from its resting place, and "free" when it is back.
param([int]$ParentId)
Add-Type @"
using System;using System.Runtime.InteropServices;
public static class J{[StructLayout(LayoutKind.Sequential)]public struct I{public uint size,flags,x,y,z,r,u,v,buttons,bn,pov,r1,r2;}
[DllImport("winmm.dll")]public static extern uint joyGetPosEx(uint id,ref I i);}
"@
function Get-Pos($id) { $i = New-Object J+I; $i.size = 52; $i.flags = 255; if ([J]::joyGetPosEx($id, [ref]$i) -ne 0) { return $null }; $i }
$id = 0..15 | Where-Object { Get-Pos $_ } | Select-Object -First 1
if ($null -eq $id) { [Console]::WriteLine('none'); exit }
# resting place: the middle, which is where a sprung stick goes
$held = $false; $n = 0; $last = $null; [Console]::WriteLine('ready')
while ($true) {
  Start-Sleep -Milliseconds 40
  $p = Get-Pos $id; if (!$p) { [Console]::WriteLine('none'); exit }
  # the levers, in percent, when one moved: the simulator may give the power to the captain's lever
  $a = @($p.z, $p.r, $p.u, $p.v | ForEach-Object { [int]($_ / 655.35) })
  if (!$last -or (0..3 | Where-Object { [math]::Abs($a[$_] - $last[$_]) -ge 4 })) { $last = $a; [Console]::WriteLine('axes ' + ($a -join ' ')) }
  $d = [math]::Max([math]::Abs([int]$p.x - 32768), [math]::Abs([int]$p.y - 32768)) / 32768
  $now = if ($held) { $d -gt 0.12 } else { $d -gt 0.30 }
  $n = if ($now -ne $held) { $n + 1 } else { 0 }
  if ($n -ge 2) { $held = $now; $n = 0; [Console]::WriteLine($(if ($held) { 'held' } else { 'free' })) }
  if ($ParentId -and !(Get-Process -Id $ParentId -ErrorAction SilentlyContinue)) { exit }
}
