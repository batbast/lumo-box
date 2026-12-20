/**
 * Regression tests for lazy auth/mock config resolution.
 *
 * Bug: authConfig/mockConfig were eagerly evaluated at module load, before
 * box.ts applied --home (setDataDir) and initConfig. The user yaml was then
 * cached against the wrong data dir and usingConfigDefaults latched to true,
 * so `--home <dir> server` ignored <dir>/config.yaml.
 *
 * Fix: getAuthConfig()/getMockConfig() resolve on first access, after
 * setDataDir + initConfig.
 */

import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";

import {
  setDataDir,
} from "../../src/app/paths.js";
import {
  initConfig,
  reloadConfig,
  isUsingConfigDefaults,
  getAuthConfig,
  getMockConfig,
} from "../../src/app/config.js";

let testHome: string | undefined;

afterEach(() => {
  if (testHome) {
    rmSync(testHome, { recursive: true, force: true });
    testHome = undefined;
  }
  // Restore the hermetic setup state for other tests.
  setDataDir(undefined);
  delete process.env.BOX_HOME;
  initConfig("server");
  reloadConfig();
});

function makeHome(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "lumo-box-lazy-cfg-"));
  writeFileSync(join(dir, "config.yaml"), yaml, "utf8");
  testHome = dir;
  return dir;
}

describe("lazy config resolution (test_static_ source inspection)", () => {
  it("config.ts exposes no eagerly evaluated authConfig/mockConfig", () => {
    const src = readFileSync(
      new URL("../../src/app/config.ts", import.meta.url),
      "utf8",
    );
    expect(src).not.toMatch(/export const authConfig\s*=/);
    expect(src).not.toMatch(/export const mockConfig\s*=/);
    expect(src).toMatch(/export function getAuthConfig\(/);
    expect(src).toMatch(/export function getMockConfig\(/);
  });
});

describe("lazy config resolution (test_mock_ behavior)", () => {
  it("getAuthConfig reads the yaml under the active --home, not defaults", () => {
    const home = makeHome(
      [
        "auth:",
        "  method: login",
        "  vault:",
        "    path: sessions/vault.enc",
        "    keychain:",
        '      service: "lazy-test-service"',
        '      account: "lazy-test-account"',
        '    keyFilePath: "/nonexistent/lazy-test-key"',
        "  autoRefresh:",
        "    enabled: true",
        "    intervalHours: 20",
        "    onError: true",
        "",
      ].join("\n"),
    );

    setDataDir(home);
    initConfig("server");
    reloadConfig();

    expect(isUsingConfigDefaults()).toBe(false);
    expect(getAuthConfig().vault.keychain.service).toBe("lazy-test-service");
  });

  it("getMockConfig reads test.mock from the active --home", () => {
    const home = makeHome(
      ["test:", "  mock:", "    enabled: true", '    scenario: "success"', ""].join(
        "\n",
      ),
    );

    setDataDir(home);
    initConfig("server");
    reloadConfig();

    expect(getMockConfig().enabled).toBe(true);
  });

  it("reloadConfig clears the mock cache so a saved config applies", () => {
    const home = makeHome(
      ["test:", "  mock:", "    enabled: false", '    scenario: "success"', ""].join(
        "\n",
      ),
    );

    setDataDir(home);
    initConfig("server");
    reloadConfig();
    expect(getMockConfig().enabled).toBe(false);

    writeFileSync(
      join(home, "config.yaml"),
      ["test:", "  mock:", "    enabled: true", '    scenario: "success"', ""].join("\n"),
      "utf8",
    );
    reloadConfig();
    expect(getMockConfig().enabled).toBe(true);
  });
});