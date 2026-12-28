// Shared stdio JSON-RPC client harness for MCP server tests.
import { spawn } from "node:child_process";

/**
 * Starts the Fit&Meal MCP server over stdio, performs the MCP `initialize` handshake,
 * and returns helpers for invoking tools, listing tools, reading resources, and stopping.
 */
export async function startMcpServer({
  dataDir,
  profilePath,
  serverEntry = "mcp-server/dist/server.mjs",
  pluginRoot = process.cwd(),
  clientName = "mcp-test",
  clientVersion = "1.0.0",
  locale = "ko_KR.UTF-8",
  env = {},
  timeoutMs = 10_000,
}) {
  const proc = spawn(
    "node",
    [serverEntry, "--plugin-root", pluginRoot, "--data-dir", dataDir, "--profile-path", profilePath],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, LC_ALL: locale, ...env },
    },
  );

  let buffer = "";
  let stderr = "";
  let nextId = 1;
  let closed = false;
  const pending = new Map();

  function rejectAllPending(reason) {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`${reason} (id=${id}, stderr: ${stderr})`));
    }
    pending.clear();
  }

  proc.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf-8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let msg;
      try {
        msg = JSON.parse(trimmed);
      } catch (err) {
        rejectAllPending(`Invalid JSON-RPC line from server: ${err.message}`);
        return;
      }
      if (msg.id != null && pending.has(msg.id)) {
        const entry = pending.get(msg.id);
        clearTimeout(entry.timer);
        pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(JSON.stringify(msg.error)));
        else entry.resolve(msg.result);
      }
    }
  });

  proc.stderr.on("data", (chunk) => {
    stderr += chunk.toString("utf-8");
  });

  proc.on("error", (err) => {
    closed = true;
    rejectAllPending(`Server process error: ${err.message}`);
  });

  proc.on("exit", (code, signal) => {
    closed = true;
    if (pending.size > 0) {
      rejectAllPending(`Server exited unexpectedly (code=${code}, signal=${signal})`);
    }
  });

  function rpc(method, params = {}) {
    if (closed) {
      return Promise.reject(new Error(`Cannot send ${method}: server already closed (stderr: ${stderr})`));
    }
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timeout waiting for ${method} (stderr: ${stderr})`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  function notify(method, params = {}) {
    if (!closed) {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    }
  }

  const initRes = await rpc("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: clientName, version: clientVersion },
  });
  notify("notifications/initialized");

  return {
    proc,
    initRes,
    rpc,
    notify,
    call: (name, args = {}) => rpc("tools/call", { name, arguments: args }),
    tools: () => rpc("tools/list"),
    readResource: (uri) => rpc("resources/read", { uri }),
    getStderr: () => stderr,
    stop: () => {
      if (!closed) {
        closed = true;
        rejectAllPending("Server stopped");
        proc.kill();
      }
    },
  };
}
