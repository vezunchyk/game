// Інтерполяція за номером тіка сервера: нерівна доставка пакетів не повинна робити рух нерівним.
import assert from "node:assert/strict";
import { TICK_MS } from "../shared/constants.js";
import type { MsgSnapshot } from "../shared/protocol.js";
import { Interpolation, RENDER_DELAY_MS } from "../client/render/Interpolation.js";

const snap = (tick: number, x: number, extra: Partial<MsgSnapshot> = {}): MsgSnapshot => ({ t: "snap", tick, p: [[1, x, 0, 1, 2, 1]], n: [[1, "Alpha"]], ...extra });

export function run(): void {
  // 1. Рух 4.5 px за тік (90 px/с), пакети приходять із джитером 0..45 мс, кадри малюємо кожні 16.67 мс.
  {
    const ip = new Interpolation();
    let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const arrivals: { at: number; tick: number }[] = [];
    for (let tick = 1; tick <= 200; tick++) arrivals.push({ at: 5000 + tick * TICK_MS + rnd() * 45, tick });
    arrivals.sort((a, b) => a.at - b.at);
    let ai = 0, prevX = NaN, worst = 0, frames = 0;
    for (let now = 5000; now < 5000 + 200 * TICK_MS; now += 1000 / 60) {
      while (ai < arrivals.length && arrivals[ai]!.at <= now) { ip.push(snap(arrivals[ai]!.tick, arrivals[ai]!.tick * 4.5), arrivals[ai]!.at); ai++; }
      const p = ip.sample(now)[0];
      if (!p || now < 6500) { prevX = p?.x ?? NaN; continue; }
      if (!Number.isNaN(prevX)) { worst = Math.max(worst, Math.abs(p.x - prevX - 1.5)); frames++; }
      prevX = p.x;
    }
    assert.ok(frames > 300);
    assert.ok(worst < 0.25, `крок кадру відхиляється від 1.5 px не більше ніж на ${worst.toFixed(2)} px`);
  }

  // 2. Нік приходить окремо і запамʼятовується; наступні знімки без n
  {
    const ip = new Interpolation();
    ip.push(snap(1, 0), 1000);
    ip.push({ t: "snap", tick: 2, p: [[1, 4.5, 0, 1, 2, 1]] }, 1050);
    assert.equal(ip.sample(1500)[0]!.nick, "Alpha");
  }

  // 3. Сервер мовчав (нічого не змінювалось): стан у прогалині ТОЙ САМИЙ, рух стартує лише в кінці
  {
    const ip = new Interpolation();
    ip.push(snap(10, 100, { n: [[1, "Alpha"]] }), 1000 + 10 * TICK_MS);
    ip.push(snap(30, 104.5), 1000 + 30 * TICK_MS);
    const at = (tick: number) => ip.sample(1000 + tick * TICK_MS + RENDER_DELAY_MS)[0]!.x; // render-час = tick
    assert.equal(at(12), 100);
    assert.equal(at(20), 100);
    assert.equal(at(28), 100);
    assert.ok(at(29.5) > 100 && at(29.5) < 104.5);
    assert.equal(at(30), 104.5);
  }

  // 4. Сервер перезапустився (тік пішов назад) — починаємо заново, без каші
  {
    const ip = new Interpolation();
    ip.push(snap(500, 1000), 20000);
    ip.push(snap(501, 1004.5), 20050);
    ip.push(snap(3, 0), 90000);
    ip.push(snap(4, 4.5), 90050);
    const p = ip.sample(90300)[0]!;
    assert.ok(p.x >= 0 && p.x <= 4.5, `після перезапуску x=${p.x}`);
  }

  // 5. Порожньо, clear(), повтор того самого тіка
  {
    const ip = new Interpolation();
    assert.deepEqual(ip.sample(1000), []);
    ip.push(snap(1, 0), 1000); ip.push(snap(1, 999), 1010); // повтор ігнорується
    assert.equal(ip.sample(5000)[0]!.x, 0);
    ip.clear();
    assert.deepEqual(ip.sample(5000), []);
  }

  // 6. Гравець, що вийшов із зони видимості, зникає; новий з'являється
  {
    const ip = new Interpolation();
    ip.push({ t: "snap", tick: 1, p: [[1, 0, 0, 1, 0, 0], [2, 50, 0, 1, 0, 0]], n: [[1, "A"], [2, "B"]] }, 1000);
    ip.push({ t: "snap", tick: 2, p: [[1, 0, 0, 1, 0, 0]] }, 1050);
    assert.deepEqual(ip.sample(1400).map((p) => p.id), [1]);
  }
  console.log("interp: OK");
}
