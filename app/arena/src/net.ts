import type { Creature, Food, Shot, Snap, StateMessage, World } from './types';

// The arena's socket: the hub's `/ws`, which the login cookie authorises. The hub sends the map once ("world"), then a "state" a tick. Snapshots are kept for a second so the view can draw a
// little in the past, between two of them, and stay smooth whatever the tick rate.

const RECONNECT_MS = 1000;

/** Names arrive html-escaped, as every name the app sends; the canvas and textContent want them plain. */
function unescape(s: string): string {
  return s.includes('&') ? s.replace(/&(amp|lt|gt|#34|#39|quot);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', '#34': '"', '#39': "'", quot: '"' })[e]!) : s;
}

export type Status = 'offline' | 'connecting' | 'open' | 'lost' | 'kicked';

export class Net {
  world: World | null = null;
  name: string | null = null; // the name this connection plays under
  snaps: Snap[] = [];
  food = new Map<number, Food>(); // the food in the latest state's view: each sent once as it comes in, its id as it leaves
  status: Status = 'offline';
  private socket: WebSocket | null = null;
  private offset = NaN; // local seconds minus server seconds, from the quickest message lately
  private wanted = false;

  /** Opens the socket as the logged-in player. */
  connect(): void {
    this.wanted = true;
    if (this.socket) return;
    this.status = 'connecting';
    const s = (this.socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`));
    let opened = false;
    s.onopen = () => {
      opened = true;
      this.status = 'open';
    };
    s.onmessage = (e) => this.receive(JSON.parse(e.data as string) as { type: string });
    s.onclose = () => {
      if (this.socket !== s) return; // an old socket, closed to open another
      this.socket = null;
      this.snaps = [];
      this.food.clear();
      this.offset = NaN;
      if (this.status === 'kicked') return;
      this.status = opened ? 'lost' : 'offline';
      if (this.wanted && opened) setTimeout(() => this.wanted && this.connect(), RECONNECT_MS);
    };
  }

  close(): void {
    this.wanted = false;
    const s = this.socket;
    this.socket = null;
    s?.close();
    this.snaps = [];
    this.food.clear();
    this.status = 'offline';
  }

  send(m: object): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(m));
  }

  /** The server's clock at `at` (local seconds on performance.now()'s timeline), as best this side can tell. */
  serverNow(at: number): number {
    return at - this.offset;
  }

  private receive(m: { type: string }): void {
    if (m.type === 'hello') {
      this.name = unescape((m as { type: string; name: string }).name);
    } else if (m.type === 'world') {
      this.world = m as World;
      for (const s of this.world.species) s.name = unescape(s.name);
    } else if (m.type === 'kicked') {
      this.status = 'kicked';
    } else if (m.type === 'state') {
      const st = m as StateMessage;
      const o = performance.now() / 1000 - st.t;
      if (Number.isNaN(this.offset) || o < this.offset || o - this.offset > 1) this.offset = o;
      else this.offset += (o - this.offset) * 0.01;
      const creatures = new Map<number, Creature>();
      const last = this.snaps.at(-1)?.creatures;
      for (const r of st.c) {
        if (r.length === 9) {
          const [id, x, y, a, sp, hp, flags, name, lv] = r;
          creatures.set(id, { id, x, y, a, sp, hp, flags, name: unescape(name), lv });
        } else {
          const [id, x, y, a, hp, flags, lv] = r;
          const { sp, name } = last!.get(id)!; // the server sends this short row only for a creature in its last state
          creatures.set(id, { id, x, y, a, sp, hp, flags, name, lv });
        }
      }
      const gone: Food[] = [];
      if (st.g) for (const id of st.g) {
        gone.push(this.food.get(id)!);
        this.food.delete(id);
      }
      for (const [id, x, y, kind] of st.f) this.food.set(id, { id, x, y, kind, t: st.t });
      const shots = new Map<number, Shot>();
      for (const [id, x, y, sp, lv] of st.p) shots.set(id, { id, x, y, sp, lv });
      if (st.me && !st.me.alive) st.me.by = unescape(st.me.by);
      for (const row of st.lb) row.name = unescape(row.name);
      const apex = st.apex ?? { theme: 'calm', sp: -1 };
      if (apex.name) apex.name = unescape(apex.name);
      this.snaps.push({ t: st.t, x: st.x, y: st.y, me: st.me, creatures, gone, shots, eaten: st.e, board: st.lb, apex, played: false });
      const keep = st.t - 1;
      while (this.snaps.length > 2 && this.snaps[0]!.t < keep) this.snaps.shift();
    }
  }
}
