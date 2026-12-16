// Клієнтське перепідключення (client/net/Connection.ts) на підробленому WebSocket: без браузера й мережі.
import assert from "node:assert/strict";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeWS {
  static OPEN = 1;
  static all: FakeWS[] = [];
  readyState = 0;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  constructor(public url: string) { FakeWS.all.push(this); }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.readyState = 3; }
  // --- керування з тесту
  open() { this.readyState = 1; this.onopen?.(); }
  recv(m: unknown) { this.onmessage?.({ data: JSON.stringify(m) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}

export async function run(): Promise<void> {
  const g = globalThis as any;
  const handlers: Record<string, (() => void)[]> = {};
  g.WebSocket = FakeWS;
  g.location = { protocol: "http:", host: "test" };
  g.window = { addEventListener: (ev: string, fn: () => void) => (handlers[ev] ??= []).push(fn) };
  g.document = { visibilityState: "visible", addEventListener: () => {} };

  const { Connection } = await import("../client/net/Connection.js");
  const welcome = (id: number, token: string) => ({ t: "welcome", id, token, tickRate: 20 });

  // 1. Розрив після входу: гра не закривається, через паузу — новий сокет з ТИМ САМИМ токеном; welcome -> "ok"
  {
    FakeWS.all.length = 0;
    const c = new Connection();
    const states: string[] = []; let closed = 0; const got: any[] = [];
    c.onState = (s) => states.push(s); c.onClose = () => closed++; c.onMessage = (m) => got.push(m);
    const p = c.connect("Nick", undefined);
    const ws1 = FakeWS.all[0]!; ws1.open(); await p;
    assert.deepEqual(ws1.sent[0], { t: "login", v: ws1.sent[0].v, nick: "Nick" });
    ws1.recv(welcome(7, "secret"));
    ws1.drop(); // вайфай -> мобільний
    assert.deepEqual(states, ["lost"]);
    assert.equal(closed, 0, "розрив викинув з гри");
    await sleep(450); // перша пауза 300 мс
    assert.equal(FakeWS.all.length, 2, "не спробував перепідключитись");
    const ws2 = FakeWS.all[1]!; ws2.open();
    assert.equal(ws2.sent[0].token, "secret", "перепідключення без токена");
    assert.equal(ws2.sent[0].nick, "Nick");
    // Нова спроба теж упала до відповіді сервера — пауза росте (0.7 с), але не здаємось
    ws2.drop(); await sleep(450);
    assert.equal(FakeWS.all.length, 2, "друга пауза має бути довшою (0.7 с)"); await sleep(400);
    assert.equal(FakeWS.all.length, 3, "не спробував утретє");
    FakeWS.all[2]!.open(); FakeWS.all[2]!.recv(welcome(8, "secret")); // пауза на сервері вичерпалась — новий id, це теж нормально
    assert.deepEqual(states, ["lost", "ok"]);
    assert.equal(closed, 0);
    // кінець тесту: зупиняємо таймери
    c.connect("X", undefined).catch(() => {}); FakeWS.all.at(-1)!.drop();
  }

  // 2. «Тихий» обрив (сокет відкритий, але сервер мовчить) ловиться підказкою браузера (подія online)
  {
    FakeWS.all.length = 0;
    const c = new Connection();
    const states: string[] = [];
    c.onState = (s) => states.push(s); c.onClose = () => {};
    const p = c.connect("Nick2", undefined);
    const ws1 = FakeWS.all[0]!; ws1.open(); await p; ws1.recv(welcome(1, "t"));
    await sleep(2000); // сервер мовчить > 1.8 с
    handlers["online"]!.forEach((f) => f());
    assert.deepEqual(states, ["lost"], "тиху смерть сокета не помічено");
    await sleep(100);
    assert.equal(FakeWS.all.length, 2, "після online не підключились одразу");
    FakeWS.all[1]!.open(); FakeWS.all[1]!.recv(welcome(1, "t"));
    assert.deepEqual(states, ["lost", "ok"]);
    c.connect("X", undefined).catch(() => {}); FakeWS.all.at(-1)!.drop();
  }

  // 3. Сервер відмовив назавжди (стара версія) — перепідключення зупиняється, людина бачить причину
  {
    FakeWS.all.length = 0;
    const c = new Connection();
    let closed = 0; const got: any[] = [];
    c.onClose = () => closed++; c.onMessage = (m) => got.push(m);
    const p = c.connect("Nick3", undefined);
    const ws1 = FakeWS.all[0]!; ws1.open(); await p; ws1.recv(welcome(1, "t"));
    ws1.drop(); await sleep(450);
    const ws2 = FakeWS.all[1]!; ws2.open(); ws2.recv({ t: "error", code: "bad_version" });
    assert.equal(closed, 1);
    assert.equal(got.at(-1).code, "bad_version");
    await sleep(900);
    assert.equal(FakeWS.all.length, 2, "після остаточної відмови не можна ходити по колу");
  }

  // 4. Вхід, що не вдався (ще до welcome), — без перепідключення: звичайний екран входу
  {
    FakeWS.all.length = 0;
    const c = new Connection();
    let closed = 0; c.onClose = () => closed++;
    const p = c.connect("Nick4", undefined).catch((e: Error) => e);
    FakeWS.all[0]!.drop();
    assert.ok((await p) instanceof Error);
    assert.equal(closed, 1);
    await sleep(450);
    assert.equal(FakeWS.all.length, 1);
  }
  console.log("connection: OK");
}
