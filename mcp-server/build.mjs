import { build } from "esbuild";

await build({
  entryPoints: ["mcp-server/src/server.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  minify: true,
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
  outfile: "mcp-server/dist/server.mjs",
});
