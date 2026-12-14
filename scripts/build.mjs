// ============================================================================
// scripts/build.mjs — збирає сервер (dist/server.js) і клієнт (public/game.js)
// ============================================================================
import { build } from "esbuild";
import fs from "node:fs";
import { execFileSync } from "node:child_process";

// Карта: якщо є map-src/map.json (експорт TileWeaver) — перезбираємо з нього карту гри автоматично.
// Тож для нової карти достатньо замінити ОДИН файл map-src/map.json.
if (fs.existsSync("map-src/map.json")) {
  execFileSync("node", ["scripts/build-map.mjs", "map-src/map.json"], { stdio: "inherit" });
}

await build({
  entryPoints: ["server/index.ts"], outfile: "dist/server.js",
  bundle: true, platform: "node", format: "esm", target: "node22",
  logOverride: { "commonjs-variable-in-esm": "silent" }, // shared/*.js — дослівні копії з редактора (UMD)
  packages: "external", // ws лишається в node_modules
});
await build({
  entryPoints: ["client/main.ts"], outfile: "public/game.js",
  bundle: true, platform: "browser", format: "iife", target: "es2020", minify: true, // менший game.js (швидший вхід); тести йдуть із вихідних файлів
  logOverride: { "commonjs-variable-in-esm": "silent" },
  define: { __BUILD_ID__: JSON.stringify("render-v11 " + new Date().toISOString().slice(0, 16).replace("T", " ")) },
});
console.log("Збірка готова.");
