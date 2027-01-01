// A stand-in for X-Plane's web API with a parked Zibo: enough REST and
// WebSocket for the crew to look at. It fails the test on any write.
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

const L = 'laminar/B738/', P = 'sim/flightmodel/position/';
export const PARKED = {
  'sim/aircraft/view/acf_relative_path': Buffer.from('Aircraft/B737-800X/b738.acf\0').toString('base64'),
  'sim/time/paused': 0, 'sim/time/total_running_time_sec': 100, [`${P}latitude`]: 44.88, [`${P}longitude`]: -63.51, [`${P}y_agl`]: 0, [`${P}mag_psi`]: 50, [`${P}groundspeed`]: 0, [`${P}vh_ind_fpm`]: 0,
  'sim/cockpit2/gauges/indicators/airspeed_kts_pilot': 0, 'sim/cockpit2/gauges/indicators/altitude_ft_pilot': 477, 'sim/flightmodel/failures/onground_any': 1,
  'sim/cockpit2/engine/indicators/N1_percent': [0, 0, 0], 'sim/flightmodel/engine/ENGN_running': [0, 0, 0], 'sim/flightmodel2/gear/deploy_ratio': [1, 1, 1, 0], 'sim/cockpit2/switches/beacon_on': 1,
  'sim/flightmodel/weight/m_fuel_total': 9000, 'sim/flightmodel/weight/m_total': 62000, 'sim/cockpit2/gauges/indicators/wind_speed_kts': 6, 'sim/cockpit2/gauges/indicators/wind_heading_deg_mag': 40,
  ...Object.fromEntries(['Fwd_Cargo', 'aft_Cargo', 'L1', 'R1', 'L2', 'R2'].map(d => [`737u/doors/${d}`, 0])),
  [`${L}door/capt_window_ratio`]: 0, [`${L}door/fo_window_ratio`]: 0, [`${L}cabin_alt`]: 477, [`${L}cabin_vvi`]: 0, [`${L}cabin_pressure_diff`]: 0, [`${L}annunciator/cabin_alt`]: 0, 'sim/flightmodel/weight/m_fuel': [3900, 1200, 3900, 0, 0, 0, 0, 0, 0],
  ...Object.fromEntries([1, 2].flatMap(i => [[`${L}fuel/fuel_tank_pos_ctr${i}`, 1], [`${L}annunciator/low_fuel_press_c${i}`, 0]])),
  'sim/cockpit/pressure/max_allowable_altitude': 36000, [`${L}pressurization/knobs/landing_alt`]: 550, [`${L}toggle_switch/air_valve_ctrl`]: 0,
  [`${L}toggle_switch/bleed_air_1_pos`]: 1, [`${L}toggle_switch/bleed_air_2_pos`]: 1, [`${L}toggle_switch/bleed_air_apu_pos`]: 1, [`${L}air/l_pack_pos`]: 1, [`${L}air/r_pack_pos`]: 1, [`${L}air/isolation_valve_pos`]: 1,
  ...Object.fromEntries(['l_side', 'l_fwd', 'r_side', 'r_fwd'].map(k => [`${L}ice/window_heat_${k}_pos`, 1])), [`${L}toggle_switch/capt_probes_pos`]: 1, [`${L}toggle_switch/fo_probes_pos`]: 1, [`${L}toggle_switch/position_light_pos`]: -1,
  ...Object.fromEntries(['lft1', 'lft2', 'rgt1', 'rgt2'].map(k => [`${L}fuel/fuel_tank_pos_${k}`, 1])), [`${L}flt_ctrls/flap_lever`]: 0, [`${L}FMS/takeoff_flaps`]: 5, [`${L}parking_brake_pos`]: 1, [`${L}FMS/v1`]: 138, [`${L}FMS/vr`]: 140,
  [`${L}autopilot/mcp_alt_dial`]: 36000, [`${L}autopilot/mcp_speed_dial_kts2`]: 149, [`${L}autopilot/mcp_hdg_dial`]: 50, [`${L}autopilot/cmd_a_status`]: 0,
};

export async function fakeXPlane({ values = {}, without = [], commands = ['afk/crew/talk'] } = {}) {
  const now = { ...PARKED, ...values }, writes = [], sockets = new Set();
  for (const n of without) delete now[n];
  const names = Object.keys(now), idOf = n => names.indexOf(n) + 1;
  const frame = o => {
    const b = Buffer.from(JSON.stringify(o));
    const head = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]);
    return Buffer.concat([head, b]);
  };
  const server = createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), name = u.searchParams.get('filter[name]');
    const reply = (data, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data })); };
    if (req.method !== 'GET') { writes.push(`${req.method} ${u.pathname}`); return reply(null); }
    if (u.pathname.endsWith('/value')) return reply(now[names[Number(u.pathname.split('/').at(-2)) - 1]]);
    if (u.pathname.endsWith('/datarefs')) return reply(name in now ? [{ id: idOf(name), name }] : []);
    if (u.pathname.endsWith('/commands')) return reply(commands.includes(name) ? [{ id: 900, name }] : []);
    reply(null, 404);
  });
  server.on('upgrade', (req, socket) => {
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    let buf = Buffer.alloc(0);
    socket.on('data', d => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 6) {
        let len = buf[1] & 127, at = 2;
        if (len === 126) { len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.subarray(at, at + 4), op = buf[0] & 15, text = Buffer.from(buf.subarray(at + 4, at + 4 + len).map((b, i) => b ^ mask[i % 4]));
        buf = buf.subarray(at + 4 + len);
        if (op === 8) return socket.end();
        if (op !== 1) continue;
        const m = JSON.parse(text);
        if (m.type === 'dataref_subscribe_values') socket.write(frame({ type: 'dataref_update_values', data: Object.fromEntries(m.params.datarefs.map(({ id }) => [id, now[names[id - 1]]])) }));
        else if (m.type !== 'command_subscribe_is_active') writes.push(m.type);
      }
    });
    socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const push = o => { for (const s of sockets) s.write(frame(o)); };
  return {
    port: server.address().port, writes,
    set(v) { Object.assign(now, v); push({ type: 'dataref_update_values', data: Object.fromEntries(Object.entries(v).map(([k, x]) => [idOf(k), x])) }); },
    talk: down => push({ type: 'command_update_is_active', data: { 900: down } }),
    close() { for (const s of sockets) s.destroy(); server.close(); server.closeAllConnections(); },
  };
}
