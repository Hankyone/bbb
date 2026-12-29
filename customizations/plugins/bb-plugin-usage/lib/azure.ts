import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { UsageRow } from "./contract";

const ARM = "https://management.azure.com";
const SOURCE = "Azure Consumption API · az CLI login";

type Fetch = typeof fetch;
type Token = { accessToken: string; subscription: string };

const execFileAsync = promisify(execFile);

function row(partial: Partial<UsageRow>): UsageRow {
  return {
    providerId: "azure",
    label: "Azure",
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
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function amount(value: unknown): number | null {
  const raw = (value as { value?: unknown } | null | undefined)?.value;
  return typeof raw === "number" && Number.isFinite(raw) ? raw : null;
}

export function azureCreditsRow(
  balance: { estimatedBalance?: unknown; currentBalance?: unknown },
  lots: { originalAmount?: unknown; expirationDate?: unknown }[],
  now = Date.now(),
): UsageRow {
  const live = lots.filter((lot) => {
    const expires = typeof lot.expirationDate === "string" ? Date.parse(lot.expirationDate) : NaN;
    return Number.isFinite(expires) && expires > now;
  });
  const total = live.reduce((sum, lot) => sum + (amount(lot.originalAmount) ?? 0), 0);
  const left = amount(balance.estimatedBalance) ?? amount(balance.currentBalance);
  if (left === null || total <= 0) {
    return row({ message: "Azure did not report an active credit balance." });
  }
  const spent = Math.max(0, total - left);
  const expiries = live
    .map((lot) => Date.parse(String(lot.expirationDate)))
    .sort((a, b) => a - b);
  const expires = new Date(expiries[0]!).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
  return row({
    status: "ok",
    planLabel: "Credits",
    windows: [
      {
        label: dollars(Math.max(0, left)),
        usedPercent: Math.min(100, (spent / total) * 100),
        resetsAt: null,
        cost: {
          usedUsdCents: Math.round(spent * 100),
          limitUsdCents: Math.round(total * 100),
        },
        detail: `${dollars(Math.max(0, left))} of ${dollars(total)} credits left · expires ${expires}`,
      },
    ],
  });
}

export async function readAzureToken(): Promise<Token | null> {
  try {
    const { stdout } = await execFileAsync(
      "az",
      ["account", "get-access-token", "--resource", `${ARM}/`, "-o", "json"],
      { timeout: 30_000, maxBuffer: 64 * 1024, shell: process.platform === "win32" },
    );
    const parsed = JSON.parse(stdout) as { accessToken?: unknown; subscription?: unknown };
    return typeof parsed.accessToken === "string" && typeof parsed.subscription === "string"
      ? { accessToken: parsed.accessToken, subscription: parsed.subscription }
      : null;
  } catch {
    return null;
  }
}

export async function loadAzureRow(
  fetchImpl: Fetch = fetch,
  token?: Token | null,
): Promise<UsageRow> {
  const auth = token === undefined ? await readAzureToken() : token;
  if (!auth) {
    return row({
      status: "unauthenticated",
      message: "Sign in to Azure on the bb server machine with az login.",
    });
  }
  const get = async (path: string) => {
    const response = await fetchImpl(`${ARM}${path}`, {
      headers: { authorization: `Bearer ${auth.accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 401 || response.status === 403)
      throw Object.assign(new Error("auth"), { auth: true });
    if (!response.ok) throw new Error(`Azure returned HTTP ${response.status}.`);
    return response.json() as Promise<Record<string, unknown>>;
  };
  try {
    const property = await get(
      `/subscriptions/${encodeURIComponent(auth.subscription)}/providers/Microsoft.Billing/billingProperty/default?api-version=2020-05-01`,
    );
    const profile = (property.properties as { billingProfileId?: unknown } | undefined)?.billingProfileId;
    if (typeof profile !== "string" || !profile.startsWith("/providers/")) {
      return row({ message: "This Azure subscription has no billing profile with credits." });
    }
    const [summary, lots] = await Promise.all([
      get(`${profile}/providers/Microsoft.Consumption/credits/balanceSummary?api-version=2023-05-01`),
      get(`${profile}/providers/Microsoft.Consumption/lots?api-version=2023-05-01`),
    ]);
    const balance = ((summary.properties as { balanceSummary?: unknown } | undefined)?.balanceSummary ?? {}) as {
      estimatedBalance?: unknown;
      currentBalance?: unknown;
    };
    const lotRows = Array.isArray(lots.value)
      ? lots.value.map((lot) => ((lot as { properties?: unknown }).properties ?? {}) as {
          originalAmount?: unknown;
          expirationDate?: unknown;
        })
      : [];
    return azureCreditsRow(balance, lotRows);
  } catch (error) {
    if ((error as { auth?: boolean }).auth) {
      return row({
        status: "unauthenticated",
        message: "Azure rejected the az CLI login. Run az login on the bb server machine.",
      });
    }
    return row({
      message: error instanceof Error ? error.message : "Could not reach Azure.",
    });
  }
}
