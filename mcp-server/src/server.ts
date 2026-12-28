import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { WorkbenchStore } from "./store.js";
import { registerWorkbenchResourcesAndTools } from "./tools.js";

function parseCliArgs(argv: string[]): { pluginRoot: string; dataDir: string; profilePath: string | null } {
  const selfDir = path.dirname(fileURLToPath(import.meta.url));
  const inferredRoot = path.resolve(selfDir, "../..");
  let pluginRoot = process.env.PLUGIN_ROOT || inferredRoot;
  let dataDir = process.env.PLUGIN_DATA || path.join(pluginRoot, ".fitnmeal-data");
  // Tests and harnesses point this at a temp file so they never touch the user's real profile.
  let profilePath: string | null = process.env.FITNMEAL_PROFILE_PATH || null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--plugin-root" && argv[i + 1]) {
      pluginRoot = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--plugin-root=")) {
      pluginRoot = arg.slice("--plugin-root=".length);
    } else if (arg === "--data-dir" && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg === "--profile-path" && argv[i + 1]) {
      profilePath = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--profile-path=")) {
      profilePath = arg.slice("--profile-path=".length);
    }
  }

  const resolvedRoot = existsSync(pluginRoot) ? realpathSync(pluginRoot) : path.resolve(pluginRoot);
  return {
    pluginRoot: resolvedRoot,
    dataDir: path.resolve(dataDir),
    profilePath: profilePath ? path.resolve(profilePath) : null,
  };
}

async function main(): Promise<void> {
  const { pluginRoot, dataDir, profilePath } = parseCliArgs(process.argv.slice(2));
  const store = new WorkbenchStore(pluginRoot, dataDir, profilePath);
  await store.ensureInitialized();
  try {
    const pruned = await store.pruneOrphanDatasetFiles();
    if (pruned > 0) console.error(`[fitnmeal] removed ${pruned} dataset file(s) no longer listed.`);
  } catch (err) {
    console.error("[fitnmeal] dataset file cleanup failed:", err);
  }

  const server = new McpServer({
    name: "fit-n-meal-coach",
    version: "0.2.0",
  });

  registerWorkbenchResourcesAndTools(server, store);

  const transport = new StdioServerTransport();
  await server.connect(transport);

  // After connecting, so a slow backfill never delays the first tool call.
  store
    .backfillHistory()
    .then((n) => {
      if (n > 0) console.error(`[fitnmeal] saved monthly records for ${n} existing dataset(s).`);
    })
    .catch((err) => console.error("[fitnmeal] monthly record backfill failed:", err));
}

main().catch((err) => {
  console.error("[fitnmeal-mcp] fatal:", err);
  process.exit(1);
});
