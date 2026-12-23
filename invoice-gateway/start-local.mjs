import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const dir = dirname(fileURLToPath(import.meta.url));
const text = readFileSync(join(dir, ".env.gateway.local"), "utf8");
const env = { ...process.env };
for (const line of text.split(/\r?\n/)) {
  const matched = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
  if (matched) env[matched[1]] = matched[2].trim();
}
env.GIVEME_API_MODE = "test";

const child = spawn(process.execPath, [join(dir, "server.mjs")], {
  cwd: dir,
  env,
  stdio: "inherit",
});
child.on("exit", (code) => process.exit(code ?? 1));
