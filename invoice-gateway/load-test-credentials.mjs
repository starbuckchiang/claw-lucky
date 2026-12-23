import { readFileSync } from "node:fs";

const DEFAULT_TEST_CREDENTIAL_FILE =
  "C:/Users/r0462/.openclaw/workspace/claw-lucky/不要上傳/giveme_API測試.txt";

function pick(text, label) {
  const matched = String(text || "").match(new RegExp(`${label}\\s*[:：]?\\s*(\\S+)`));
  return matched ? matched[1] : "";
}

export function credentialPresence(credentials) {
  return {
    uncode: credentials.uncode ? "set" : "missing",
    idno: credentials.idno ? "set" : "missing",
    password: credentials.password ? "set" : "missing",
  };
}

export function loadGivemeTestCredentials(env = process.env) {
  const fromEnv = {
    uncode: String(env.GIVEME_UNCODE || "").trim(),
    idno: String(env.GIVEME_IDNO || "").trim(),
    password: String(env.GIVEME_PASSWORD || "").trim(),
  };
  if (fromEnv.uncode && fromEnv.idno && fromEnv.password) return fromEnv;

  const file = String(env.GIVEME_TEST_CREDENTIAL_FILE || DEFAULT_TEST_CREDENTIAL_FILE);
  const text = readFileSync(file, "utf8");
  return {
    uncode: pick(text, "統編"),
    idno: pick(text, "證號"),
    password: pick(text, "密碼"),
  };
}
