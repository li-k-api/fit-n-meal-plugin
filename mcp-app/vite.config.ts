import { defineConfig, type Plugin } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";
import path from "node:path";

/**
 * Tree-shakes unused server/OAuth/SSE transports and unused MCP protocol schemas pulled in
 * transitively by `@modelcontextprotocol/ext-apps` via `@modelcontextprotocol/client` and
 * `@modelcontextprotocol/core`.
 */
function mcpSdkTreeshake(): Plugin {
  return {
    name: "mcp-sdk-treeshake",
    enforce: "pre",
    transform(code, id) {
      // @modelcontextprotocol/ext-apps only imports `Protocol` from @modelcontextprotocol/client;
      // re-exporting it directly skips loading OAuth/SSE/jose/eventsource/cfWorkerProvider modules.
      if (/node_modules\/@modelcontextprotocol\/client\/dist\/index\.m?js$/.test(id)) {
        const match = code.match(/import\s*\{[^}]*\b(\w+)\s+as\s+Protocol\b[^}]*\}\s*from\s*("[^"]+")/);
        if (match) {
          return { code: `export { ${match[1]} as Protocol } from ${match[2]};`, map: null };
        }
        return null;
      }

      if (!id.includes("node_modules/@modelcontextprotocol/")) return null;

      let src = code;
      // Make the eager specTypeSchemas / isSpecType registration table pure so unused auth/spec
      // schemas tree-shake away when the app never calls them.
      if (src.includes("const _specTypeSchemas = {};") && src.includes("const isSpecType = Object.freeze(_isSpecType);")) {
        src = src.replace(
          /const _specTypeSchemas = \{\};[\s\S]*?const isSpecType = Object\.freeze\(_isSpecType\);/,
          "const specTypeSchemas = /* @__PURE__ */ (() => ({}))(); const isSpecType = /* @__PURE__ */ (() => ({}))();",
        );
      }

      // Wrap top-level schema CallExpression initializers in pure IIFEs so unused Zod schemas
      // in @modelcontextprotocol/core and @modelcontextprotocol/ext-apps are eliminated.
      if (
        id.includes("@modelcontextprotocol/core/dist/schemas-") ||
        id.includes("@modelcontextprotocol/ext-apps/dist/src/app.js")
      ) {
        const ast = this.parse(src);
        const edits: Array<[number, number]> = [];
        for (const node of ast.body) {
          if (node.type !== "VariableDeclaration") continue;
          for (const decl of node.declarations) {
            if (
              decl.id.type === "Identifier" &&
              decl.init &&
              decl.init.type === "CallExpression" &&
              typeof decl.init.start === "number" &&
              typeof decl.init.end === "number"
            ) {
              edits.push([decl.init.start, decl.init.end]);
            }
          }
        }
        if (edits.length > 0) {
          edits.sort((a, b) => b[0] - a[0]);
          for (const [start, end] of edits) {
            src = `${src.slice(0, start)}/* @__PURE__ */ (() => (${src.slice(start, end)}))()${src.slice(end)}`;
          }
        }
      }

      return src === code ? null : { code: src, map: null };
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  plugins: [mcpSdkTreeshake(), viteSingleFile()],
  build: {
    target: "esnext",
    outDir: path.resolve(import.meta.dirname, "dist"),
    emptyOutDir: true,
    cssCodeSplit: false,
    modulePreload: { polyfill: false },
    assetsInlineLimit: 100_000_000,
    rollupOptions: {
      input: path.resolve(import.meta.dirname, "index.html"),
      treeshake: {
        moduleSideEffects: (id) => !id.includes("node_modules"),
      },
    },
  },
});
