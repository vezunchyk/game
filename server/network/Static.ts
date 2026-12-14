// ============================================================================
// server/network/Static.ts
// Віддає клієнта (папка public) по HTTP. Окремо від GameServer, щоб перевіряти без WebSocket.
//  - Кривий URL (%, нульовий байт, вихід за папку) -> 400/403/404, а НЕ падіння сервера.
//  - ETag + If-None-Match -> 304: повторний вхід майже нічого не вантажить.
//  - gzip для тексту (html/js/json/css) — стискається один раз і лежить у памʼяті.
//  - Тайли з ?v=<хеш карти> кешуються назавжди (immutable): нова карта = новий v = нові адреси.
// ============================================================================
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import zlib from "node:zlib";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json",
  ".png": "image/png", ".css": "text/css", ".ico": "image/x-icon",
};
const COMPRESSIBLE = new Set([".html", ".js", ".json", ".css"]);
const MIN_GZIP_BYTES = 1024;

interface Cached { mtimeMs: number; size: number; raw: Buffer; gzip: Buffer | null; type: string; }

export function createStaticHandler(publicDir: string): http.RequestListener {
  const root = path.resolve(publicDir);
  const cache = new Map<string, Cached>();

  function send(req: http.IncomingMessage, res: http.ServerResponse, status: number, body?: string): void {
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(req.method === "HEAD" ? undefined : body);
  }

  function respond(req: http.IncomingMessage, res: http.ServerResponse, file: string, hasV: boolean, c: Cached): void {
    const wantsGzip = c.gzip !== null && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));
    const body = wantsGzip ? c.gzip! : c.raw;
    const etag = `"${c.size.toString(16)}-${Math.floor(c.mtimeMs).toString(16)}${wantsGzip ? "-gz" : ""}"`;
    const headers: Record<string, string | number> = {
      "Content-Type": c.type,
      ETag: etag,
      Vary: "Accept-Encoding",
      // Тайли з ?v= не міняються при тому самому v -> вічний кеш; решта — «перевіряй щоразу» (але через ETag це дешево).
      "Cache-Control": hasV && file.endsWith(".png") ? "public, max-age=31536000, immutable" : "no-cache",
    };
    if (wantsGzip) headers["Content-Encoding"] = "gzip";
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); res.end(); return; }
    headers["Content-Length"] = body.length;
    res.writeHead(200, headers);
    res.end(req.method === "HEAD" ? undefined : body);
  }

  const handle = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    if (req.method !== "GET" && req.method !== "HEAD") { send(req, res, 405, "Method not allowed"); return; }
    const raw = req.url ?? "/";
    const q = raw.indexOf("?");
    const pathPart = q === -1 ? raw : raw.slice(0, q);
    const hasV = q !== -1 && new URLSearchParams(raw.slice(q + 1)).has("v");
    let urlPath: string;
    try { urlPath = decodeURIComponent(pathPart); } catch { send(req, res, 400, "Bad request"); return; }
    if (urlPath.includes("\0")) { send(req, res, 400, "Bad request"); return; }
    if (urlPath === "/favicon.ico") { res.writeHead(204).end(); return; }
    const rel = urlPath === "/" ? "index.html" : urlPath;
    const file = path.join(root, path.normalize(rel));
    // Захист: лише всередині папки public (з роздільником, щоб /public-secret не проходив як /public).
    if (file !== root && !file.startsWith(root + path.sep)) { send(req, res, 403, "Forbidden"); return; }

    fs.stat(file, (err, st) => {
      if (err || !st.isFile()) { send(req, res, 404, "Not found"); return; }
      const hit = cache.get(file);
      if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) { respond(req, res, file, hasV, hit); return; }
      fs.readFile(file, (err2, data) => {
        if (err2) { send(req, res, 404, "Not found"); return; }
        const ext = path.extname(file);
        const c: Cached = {
          mtimeMs: st.mtimeMs, size: st.size, raw: data,
          gzip: COMPRESSIBLE.has(ext) && data.length >= MIN_GZIP_BYTES ? zlib.gzipSync(data, { level: 9 }) : null,
          type: MIME[ext] ?? "application/octet-stream",
        };
        cache.set(file, c);
        respond(req, res, file, hasV, c);
      });
    });
  };

  // Будь-яка несподівана помилка в обробнику — відповідь 500, а не падіння процесу з усіма гравцями.
  return (req, res) => {
    try { handle(req, res); } catch (e) {
      console.error("[static]", e);
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  };
}
