import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const env = { ...process.env };
try {
  const text = readFileSync(join(dir, ".env.gateway.local"), "utf8");
  for (const line of text.split(/\r?\n/)) {
    const matched = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (matched) env[matched[1]] = matched[2].trim();
  }
} catch (_error) {
  // Token may already be present in the process environment.
}

env.GIVEME_API_MODE = "production";
env.GIVEME_API_URL = env.GIVEME_API_URL || "https://www.giveme.com.tw/invoice.do?action=addB2C";
env.INVOICE_GATEWAY_PORT = env.INVOICE_GATEWAY_PRODUCTION_PORT || "8788";
delete env.GIVEME_UNCODE;
delete env.GIVEME_IDNO;
delete env.GIVEME_PASSWORD;

const child = spawn(process.execPath, [join(dir, "server.mjs")], {
  cwd: dir,
  env,
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 1));
