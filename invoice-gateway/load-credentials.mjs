import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));

export const DEFAULT_TEST_CREDENTIAL_FILE =
  "C:/Users/r0462/.openclaw/workspace/claw-lucky/不要上傳/giveme_API測試.txt";

export const DEFAULT_PRODUCTION_CREDENTIAL_FILE =
  "C:/Users/r0462/.openclaw/workspace/claw-lucky/invoice-gateway/.env";

function pickLabeled(text, label) {
  const matched = String(text || "").match(new RegExp(`${label}\\s*[:：]?\\s*(\\S+)`));
  return matched ? matched[1] : "";
}

function parseEnvFile(text) {
  const out = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const matched = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/);
    if (!matched) continue;
    out[matched[1]] = matched[2].trim().replace(/^['"]|['"]$/g, "");
  }
  return out;
}

function fromProcessEnv(env) {
  return {
    uncode: String(env.GIVEME_UNCODE || "").trim(),
    idno: String(env.GIVEME_IDNO || "").trim(),
    password: String(env.GIVEME_PASSWORD || "").trim(),
  };
}

function complete(credentials) {
  return Boolean(credentials.uncode && credentials.idno && credentials.password);
}

export function credentialPresence(credentials) {
  return {
    uncode: credentials.uncode ? "set" : "missing",
    idno: credentials.idno ? "set" : "missing",
    password: credentials.password ? "set" : "missing",
  };
}

export function resolveGivemeMode(env = process.env) {
  const mode = String(env.GIVEME_API_MODE || "test").trim().toLowerCase();
  return mode === "production" ? "production" : "test";
}

export function productionCredentialFile(env = process.env) {
  const explicit = String(env.GIVEME_CREDENTIAL_FILE || "").trim();
  if (explicit) return explicit;
  const localEnv = join(DIR, ".env");
  if (existsSync(localEnv)) return localEnv;
  return DEFAULT_PRODUCTION_CREDENTIAL_FILE;
}

export function loadGivemeTestCredentials(env = process.env) {
  const fromEnv = fromProcessEnv(env);
  if (complete(fromEnv)) return fromEnv;
  const file = String(env.GIVEME_TEST_CREDENTIAL_FILE || DEFAULT_TEST_CREDENTIAL_FILE);
  const text = readFileSync(file, "utf8");
  return {
    uncode: pickLabeled(text, "統編"),
    idno: pickLabeled(text, "證號"),
    password: pickLabeled(text, "密碼"),
  };
}

export function loadGivemeProductionCredentials(env = process.env) {
  const file = productionCredentialFile(env);
  const parsed = parseEnvFile(readFileSync(file, "utf8"));
  return {
    uncode: String(parsed.GIVEME_UNCODE || "").trim(),
    idno: String(parsed.GIVEME_IDNO || "").trim(),
    password: String(parsed.GIVEME_PASSWORD || "").trim(),
  };
}

export function loadGivemeCredentials(env = process.env) {
  return resolveGivemeMode(env) === "production"
    ? loadGivemeProductionCredentials(env)
    : loadGivemeTestCredentials(env);
}
