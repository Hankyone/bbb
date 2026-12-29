import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const piNpmModule = (...parts: string[]) =>
  join(homedir(), ".pi", "agent", "npm", "node_modules", ...parts);

const SNAPSHOT_DIR = join(
  process.env.BB_DATA_DIR || join(homedir(), ".bb"),
  "plugins",
  "usage",
);
const SNAPSHOT_PATH = `${SNAPSHOT_DIR}/pi-snapshot.json`;

type Window = {
  label: string;
  usedPercent: number | null;
  resetsAt: string | null;
  cost: { usedUsdCents: number; limitUsdCents: number | null } | null;
  detail: string | null;
};

type Row = {
  providerId: string;
  label: string;
  source: string;
  status: "ok" | "unauthenticated" | "error";
  planLabel: string | null;
  windows: Window[];
  message: string | null;
  stale: false;
  fetchedAt: number;
  promoModels: [];
};

function safeMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  return text.replace(/[A-Za-z0-9_-]{40,}/g, "[redacted]").slice(0, 300);
}

async function xaiRow(ctx: ExtensionContext): Promise<Row> {
  const fetchedAt = Date.now();
  try {
    const credential = await (
      await import(piNpmModule("pi-xai-oauth", "extensions", "xai", "auth.ts"))
    ).resolvePiManagedXaiOAuthCredential(ctx);
    if (!credential) {
      return { providerId: "xai", label: "xAI", source: "Pi xAI OAuth", status: "unauthenticated", planLabel: null, windows: [], message: "OAuth login required in Pi (/login xai-auth).", stale: false, fetchedAt, promoModels: [] };
    }
    const usage = await (
      await import(piNpmModule("pi-xai-oauth", "extensions", "xai", "usage.ts"))
    ).fetchXaiUsage(credential);
    const percent = usage.creditUsagePercent ?? (
      usage.usedCents !== undefined && usage.monthlyLimitCents
        ? Math.min(100, usage.usedCents / usage.monthlyLimitCents * 100)
        : null
    );
    const windows: Window[] = [{
      label: usage.currentPeriod?.type?.includes("WEEKLY") ? "Weekly included usage" : "Included usage",
      usedPercent: percent,
      resetsAt: usage.currentPeriod?.end ?? null,
      cost: usage.usedCents !== undefined
        ? { usedUsdCents: usage.usedCents, limitUsdCents: usage.monthlyLimitCents ?? null }
        : null,
      detail: usage.prepaidBalanceCents !== undefined
        ? `$${(usage.prepaidBalanceCents / 100).toFixed(2)} prepaid balance`
        : null,
    }];
    return { providerId: "xai", label: "xAI", source: "Pi xAI OAuth (/user + /billing credits)", status: "ok", planLabel: usage.subscriptionTier ?? null, windows, message: "Included-credit percentage; not invoice spend.", stale: false, fetchedAt, promoModels: [] };
  } catch (error) {
    return { providerId: "xai", label: "xAI", source: "Pi xAI OAuth (/user + /billing credits)", status: "error", planLabel: null, windows: [], message: safeMessage(error), stale: false, fetchedAt, promoModels: [] };
  }
}

async function antigravityRow(ctx: ExtensionContext): Promise<Row> {
  const fetchedAt = Date.now();
  try {
    const apiKey = await ctx.modelRegistry.getApiKeyForProvider("antigravity");
    if (!apiKey) {
      return { providerId: "antigravity", label: "Antigravity", source: "Pi Antigravity quota summary", status: "unauthenticated", planLabel: null, windows: [], message: "OAuth login required in Pi (/login antigravity).", stale: false, fetchedAt, promoModels: [] };
    }
    const usage = await (
      await import(piNpmModule("pi-antigravity", "src", "usage", "usage.ts"))
    ).fetchAccountUsage(apiKey);
    const windows: Window[] = usage.groups.flatMap((group) => group.buckets.map((bucket) => ({
      label: `${group.displayName} · ${bucket.displayName}`,
      usedPercent: Math.round((1 - bucket.remainingFraction) * 1000) / 10,
      resetsAt: bucket.resetTime ?? null,
      cost: null,
      detail: bucket.window ?? null,
    })));
    return { providerId: "antigravity", label: "Antigravity", source: "Pi Antigravity 5h/weekly quota groups", status: "ok", planLabel: usage.planLabel ?? null, windows, message: "Shared quota pools. Antigravity model cost is $0.", stale: false, fetchedAt, promoModels: [] };
  } catch (error) {
    return { providerId: "antigravity", label: "Antigravity", source: "Pi Antigravity quota summary", status: "error", planLabel: null, windows: [], message: safeMessage(error), stale: false, fetchedAt, promoModels: [] };
  }
}

let inFlight: Promise<{ fetchedAt: number; rows: Row[] }> | null = null;

async function refresh(ctx: ExtensionContext) {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const rows = await Promise.all([xaiRow(ctx), antigravityRow(ctx)]);
    const snapshot = { fetchedAt: Date.now(), rows };
    await mkdir(SNAPSHOT_DIR, { recursive: true, mode: 0o700 });
    const temporary = `${SNAPSHOT_PATH}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(snapshot, null, 2) + "\n", { mode: 0o600 });
    await rename(temporary, SNAPSHOT_PATH);
    return snapshot;
  })();
  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

export default function usageCompanion(pi: ExtensionAPI) {
  pi.registerCommand("bb-usage-snapshot", {
    description: "Refresh the bb Usage plugin's Pi provider snapshot",
    handler: async (_args, ctx) => {
      const result = await refresh(ctx);
      console.log(JSON.stringify({ ok: true, fetchedAt: result.fetchedAt, providers: result.rows.map((row) => ({ id: row.providerId, status: row.status })) }));
    },
  });

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "print") void refresh(ctx).catch(() => undefined);
  });
  pi.on("agent_settled", (_event, ctx) => {
    void refresh(ctx).catch(() => undefined);
  });
}
