import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { UsageRow } from "./contract";

const PROXY = "https://llm-proxy.app.all-hands.dev";
const SOURCE = "OpenHands LLM proxy · Pi openhands key";
const PI_MODELS = join(homedir(), ".pi", "agent", "models.json");

type Fetch = typeof fetch;

function row(partial: Partial<UsageRow>): UsageRow {
  return {
    providerId: "openhands",
    label: "OpenHands",
    account: null,
    source: SOURCE,
    status: "error",
    planLabel: null,
    windows: [],
    message: null,
    stale: false,
    refreshing: false,
    fetchedAt: Date.now(),
    promoModels: [],
    ...partial,
  };
}

function dollars(value: number): string {
  return `$${value.toFixed(2)}`;
}

export function openHandsCreditsRow(team: {
  max_budget?: unknown;
  spend?: unknown;
}): UsageRow {
  const budget =
    typeof team.max_budget === "number" && Number.isFinite(team.max_budget)
      ? team.max_budget
      : null;
  const spend =
    typeof team.spend === "number" && Number.isFinite(team.spend)
      ? team.spend
      : null;
  if (budget === null || spend === null) {
    return row({ message: "OpenHands did not report a credit balance." });
  }
  const left = Math.max(0, budget - spend);
  return row({
    status: "ok",
    planLabel: "Credits",
    windows: [
      {
        label: dollars(left),
        usedPercent: budget > 0 ? Math.min(100, (spend / budget) * 100) : 100,
        resetsAt: null,
        cost: {
          usedUsdCents: Math.round(spend * 100),
          limitUsdCents: Math.round(budget * 100),
        },
        detail: `${dollars(left)} of ${dollars(budget)} credits left`,
      },
    ],
  });
}

export async function readOpenHandsKey(
  path = PI_MODELS,
): Promise<string | null> {
  try {
    const config = JSON.parse(await readFile(path, "utf8")) as {
      providers?: Record<string, { apiKey?: unknown }>;
    };
    const key = config.providers?.openhands?.apiKey;
    return typeof key === "string" && key.startsWith("sk-") ? key : null;
  } catch {
    return null;
  }
}

export async function loadOpenHandsRow(
  fetchImpl: Fetch = fetch,
  key?: string | null,
): Promise<UsageRow> {
  const apiKey = key === undefined ? await readOpenHandsKey() : key;
  if (!apiKey) {
    return row({
      status: "unauthenticated",
      message: "Add the OpenHands LLM key to Pi's openhands provider.",
    });
  }
  const get = async (path: string) => {
    const response = await fetchImpl(`${PROXY}${path}`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 401 || response.status === 403)
      throw Object.assign(new Error("auth"), { auth: true });
    if (!response.ok)
      throw new Error(`OpenHands returned HTTP ${response.status}.`);
    return response.json() as Promise<Record<string, unknown>>;
  };
  try {
    const keyInfo = await get("/key/info");
    const info = keyInfo.info as { team_id?: unknown } | undefined;
    const teamId = typeof info?.team_id === "string" ? info.team_id : null;
    if (!teamId) return row({ message: "OpenHands key has no workspace." });
    const team = await get(`/team/info?team_id=${encodeURIComponent(teamId)}`);
    return openHandsCreditsRow(
      (team.team_info ?? {}) as { max_budget?: unknown; spend?: unknown },
    );
  } catch (error) {
    if ((error as { auth?: boolean }).auth) {
      return row({
        status: "unauthenticated",
        message:
          "OpenHands rejected the LLM key. Copy a fresh one from Settings, API Keys.",
      });
    }
    return row({
      message:
        error instanceof Error ? error.message : "Could not reach OpenHands.",
    });
  }
}
