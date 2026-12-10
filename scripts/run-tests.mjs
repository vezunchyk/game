// Збирає і запускає тести: npm test (спочатку npm run build)
import { build } from "esbuild";
await build({
  entryPoints: ["tests/all.ts"], outfile: "dist/tests.mjs", bundle: true, platform: "node",
  format: "esm", target: "node22", packages: "external",
  logOverride: { "commonjs-variable-in-esm": "silent" }, // shared/sort.js і game-core.js — дослівні копії з редактора (UMD)
});
await import("../dist/tests.mjs");
