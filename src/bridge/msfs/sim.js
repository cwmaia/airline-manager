// Thin layer over node-simconnect (LGPL, no simulator SDK files): named readings in,
// variables and events out. Loaded only when used, so the rest runs without it.
export async function openSim(name, vars) {
  const { open, Protocol, SimConnectDataType: T, SimConnectConstants: C, SimConnectPeriod: P, EventFlag: F, SimObjectType, RawBuffer } = await import('node-simconnect');
  const { handle: h } = await open(name, Protocol.SunRise);
  const s = {}, subs = [], defs = {}, events = {};
  let next = 100, titled = false, stopped = () => {};
  for (const [v, u] of Object.values(vars)) h.addToDataDefinition(1, v, u, T.FLOAT64);
  h.on('exception', e => console.error('SimConnect:', e.exceptionName ?? e.exception, 'send', e.sendId));
  h.on('error', e => console.error('SimConnect:', e.message));
  h.on('quit', () => stopped('quit')); h.on('close', () => stopped('closed'));
  h.on('simObjectData', r => { if (r.requestID !== 1) return; for (const k in vars) s[k] = r.data.readFloat64(); subs.forEach(f => f(s)); });
  const first = new Promise((ok, no) => { subs.push(() => ok()); setTimeout(() => no(new Error('No data from Flight Simulator')), 6000).unref(); });
  h.requestDataOnSimObject(1, 1, C.OBJECT_ID_USER, P.SIM_FRAME);
  await first;
  // the aircraft's own cockpit switches, by the maker's names; empty for aircraft that have none
  const sws = {}, asks = {}; h.on('inputEventsList', r => { for (const d of r.inputEventDescriptors ?? []) sws[d.name] = BigInt(d.inputEventIdHash); });
  h.on('getInputEvent', r => { asks[r.requestID]?.(r.value); delete asks[r.requestID]; });
  const listSwitches = () => { try { h.enumerateInputEvents(50); } catch { /* an older simulator */ } }; listSwitches();
  return {
    s, on: f => subs.push(f), onStop: f => { stopped = f; },
    set(v, u, x) {
      const k = `${v}|${u}`;
      if (!defs[k]) h.addToDataDefinition(defs[k] = next++, v, u, T.FLOAT64);
      const buffer = new RawBuffer(8); buffer.writeFloat64(x);
      h.setDataOnSimObject(defs[k], C.OBJECT_ID_USER, { buffer, arrayCount: 0, tagged: false });
    },
    event(e, x = 0) {
      if (!(e in events)) h.mapClientEventToSimEvent(events[e] = next++, e);
      h.transmitClientEvent(C.OBJECT_ID_USER, events[e], x >>> 0, 1, F.EVENT_FLAG_GROUPID_IS_PRIORITY);
    },
    hasSwitch: k => k in sws, listSwitches, listNames: () => Object.keys(sws).sort(),
    sw(k, x) { if (k in sws) h.setInputEvent(sws[k], x); return k in sws; },
    swRead: k => new Promise(ok => { if (!(k in sws)) return ok(null); const id = next++; asks[id] = ok; h.getInputEvent(id, sws[k]); setTimeout(() => { delete asks[id]; ok(null); }, 1500).unref(); }),
    // other aircraft nearby, read only: an airliner ahead may explain a push that no wind does
    traffic(metres = 15000, ms = 800) {
      if (!defs.traffic) { defs.traffic = next++; for (const [v, u] of [['PLANE LATITUDE', 'degrees'], ['PLANE LONGITUDE', 'degrees'], ['PLANE ALTITUDE', 'feet'], ['GROUND VELOCITY', 'knots'], ['TOTAL WEIGHT', 'pounds']]) h.addToDataDefinition(defs.traffic, v, u, T.FLOAT64); }
      const id = next++, all = []; return new Promise(ok => {
        const got = r => { if (r.requestID === id) all.push({ id: r.objectID, lat: r.data.readFloat64(), lon: r.data.readFloat64(), alt: r.data.readFloat64(), gs: r.data.readFloat64(), lb: r.data.readFloat64() }); };
        h.on('simObjectDataByType', got); setTimeout(() => { h.off('simObjectDataByType', got); ok(all.filter(a => a.id !== C.OBJECT_ID_USER)); }, ms);
        h.requestDataOnSimObjectType(id, defs.traffic, metres, SimObjectType.AIRCRAFT);
      });
    },
    // the loaded aircraft's name, asked anew each time: it changes with every flight
    title: () => new Promise((ok, no) => {
      if (!titled) { titled = true; h.addToDataDefinition(2, 'TITLE', null, T.STRING256); }
      const got = r => { if (r.requestID === 2) { clearTimeout(t); h.off('simObjectData', got); ok(r.data.readString256()); } }, t = setTimeout(() => { h.off('simObjectData', got); no(new Error('No aircraft name')); }, 5000);
      h.on('simObjectData', got); h.requestDataOnSimObject(2, 2, C.OBJECT_ID_USER, P.ONCE);
    }),
    // Runways, and with `ground` the taxiways and stands, as the simulator itself has them.
    airport(icao, ground = false) {
      const id = next++, out = { icao, runways: [], points: [], paths: [], stands: [], names: [] };
      for (const f of ['OPEN AIRPORT', 'LATITUDE', 'LONGITUDE', 'ALTITUDE', 'OPEN RUNWAY', 'LATITUDE', 'LONGITUDE', 'ALTITUDE', 'HEADING', 'LENGTH', 'WIDTH', 'PRIMARY_NUMBER', 'PRIMARY_DESIGNATOR', 'SECONDARY_NUMBER', 'SECONDARY_DESIGNATOR', 'CLOSE RUNWAY',
        ...(ground ? ['OPEN TAXI_POINT', 'TYPE', 'BIAS_X', 'BIAS_Z', 'CLOSE TAXI_POINT', 'OPEN TAXI_PARKING', 'NAME', 'NUMBER', 'BIAS_X', 'BIAS_Z', 'HEADING', 'RADIUS', 'CLOSE TAXI_PARKING', 'OPEN TAXI_PATH', 'TYPE', 'START', 'END', 'NAME_INDEX', 'CLOSE TAXI_PATH', 'OPEN TAXI_NAME', 'NAME', 'CLOSE TAXI_NAME'] : []), 'CLOSE AIRPORT']) h.addToFacilityDefinition(id, f);
      return new Promise((ok, no) => {
        const t = setTimeout(() => { off(); no(new Error(`Flight Simulator knows no airport ${icao}`)); }, 5000);
        const data = r => {
          if (r.userRequestId !== id) return; const d = r.data;
          if (r.type === 0) Object.assign(out, { lat: d.readFloat64(), lon: d.readFloat64(), elevFt: d.readFloat64() * 3.28084 });
          if (r.type === 1) out.runways.push({ lat: d.readFloat64(), lon: d.readFloat64(), elevFt: d.readFloat64() * 3.28084, hdg: d.readFloat32(), len: d.readFloat32(), wid: d.readFloat32(), names: [[d.readInt32(), d.readInt32()], [d.readInt32(), d.readInt32()]] });
          if (r.type === 14) out.points[r.itemIndex] = { type: d.readInt32(), x: d.readFloat32(), y: d.readFloat32() };
          if (r.type === 15) out.stands[r.itemIndex] = { name: d.readInt32(), number: d.readInt32(), x: d.readFloat32(), y: d.readFloat32(), hdg: d.readFloat32(), radius: d.readFloat32() };
          if (r.type === 16) out.paths.push({ type: d.readInt32(), a: d.readInt32(), b: d.readInt32(), name: d.readInt32() });
          if (r.type === 17) out.names[r.itemIndex] = d.readString32();
        };
        const end = r => { if (r.userRequestId === id) { off(); ok(out); } };
        const off = () => { clearTimeout(t); h.off('facilityData', data); h.off('facilityDataEnd', end); };
        h.on('facilityData', data); h.on('facilityDataEnd', end);
        h.requestFacilityData(id, id, icao);
      });
    },
    close: () => h.close(),
  };
}
