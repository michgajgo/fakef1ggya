// Guest multiplayer: an invite-code room, no accounts. The 6-character code is the secret,
// and every browser joins as an anonymous guest. Positions travel over the site's realtime
// channel as presence data, so the room needs no database and nothing to clean up.
//
// The room carries no game rules: each browser still runs its own race, and the other players
// are drawn as ghost cars on the same track.

export type RoomSettings = {
  circuit: string;
  laps: number;
  practice: boolean;
  tod: number;
  weather: string;
};

export type RoomPlayer = {
  id: string;
  name: string;
  team: number;
  num: number;
  s: number;
  d: number;
  lap: number;
  host: boolean;
  ready: boolean;
  settings: RoomSettings | null;
  seen: number;
};

export type RoomStatus = "connecting" | "online" | "offline" | "closed";
export type RoomPosition = { s: number; d: number; lap: number };
export type RoomIdentity = { name: string; team: number; num: number; host: boolean; ready: boolean; settings: RoomSettings | null };

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const CODE_RE = /^[A-Z0-9]{6}$/;

// the LAN room has no server-assigned connection id, so the browser makes its own
const makePollId = () => `lan-${crypto.getRandomValues(new Uint32Array(2)).join("-")}`;

export function makeRoomCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

// typed or pasted codes: uppercase, letters and digits only, at most six
export const normalizeCode = (value: string | null | undefined) => (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
export const validCode = (value: string) => CODE_RE.test(value);

const num = (value: unknown, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback;
};

function readSettings(value: unknown): RoomSettings | null {
  if (!value || typeof value !== "object") return null;
  const g = value as Record<string, unknown>;
  if (typeof g.circuit !== "string" || !g.circuit) return null;
  const tod = Number(g.tod);
  return {
    circuit: g.circuit.slice(0, 40),
    laps: num(g.laps, 1, 10, 3),
    practice: g.practice === true,
    tod: Number.isFinite(tod) ? Math.max(0, Math.min(24, tod)) : 12,
    weather: typeof g.weather === "string" ? g.weather.slice(0, 16) : "clear",
  };
}

export class Room {
  readonly code: string;
  status: RoomStatus = "connecting";
  players: RoomPlayer[] = [];
  selfId = "";
  onPlayers?: (players: RoomPlayer[]) => void;
  onStatus?: (status: RoomStatus) => void;

  private me: RoomIdentity;
  private position: RoomPosition = { s: 0, d: 0, lap: 0 };
  private socket: WebSocket | null = null;
  private stopped = false;
  private opening = false;
  private retry = 0;
  private retryTimer = 0;
  private renewTimer = 0;
  // A host that runs `npm run lan` (one computer on the same Wi-Fi) has no realtime service, only
  // a tiny JSON room endpoint. When the site has no ticket route, the room falls back to it: the
  // same presence payload is posted a few times a second and the members come back in the same
  // shape, so nothing above here changes.
  private polling = false;
  private pollTimer = 0;
  private pollId = makePollId();

  constructor(code: string, me: RoomIdentity) {
    this.code = code;
    this.me = me;
    void this.open();
  }

  setIdentity(patch: Partial<RoomIdentity>) {
    this.me = { ...this.me, ...patch };
  }

  // "ready" is part of what the others see: the room starts when everyone has pressed it
  setReady(ready: boolean) {
    this.me = { ...this.me, ready };
    this.send(this.position);
  }

  // what the other browsers see; call it a few times a second while racing
  send(position: RoomPosition) {
    this.position = position;
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(JSON.stringify({ type: "presence", data: this.payload() }));
    } catch { /* the reconnect timer will bring it back */ }
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.renewTimer);
    clearTimeout(this.pollTimer);
    const socket = this.socket;
    this.socket = null;
    try { socket?.close(1000, "left the room"); } catch { /* already gone */ }
    this.players = [];
    this.onPlayers?.([]);
    this.setStatus("closed");
  }

  private payload() {
    const { name, team, num: plate, host, ready, settings } = this.me;
    return {
      n: name.slice(0, 16),
      t: team,
      u: plate,
      s: Math.round(this.position.s * 100) / 100,
      d: Math.round(this.position.d * 100) / 100,
      l: this.position.lap,
      h: host ? 1 : 0,
      r: ready ? 1 : 0,
      g: settings ?? undefined,
    };
  }

  private setStatus(status: RoomStatus) {
    if (this.status === status) return;
    this.status = status;
    this.onStatus?.(status);
  }

  private async open() {
    if (this.stopped || this.opening || this.polling) return;
    this.opening = true;
    this.setStatus("connecting");
    try {
      const res = await fetch("/api/multiplayer/ticket", {
        method: "POST",
        credentials: "same-origin",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: this.code }),
      });
      if (this.stopped) return;
      if (!res.ok) throw new Error(`ticket ${res.status}`);
      const ticket = await res.json() as { websocketUrl?: string; expiresAt?: number };
      if (!ticket.websocketUrl) throw new Error("no socket");
      if (this.stopped) return;
      const socket = new WebSocket(ticket.websocketUrl);
      this.socket = socket;
      socket.onmessage = (event) => this.receive(String(event.data));
      socket.onclose = () => this.lost(socket);
      socket.onerror = () => this.lost(socket);
    } catch {
      // no ticket route on this host: try the LAN room endpoint before giving up
      this.polling = true;
      this.setStatus("connecting");
      void this.poll();
    } finally {
      this.opening = false;
    }
  }

  private async poll() {
    if (this.stopped) return;
    let wait = 170;
    try {
      const res = await fetch(`/api/room/${this.code}`, {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: this.pollId, data: this.payload() }),
      });
      if (!res.ok) throw new Error(`room ${res.status}`);
      const body = await res.json() as { members?: unknown[] };
      if (this.stopped) return;
      this.selfId = this.pollId;
      this.retry = 0;
      this.setStatus("online");
      if (Array.isArray(body.members)) this.apply(body.members);
    } catch {
      wait = 2500;
      this.setStatus("offline");
    }
    this.pollTimer = window.setTimeout(() => void this.poll(), wait);
  }

  private lost(socket: WebSocket) {
    if (this.stopped || this.socket !== socket) return;
    this.socket = null;
    clearTimeout(this.renewTimer);
    if (this.players.length) {
      this.players = [];
      this.onPlayers?.([]);
    }
    this.retrying();
  }

  private retrying() {
    if (this.stopped) return;
    this.setStatus("offline");
    clearTimeout(this.retryTimer);
    const wait = Math.min(15_000, 700 * 2 ** Math.min(this.retry++, 5));
    this.retryTimer = window.setTimeout(() => void this.open(), wait);
  }

  private receive(raw: string) {
    let message: unknown;
    try { message = JSON.parse(raw); } catch { return; }
    if (!message || typeof message !== "object") return;
    const m = message as { type?: string; connectionId?: string; expiresInMs?: number; members?: unknown };
    if (m.type === "ready") {
      this.selfId = typeof m.connectionId === "string" ? m.connectionId : "";
      this.retry = 0;
      this.setStatus("online");
      // a session lasts a few minutes: trade it for a fresh ticket before it runs out, so a
      // long race never loses the room
      clearTimeout(this.renewTimer);
      const ms = Number(m.expiresInMs);
      if (Number.isFinite(ms) && ms > 8_000) {
        this.renewTimer = window.setTimeout(() => { try { this.socket?.close(); } catch { /* already gone */ } }, Math.max(2_000, ms - 5_000));
      }
      this.send(this.position);
      return;
    }
    if (m.type === "presence" && Array.isArray(m.members)) this.apply(m.members);
  }

  private apply(members: unknown[]) {
    const now = Date.now();
    const list: RoomPlayer[] = [];
    for (const entry of members) {
      if (!entry || typeof entry !== "object") continue;
      const member = entry as { connectionId?: string; data?: unknown };
      const id = typeof member.connectionId === "string" ? member.connectionId : "";
      if (!id || id === this.selfId) continue;
      const data = member.data;
      if (!data || typeof data !== "object") continue;
      const d = data as Record<string, unknown>;
      const name = typeof d.n === "string" && d.n.trim() ? d.n.trim().slice(0, 16) : "게스트";
      list.push({
        id,
        name,
        team: num(d.t, 0, 20, 0),
        num: num(d.u, 1, 99, 1),
        s: Number.isFinite(Number(d.s)) ? Number(d.s) : 0,
        d: Number.isFinite(Number(d.d)) ? Number(d.d) : 0,
        lap: num(d.l, 0, 999, 0),
        host: d.h === 1,
        ready: d.r === 1,
        settings: readSettings(d.g),
        seen: now,
      });
    }
    // furthest round the lap first, so the room reads like a standings list
    list.sort((a, b) => b.lap - a.lap || b.s - a.s);
    this.players = list;
    this.onPlayers?.(list);
  }
}
