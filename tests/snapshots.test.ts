// Знімки для клієнта: лише гравці поблизу, нік один раз, нічого не змінилось — нічого не шлемо (крім keepalive).
import assert from "node:assert/strict";
import { INTEREST_X, INTEREST_Y, SNAP_KEEPALIVE_MS } from "../shared/constants.js";
import { Player } from "../server/game/Player.js";
import { newSnapState, snapshotFor, wireEntries } from "../server/network/Snapshots.js";

export function run(): void {
  const A = new Player(1, "Alpha", 0, 0);
  const B = new Player(2, "Bravo", 100, 50);
  const C = new Player(3, "Charlie", INTEREST_X + 50, 0); // далеко по X
  const players = [A, B, C];
  const st = newSnapState();
  let now = 10_000;
  const snap = (tick: number) => snapshotFor(wireEntries(players), 1, st, tick, now);

  // 1. Перший знімок: я і Bravo (поряд), без Charlie; ніки — один раз
  const s1 = JSON.parse(snap(1)!);
  assert.equal(s1.t, "snap");
  assert.deepEqual(s1.p.map((w: number[]) => w[0]), [1, 2]);
  assert.deepEqual(s1.n, [[1, "Alpha"], [2, "Bravo"]]);
  assert.deepEqual(s1.p[1], [2, 100, 50, 1, 0, 0], "формат [id, x, y, level, dir, mv]");

  // 2. Нічого не змінилось — нічого не шлемо
  now += 50; assert.equal(snap(2), null);
  now += 50; assert.equal(snap(3), null);

  // 3. Не рідше ніж раз на SNAP_KEEPALIVE_MS (без ніків)
  now += SNAP_KEEPALIVE_MS;
  const s4 = JSON.parse(snap(4)!);
  assert.equal(s4.n, undefined);
  assert.equal(s4.tick, 4);

  // 4. Хтось рушив — шлемо
  B.x = 104.55; B.moving = true; now += 50;
  const s5 = JSON.parse(snap(5)!);
  assert.deepEqual(s5.p[1], [2, 104.6, 50, 1, 0, 1], "координати до 0.1, mv=1");
  assert.equal(s5.n, undefined, "нік Bravo вже відомий");

  // 5. Charlie підійшов у зону — з'являється з ніком, один раз
  C.x = INTEREST_X - 10; now += 50;
  const s6 = JSON.parse(snap(6)!);
  assert.deepEqual(s6.n, [[3, "Charlie"]]);
  assert.equal(s6.p.length, 3);
  C.x += 1; now += 50;
  assert.equal(JSON.parse(snap(7)!).n, undefined);

  // 6. Межа по Y теж працює; сам гравець завжди в знімку
  C.x = 0; C.y = INTEREST_Y + 1; now += 50;
  assert.deepEqual(JSON.parse(snap(8)!).p.map((w: number[]) => w[0]), [1, 2]);
  const far = newSnapState();
  A.x = 5000; A.y = 5000;
  assert.deepEqual(JSON.parse(snapshotFor(wireEntries(players), 1, far, 9, now)!).p.map((w: number[]) => w[0]), [1], "навіть сам у порожнечі — я в знімку");
  A.x = 0; A.y = 0;

  // 7. Трафік: 50 гравців поряд — знімок суттєво менший, ніж старий (усі з ніками щотіка)
  const crowd = Array.from({ length: 50 }, (_, i) => new Player(100 + i, "Гравець_" + i, i * 5, i * 3));
  const first = snapshotFor(wireEntries(crowd), 100, newSnapState(), 1, now)!;
  const stc = newSnapState(); snapshotFor(wireEntries(crowd), 100, stc, 1, now);
  crowd[3]!.x += 4.5; // один рухається
  const next = snapshotFor(wireEntries(crowd), 100, stc, 2, now + 50)!;
  const old = JSON.stringify({ t: "snap", tick: 2, players: crowd.map((p) => ({ id: p.id, nick: p.nick, x: p.x, y: p.y, level: p.level, dir: p.dir, mv: p.moving })) });
  assert.ok(next.length < old.length / 2, `знімок ${next.length} Б проти старого ${old.length} Б`);
  assert.ok(first.length > next.length, "перший знімок з ніками більший за наступні");
  console.log(`snapshots: OK (50 гравців: ${old.length} Б -> ${next.length} Б за тік)`);
}
