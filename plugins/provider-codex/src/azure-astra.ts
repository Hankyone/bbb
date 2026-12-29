import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { experimental_execHostFile as execFileAsync } from "@get-bb/plugin-sdk/process";

export const AZURE_ASTRA_MODEL_ID = "azure/gpt-6-astra";

export function hasAzureCodexProvider(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  try {
    return /^\s*\[\s*model_providers\s*\.\s*["']?azure["']?\s*\]/mu.test(
      readFileSync(
        join(env.CODEX_HOME || join(homedir(), ".codex"), "config.toml"),
        "utf8",
      ),
    );
  } catch {
    return false;
  }
}

export function resolveCodexModel(
  model: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): {
  model: string | undefined;
  modelProvider: string;
} {
  return model === AZURE_ASTRA_MODEL_ID
    ? { model: "gpt-6-astra", modelProvider: "azure" }
    : {
        model,
        modelProvider:
          env.CODEX_OPENAI_BASE_URL && env.CODEX_POOL_AUTH_TOKEN
            ? "bb-account-pool"
            : "openai",
      };
}

export async function withAzureCredential(
  model: string | undefined,
  env: NodeJS.ProcessEnv,
): Promise<NodeJS.ProcessEnv> {
  if (model !== AZURE_ASTRA_MODEL_ID) {
    if (env.AZURE_OPENAI_API_KEY) {
      const { AZURE_OPENAI_API_KEY: _removed, ...rest } = env;
      return rest;
    }
    return env;
  }
  const {
    CODEX_OPENAI_BASE_URL: _poolBaseUrl,
    CODEX_POOL_AUTH_TOKEN: _poolAuthToken,
    ...azureEnv
  } = env;
  if (azureEnv.AZURE_OPENAI_API_KEY?.trim()) {
    return azureEnv;
  }
  try {
    const { stdout } = await execFileAsync(
      "/usr/bin/security",
      ["find-generic-password", "-s", "Azure OpenAI API Key", "-w"],
      { timeout: 10_000 },
    );
    const key = stdout.trim();
    if (key) {
      return { ...azureEnv, AZURE_OPENAI_API_KEY: key };
    }
  } catch {
    throw new Error(
      "Astra · Azure needs AZURE_OPENAI_API_KEY or the Azure OpenAI API Key credential in macOS Keychain.",
    );
  }
  throw new Error("The Azure OpenAI API Key credential is empty.");
}
