// Інтеграційний тест: справжній сервер + справжні WebSocket-клієнти.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import http from "node:http";
import WebSocket from "ws";
import { PLAYER_SPEED, PROTOCOL_VERSION } from "../shared/constants.js";

const PORT = 7861;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function client(nick: string, token?: string) {
  const ws = new WebSocket(`ws://localhost:${PORT}`);
  const c = { ws, msgs: [] as any[], last: () => c.msgs.filter((m) => m.t === "snap").at(-1), me: -1 };
  ws.on("message", (d) => { const m = JSON.parse(d.toString()); c.msgs.push(m); if (m.t === "welcome") c.me = m.id; });
  ws.on("open", () => ws.send(JSON.stringify({ t: "login", v: PROTOCOL_VERSION, nick, token })));
  return c;
}
// Знімок v4: p = [[id, x, y, level, dir, mv], ...]
const mePos = (c: ReturnType<typeof client>) => {
  const w = c.last()?.p.find((p: number[]) => p[0] === c.me);
  return w && { x: w[1] as number, y: w[2] as number, level: w[3] as number, dir: w[4] as number, mv: w[5] === 1 };
};
const httpStatus = (path: string) => new Promise<number>((resolve, reject) => {
  http.get({ port: PORT, path }, (res) => { res.resume(); resolve(res.statusCode!); }).on("error", reject);
});

export async function run(): Promise<void> {
  const srv = spawn("node", ["dist/server.js"], { env: { ...process.env, PORT: String(PORT), RECONNECT_GRACE_MS: "2500" }, stdio: "pipe" });
  try {
    await sleep(800);

    // 0. Кривий URL не валить сервер (раніше decodeURIComponent кидав помилку і процес падав)
    assert.equal(await httpStatus("/%E0%A4%A"), 400);
    assert.equal(await httpStatus("/"), 200);

    // 1. Логін і отримання токена
    const a = client("Alpha");
    await sleep(400);
    const welcome = a.msgs.find((m) => m.t === "welcome");
    assert.ok(welcome, "не отримали welcome");
    assert.ok(welcome.token.length >= 32);

    // 2. Той самий нік без токена -> відмова (і нік онлайн, і в паузі). З токеном — див. п. 8 (підхоплення сесії).
    const thief = client("Alpha");
    await sleep(300);
    assert.equal(thief.msgs.find((m) => m.t === "error")?.code, "nick_taken");

    // 3. Погана версія і поганий нік
    const bad = new WebSocket(`ws://localhost:${PORT}`); const badMsgs: any[] = [];
    bad.on("message", (d) => badMsgs.push(JSON.parse(d.toString())));
    bad.on("open", () => bad.send(JSON.stringify({ t: "login", v: 999, nick: "Zed" })));
    await sleep(300);
    assert.equal(badMsgs[0]?.code, "bad_version");
    const bn = client("a b!");
    await sleep(300);
    assert.equal(bn.msgs.find((m) => m.t === "error")?.code, "bad_nick");

    // 4. Рух: тиснемо вправо 2с, спамимо input 40 раз/с (читерська частота) — швидкість не росте
    const start = mePos(a);
    assert.ok(start, "немає знімка");
    const t0 = Date.now();
    while (Date.now() - t0 < 2000) {
      a.ws.send(JSON.stringify({ t: "input", dx: 1, dy: 0 }));
      a.ws.send(JSON.stringify({ t: "input", dx: 1, dy: 0 }));
      await sleep(50);
    }
    const end = mePos(a);
    const dist = end.x - start.x;
    const secs = (Date.now() - t0) / 1000;
    const speed = dist / secs;
    console.log(`  швидкість по сервері: ${speed.toFixed(1)} (норма ${PLAYER_SPEED}), напрямок=${end.dir}, mv=${end.mv}`);
    assert.ok(speed > PLAYER_SPEED * 0.8 && speed < PLAYER_SPEED * 1.1, `швидкість ${speed}`);
    assert.equal(end.dir, 2);

    // 5. Читерські координати в input ігноруються (клієнт не може телепортуватись)
    const before = mePos(a);
    a.ws.send(JSON.stringify({ t: "input", dx: 0, dy: 0, x: 99999, y: 99999 }));
    await sleep(400);
    const after = mePos(a);
    assert.ok(Math.abs(after.x - before.x) < 20 && Math.abs(after.y - before.y) < 20, "телепорт спрацював!");

    // 6. Відпустили — зупинились
    await sleep(800);
    const s1 = mePos(a); await sleep(300); const s2 = mePos(a);
    assert.equal(s1.x, s2.x);
    assert.equal(s2.mv, false);

    // 6б. Стоїмо — сервер мовчить (раз на секунду keepalive): трафік не йде дарма
    const before6 = a.msgs.filter((m) => m.t === "snap").length;
    await sleep(700);
    assert.ok(a.msgs.filter((m) => m.t === "snap").length - before6 <= 1, "у спокої знімки не шлються щотіка");

    // 7. Другий гравець бачить першого, і нік Alpha приходить йому один раз
    const b = client("Bravo");
    await sleep(500);
    assert.equal(b.last().p.length, 2);
    assert.deepEqual(b.msgs.filter((m) => m.t === "snap").flatMap((m) => m.n ?? []).filter(([, nick]: [number, string]) => nick === "Alpha").length, 1);
    // 8. Розрив зв'язку не викидає з гри: гравець лишається у світі (пауза), повертається з токеном на ТЕ САМЕ місце й з тим самим id
    const c1 = client("Charlie");
    await sleep(400);
    const cw = c1.msgs.find((m) => m.t === "welcome");
    assert.ok(cw, "Charlie не увійшов");
    const t1 = Date.now();
    while (Date.now() - t1 < 600) { c1.ws.send(JSON.stringify({ t: "input", dx: 1, dy: 0 })); await sleep(50); }
    c1.ws.send(JSON.stringify({ t: "input", dx: 0, dy: 0 }));
    await sleep(300);
    const cPos = mePos(c1);
    c1.ws.terminate(); // раптовий обрив: ні close-кадру, ні попередження
    await sleep(700);
    const seenByBravo = b.last().p.find((p: number[]) => p[0] === cw.id);
    assert.ok(seenByBravo, "гравець без зв'язку зник одразу — пауза не діє");
    assert.ok(Math.abs(seenByBravo[1] - cPos.x) < 2, "гравець у паузі зрушив з місця");
    const c2 = client("Charlie", cw.token);
    await sleep(500);
    const cw2 = c2.msgs.find((m) => m.t === "welcome");
    assert.ok(cw2, "не повернулись з токеном");
    assert.equal(cw2.id, cw.id, "після повернення інший id — це вже не та сама сесія");
    assert.ok(Math.abs(mePos(c2).x - cPos.x) < 2, "після повернення інше місце");

    // 8б. Вхід з токеном, поки старий сокет ще відкритий (зміна мережі): старий закривається, сесія переходить до нового
    let oldClosed = false;
    c2.ws.on("close", () => { oldClosed = true; });
    const c3 = client("Charlie", cw.token);
    await sleep(500);
    assert.equal(c3.msgs.find((m) => m.t === "welcome")?.id, cw.id);
    assert.ok(oldClosed, "старе підключення не закрилось");
    assert.equal(c3.msgs.find((m) => m.t === "error"), undefined);

    // 8в. Не повернувся за паузу — зникає зі світу (тут пауза 2.5 с), а повернення пізніше — це звичайний вхід на збереженому місці
    c3.ws.terminate();
    await sleep(3400);
    assert.equal(b.last().p.some((p: number[]) => p[0] === cw.id), false, "після паузи гравець лишився у світі");
    const c4 = client("Charlie", cw.token);
    await sleep(500);
    assert.ok(c4.msgs.find((m) => m.t === "welcome"), "після паузи не пустило з токеном");
    assert.ok(Math.abs(mePos(c4).x - cPos.x) < 6, "після паузи позицію не збережено");
    console.log("integration: OK");
  } finally {
    srv.kill();
  }
}
