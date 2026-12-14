// Статика: кривий URL не валить сервер, ETag/304, gzip, вічний кеш тайлів з ?v=, захист від виходу за папку.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createStaticHandler } from "../server/network/Static.js";

function request(port: number, reqPath: string, opts: { method?: string; headers?: Record<string, string> } = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const r = http.request({ port, path: reqPath, method: opts.method ?? "GET", headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on("error", reject);
    r.end();
  });
}

export async function run(): Promise<void> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "static-"));
  const root = path.join(tmp, "public");
  fs.mkdirSync(path.join(root, "assets/tiles"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "public-secret"));
  const html = "<html>" + "x".repeat(3000) + "</html>";
  fs.writeFileSync(path.join(root, "index.html"), html);
  fs.writeFileSync(path.join(root, "assets/tiles/t1.png"), Buffer.from([137, 80, 78, 71, 1, 2, 3]));
  fs.writeFileSync(path.join(tmp, "public-secret/secret.txt"), "СЕКРЕТ");
  const server = http.createServer(createStaticHandler(root));
  await new Promise<void>((r) => server.listen(0, r));
  const port = (server.address() as { port: number }).port;
  try {
    // 1. Кривий URL: 400, а сервер живий (раніше decodeURIComponent кидав помилку і валив процес)
    assert.equal((await request(port, "/%E0%A4%A")).status, 400);
    assert.equal((await request(port, "/%00")).status, 400);
    assert.equal((await request(port, "/")).status, 200, "сервер після кривого URL живий");

    // 2. Не виходимо за папку (у т.ч. у сусідню з тим самим префіксом)
    for (const p of ["/../public-secret/secret.txt", "/%2e%2e/public-secret/secret.txt", "/assets/../../public-secret/secret.txt"]) {
      const r = await request(port, p);
      assert.ok(r.status === 403 || r.status === 404, `${p} -> ${r.status}`);
      assert.ok(!r.body.toString().includes("СЕКРЕТ"), "секрет не віддається");
    }

    // 3. ETag -> 304
    const first = await request(port, "/");
    assert.equal(first.status, 200);
    assert.equal(first.body.toString(), html);
    assert.equal(first.headers["cache-control"], "no-cache");
    const etag = first.headers.etag as string;
    assert.ok(etag);
    assert.equal((await request(port, "/", { headers: { "If-None-Match": etag } })).status, 304);

    // 4. gzip для тексту: менший, розпаковується в оригінал, інший ETag
    const gz = await request(port, "/", { headers: { "Accept-Encoding": "gzip, deflate" } });
    assert.equal(gz.headers["content-encoding"], "gzip");
    assert.ok(gz.body.length < html.length / 3);
    assert.equal(zlib.gunzipSync(gz.body).toString(), html);
    assert.notEqual(gz.headers.etag, etag);
    assert.equal(gz.headers.vary, "Accept-Encoding");
    assert.equal((await request(port, "/", { headers: { "Accept-Encoding": "gzip", "If-None-Match": gz.headers.etag as string } })).status, 304);

    // 5. PNG не стискаємо; з ?v= — вічний кеш, без — перевірка
    const png = await request(port, "/assets/tiles/t1.png?v=abc123");
    assert.equal(png.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(png.headers["content-encoding"], undefined);
    assert.equal((await request(port, "/assets/tiles/t1.png")).headers["cache-control"], "no-cache");

    // 6. HEAD без тіла, POST заборонено, нема файлу -> 404
    const head = await request(port, "/", { method: "HEAD" });
    assert.equal(head.status, 200); assert.equal(head.body.length, 0);
    assert.equal((await request(port, "/", { method: "POST" })).status, 405);
    assert.equal((await request(port, "/nope.js")).status, 404);

    // 7. Файл змінили -> віддається нове (кеш у памʼяті не застряг)
    fs.writeFileSync(path.join(root, "index.html"), "<html>НОВЕ" + "y".repeat(3000) + "</html>");
    const t = new Date(Date.now() + 5000); fs.utimesSync(path.join(root, "index.html"), t, t);
    const changed = await request(port, "/");
    assert.equal(changed.status, 200);
    assert.ok(changed.body.toString().includes("НОВЕ"));
    assert.notEqual(changed.headers.etag, etag);
  } finally {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log("static: OK");
}
