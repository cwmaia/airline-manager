// X-Plane as the talking crew sees it. Every simulator gives the same things:
//   name, aircraft, path, known, missing, talkReady, live, state(), changed(),
//   hands (small orders, or null), screen() (flight computer lines, or null), close()
// and, where they differ from the usual: flyer, can, limits.
import { XPlaneClient } from './webapi.js';
import { Watch } from './watch.js';
import { Hands } from './hands.js';
import { Fmc } from './fmc.js';
import { decodeBytes } from './aircraft.js';
import { loadSettings } from '../../crew/settings.js';

export async function joinXPlane({ talkCommand, onTalk }) {
  const { host, port } = loadSettings().xplane, client = new XPlaneClient(`http://${host}:${port}`);
  await client.connect();
  try {
    const watch = await new Watch(client, { ptt: talkCommand, onTalk }).start(), known = watch.profile?.id === 'zibo738';
    const hands = known ? await new Hands(client, watch.profile).start().catch(e => (console.error(e.message), null)) : null;
    let retries = 3;
    return {
      name: 'X-Plane', aircraft: watch.aircraft, path: watch.path, known, missing: watch.missing, talkReady: watch.talkReady, hands,
      get live() { return Boolean(client.ws); },
      state: () => watch.state(),
      // another aircraft was loaded, or its plugins were still starting: join again
      async changed() {
        const path = decodeBytes(await client.get('sim/aircraft/view/acf_relative_path'));
        return path !== watch.path || ((!watch.talkReady || (watch.profile && watch.missing.length)) && retries-- > 0);
      },
      screen: () => (watch.profile?.fmc ? new Fmc(client, watch.profile.fmc).screen() : null),
      close: () => client.close(),
    };
  } catch (e) { client.close(); throw e; }
}
