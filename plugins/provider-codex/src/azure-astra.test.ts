import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasAzureCodexProvider } from "./azure-astra.js";

describe("hasAzureCodexProvider", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "bb-azure-codex-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("needs an azure provider in the Codex config", () => {
    const env = { CODEX_HOME: home };
    expect(hasAzureCodexProvider(env)).toBe(false);
    writeFileSync(
      join(home, "config.toml"),
      '# [model_providers.azure]\n[model_providers.azure-eu]\nname = "x"\n',
    );
    expect(hasAzureCodexProvider(env)).toBe(false);
    writeFileSync(
      join(home, "config.toml"),
      'model = "gpt-6-sol"\n\n[model_providers.azure]\nname = "Azure"\n',
    );
    expect(hasAzureCodexProvider(env)).toBe(true);
  });
});
