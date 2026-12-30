import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadGivemeCredentials,
  loadGivemeProductionCredentials,
  resolveGivemeMode,
} from "./load-credentials.mjs";

test("production mode reads invoice-gateway .env and ignores process Giveme secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "giveme-env-"));
  const file = join(dir, ".env");
  writeFileSync(file, "GIVEME_UNCODE=11111111\nGIVEME_IDNO=prod-user\nGIVEME_PASSWORD=prod-pass\n");
  const credentials = loadGivemeProductionCredentials({
    GIVEME_CREDENTIAL_FILE: file,
    GIVEME_UNCODE: "should-not-use",
    GIVEME_IDNO: "should-not-use",
    GIVEME_PASSWORD: "should-not-use",
  });
  assert.deepEqual(credentials, {
    uncode: "11111111",
    idno: "prod-user",
    password: "prod-pass",
  });
});

test("test mode keeps the existing test credential path", () => {
  const dir = mkdtempSync(join(tmpdir(), "giveme-test-"));
  const file = join(dir, "test.txt");
  writeFileSync(file, "統編 00000000\n證號 api-user\n密碼 fake-password\n");
  const credentials = loadGivemeCredentials({
    GIVEME_API_MODE: "test",
    GIVEME_TEST_CREDENTIAL_FILE: file,
  });
  assert.equal(resolveGivemeMode({ GIVEME_API_MODE: "production" }), "production");
  assert.deepEqual(credentials, {
    uncode: "00000000",
    idno: "api-user",
    password: "fake-password",
  });
});
