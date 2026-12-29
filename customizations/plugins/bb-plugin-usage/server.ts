import { type BbPluginApi } from "@get-bb/plugin-sdk";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  ROUTING_CHANNEL,
  USAGE_CHANNEL,
  usageRpcContract,
  type UsageRow,
  type UsageSnapshot,
} from "./lib/contract";
import {
  ensureProviderRows,
  finishRefresh,
  hydrateSnapshot,
  markRowsRefreshing,
  replaceProviderRows,
  rowIsFresh,
  withCachedUsage,
  type ProviderSeed,
} from "./lib/refreshState";
import { coreRows } from "./lib/coreRows";
import { loadClaudePoolRows } from "./lib/claudePool";
import { loadClaudeRouting, routingDisplayKey } from "./lib/claudeRouting";
import { loadOpenHandsRow } from "./lib/openhands";
import { loadAzureRow } from "./lib/azure";
import { isUsageRowRelevant, reportedProviderIds } from "./lib/visibility";

const execFileAsync = promisify(execFile);
const SNAPSHOT_KEY = "snapshot";
const LAST_GOOD_PREFIX = "last-good:";
const REPORTED_KEY = "reported-providers";
const USAGE_STATE_DIR = join(
  process.env.BB_DATA_DIR || join(homedir(), ".bb"),
  "plugins",
  "usage",
);
const PI_SNAPSHOT = join(USAGE_STATE_DIR, "pi-snapshot.json");
const DEVIN_SNAPSHOT = join(USAGE_STATE_DIR, "devin-snapshot.json");

function pluginRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return existsSync(resolve(here, "pi-extension.ts")) ? here : resolve(here, "..");
}

function emptyRow(providerId: string, label: string, source: string, message: string): UsageRow {
  return { providerId, label, account: null, source, status: "error", planLabel: null, windows: [], message, stale: false, refreshing: false, fetchedAt: Date.now(), promoModels: [] };
}

function safeNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeExternalRow(value: unknown, fallback: UsageRow): UsageRow {
  if (!value || typeof value !== "object") return fallback;
  const row = value as Record<string, unknown>;
  const validStatus = ["ok", "no_subscription", "not_installed", "unauthenticated", "expired", "error"].includes(String(row.status));
  const windows = Array.isArray(row.windows) ? row.windows.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const item = candidate as Record<string, unknown>;
    const cost = item.cost && typeof item.cost === "object" ? item.cost as Record<string, unknown> : null;
    return [{
      label: typeof item.label === "string" ? item.label : "Usage",
      usedPercent: safeNumber(item.usedPercent),
      resetsAt: typeof item.resetsAt === "string" ? item.resetsAt : null,
      cost: cost && safeNumber(cost.usedUsdCents) !== null
        ? { usedUsdCents: safeNumber(cost.usedUsdCents)!, limitUsdCents: safeNumber(cost.limitUsdCents) }
        : null,
      detail: typeof item.detail === "string" ? item.detail : null,
    }];
  }) : [];
  const promoModels = Array.isArray(row.promoModels) ? row.promoModels.flatMap((candidate) => {
    if (!candidate || typeof candidate !== "object") return [];
    const item = candidate as Record<string, unknown>;
    return typeof item.id === "string" && typeof item.label === "string" && typeof item.note === "string"
      ? [{ id: item.id, label: item.label, note: item.note }]
      : [];
  }) : [];
  return {
    providerId: fallback.providerId,
    label: fallback.label,
    account: null,
    source: typeof row.source === "string" ? row.source : fallback.source,
    status: validStatus ? row.status as UsageRow["status"] : "error",
    planLabel: typeof row.planLabel === "string" ? row.planLabel : null,
    windows,
    message: typeof row.message === "string" ? row.message : null,
    stale: row.stale === true,
    refreshing: false,
    fetchedAt: safeNumber(row.fetchedAt),
    promoModels,
  };
}

async function readExternalRows(path: string): Promise<unknown[]> {
  const raw = JSON.parse(await readFile(path, "utf8")) as { rows?: unknown[] };
  return Array.isArray(raw.rows) ? raw.rows : [];
}

function formatReset(value: string | null): string {
  if (!value) return "reset unavailable";
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return `resets ${value}`;
  if (timestamp <= Date.now()) return "reset passed; awaiting fresh quota";
  const minutes = Math.max(0, Math.round((timestamp - Date.now()) / 60_000));
  if (minutes < 60) return `resets in ${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `resets in ${hours}h ${minutes % 60}m`;
  return `resets in ${Math.floor(hours / 24)}d ${hours % 24}h`;
}

function formatSnapshot(snapshot: UsageSnapshot): string {
  const lines = [`Provider usage snapshot · ${new Date(snapshot.fetchedAt).toLocaleString()}`];
  for (const row of snapshot.rows) {
    lines.push("", `${row.label}${row.account?.label ? ` · ${row.account.label}` : ""}${row.planLabel ? ` · ${row.planLabel}` : ""}${row.stale ? " · STALE" : ""}`);
    lines.push(`  Source: ${row.source}`);
    if (row.status !== "ok") lines.push(`  ${row.status}: ${row.message ?? "No usage available."}`);
    for (const window of row.windows) {
      const percent = window.usedPercent === null ? "usage unavailable" : `${Number((100 - window.usedPercent).toFixed(1))}% remaining (${Number(window.usedPercent.toFixed(1))}% used)`;
      lines.push(`  ${window.label}: ${percent} · ${formatReset(window.resetsAt)}`);
      if (window.cost) {
        lines.push(`    Account spend: $${(window.cost.usedUsdCents / 100).toFixed(2)}${window.cost.limitUsdCents === null ? "" : ` / $${(window.cost.limitUsdCents / 100).toFixed(2)}`}`);
      }
      if (window.detail) lines.push(`    ${window.detail}`);
    }
    if (row.promoModels.length) lines.push(`  Promo/free models: ${row.promoModels.map((model) => model.label).join(", ")}`);
    if (row.message && row.status === "ok") lines.push(`  Note: ${row.message}`);
  }
  return lines.join("\n") + "\n";
}

const ROUTING_CHECK_MS = 5_000;

export default async function plugin(bb: BbPluginApi) {
  const settings = bb.settings.define({
    refreshInterval: { type: "select", label: "Refresh interval", options: ["5 minutes", "10 minutes", "15 minutes"], default: "10 minutes" },
    showCodex: { type: "boolean", label: "Show Codex", default: true },
    showClaudeCode: { type: "boolean", label: "Show Claude Code", default: true },
    showCursorIde: { type: "boolean", label: "Show Cursor IDE CLI", default: true },
    showXai: { type: "boolean", label: "Show xAI (Pi / Grok OAuth)", default: true },
    showAntigravity: { type: "boolean", label: "Show Antigravity", default: true },
    showDevin: { type: "boolean", label: "Show Devin", default: true },
    showOpenHands: { type: "boolean", label: "Show OpenHands credits", default: true },
    showAzure: { type: "boolean", label: "Show Azure credits", default: true },
    showSignedOut: { type: "boolean", label: "Also show services you haven't signed in to", default: false },
    claudeSubscription: { type: "select", label: "Claude subscription", options: ["Auto-detect", "No subscription"], default: "Auto-detect" },
    claudePoolAccountId: { type: "string", label: "Main Claude account ID from Account Pooler; shows every enabled pooled Claude account (blank uses local login)", default: "" },
    cursorCopy: { type: "select", label: "Cursor label", options: ["Cursor IDE CLI (cursor-agent)", "Cursor IDE CLI — not Pi cursor"], default: "Cursor IDE CLI — not Pi cursor" },
    antigravityClientSecret: { type: "string", label: "Antigravity client secret", secret: true },
  });

  let snapshot: UsageSnapshot = hydrateSnapshot(await bb.storage.kv.get<UsageSnapshot>(SNAPSHOT_KEY));
  let refreshPromise: Promise<UsageSnapshot> | null = null;
  const reported = new Set([
    ...((await bb.storage.kv.get<string[]>(REPORTED_KEY)) ?? []),
    ...(await bb.storage.kv.list(LAST_GOOD_PREFIX)).map((key) => key.slice(LAST_GOOD_PREFIX.length).split(":")[0]!),
    ...reportedProviderIds(snapshot.rows),
  ]);
  const settingFor: Record<string, keyof typeof settingValues> = {
    codex: "showCodex",
    "claude-code": "showClaudeCode",
    "cursor-ide": "showCursorIde",
    xai: "showXai",
    antigravity: "showAntigravity",
    devin: "showDevin",
    openhands: "showOpenHands",
    azure: "showAzure",
  };
  let settingValues = await settings.get();
  const visibleSnapshot = (current: UsageSnapshot): UsageSnapshot => ({
    ...current,
    rows: current.rows.filter((row) => row.providerId in settingFor && settingValues[settingFor[row.providerId]] !== false && (settingValues.showSignedOut || isUsageRowRelevant(row, reported))).map((row) =>
      row.providerId === "claude-code" && settingValues.claudeSubscription === "No subscription"
        ? { ...row, status: "no_subscription", planLabel: null, windows: [], stale: false, refreshing: false, message: "No subscription · set in Usage settings." }
        : row.status === "ok" && !row.refreshing && !rowIsFresh(row, intervalFrom(settingValues))
          ? { ...row, stale: true }
          : row
    ),
  });

  const withLastGood = async (row: UsageRow): Promise<UsageRow> => {
    const key = `${LAST_GOOD_PREFIX}${row.providerId}${row.account ? `:pool:${row.account.id}` : ""}`;
    if (row.stale) row = { ...row, status: "error", windows: [], stale: false, fetchedAt: Date.now() };
    if (row.status === "ok") {
      if (!row.stale) await bb.storage.kv.set(key, { ...row, refreshing: false });
      return { ...row, refreshing: false };
    }
    if (row.status !== "error") {
      await bb.storage.kv.delete(key);
      return { ...row, refreshing: false };
    }
    const cached = await bb.storage.kv.get<UsageRow>(key);
    return withCachedUsage(row, cached ?? null);
  };

  const providerSeeds = (values: { cursorCopy: string }): ProviderSeed[] => [
    { providerId: "codex", label: "Codex", source: "bb usageLimits · Codex CLI" },
    { providerId: "claude-code", label: "Claude Code", source: "bb usageLimits · Claude Code CLI" },
    { providerId: "cursor-ide", label: values.cursorCopy, source: "bb usageLimits · Cursor IDE CLI (cursor-agent), not pi-cursor-provider" },
    { providerId: "xai", label: "xAI", source: "Pi usage companion" },
    { providerId: "antigravity", label: "Antigravity", source: "Pi usage companion" },
    { providerId: "devin", label: "Devin", source: "Devin CLI GetUserStatus" },
    { providerId: "openhands", label: "OpenHands", source: "OpenHands LLM proxy · Pi openhands key" },
    { providerId: "azure", label: "Azure", source: "Azure Consumption API · az CLI login" },
  ];

  const publishSnapshot = () => {
    bb.realtime.publish(USAGE_CHANNEL, visibleSnapshot(snapshot));
  };

  let applyQueue = Promise.resolve();
  const applyGroup = (rows: UsageRow[]) => {
    applyQueue = applyQueue.then(async () => {
      const settled: UsageRow[] = [];
      for (const row of rows) settled.push(await withLastGood(row));
      const added = reportedProviderIds(settled).filter((id) => !reported.has(id));
      if (added.length > 0) {
        for (const id of added) reported.add(id);
        await bb.storage.kv.set(REPORTED_KEY, [...reported]);
      }
      snapshot = { ...snapshot, rows: replaceProviderRows(snapshot.rows, settled) };
      publishSnapshot();
    });
    return applyQueue;
  };

  const loadCoreRows = async (values: { cursorCopy: string; claudeSubscription: string; claudePoolAccountId: string }): Promise<UsageRow[]> => {
    const pooledClaude = values.claudePoolAccountId.trim() && values.claudeSubscription !== "No subscription"
      ? loadClaudePoolRows(bb.sdk, values.claudePoolAccountId.trim())
      : null;
    let rows: UsageRow[];
    try {
      rows = coreRows(await bb.sdk.system.usageLimits(), values);
    } catch {
      rows = coreRows({}, values).map((row) => row.status === "no_subscription" ? row : {
        ...row, status: "error", message: "Could not reach this machine's usage providers.",
      });
    }
    if (pooledClaude) {
      const pooledRows = await pooledClaude;
      rows = rows.flatMap((current) => current.providerId === "claude-code" ? pooledRows : [current]);
    }
    return rows;
  };

  const readCachedPiRows = async (fallbackMessage: string): Promise<UsageRow[]> => {
    try {
      const raw = await readExternalRows(PI_SNAPSHOT);
      return [
        normalizeExternalRow(raw.find((row) => row && typeof row === "object" && (row as { providerId?: string }).providerId === "xai"), emptyRow("xai", "xAI", "Pi usage companion", fallbackMessage)),
        normalizeExternalRow(raw.find((row) => row && typeof row === "object" && (row as { providerId?: string }).providerId === "antigravity"), emptyRow("antigravity", "Antigravity", "Pi usage companion", fallbackMessage)),
      ];
    } catch (error) {
      return [emptyRow("xai", "xAI", "Pi usage companion", String(error)), emptyRow("antigravity", "Antigravity", "Pi usage companion", String(error))];
    }
  };

  const loadPiRows = async (values: { antigravityClientSecret?: string }): Promise<UsageRow[]> => {
    const root = pluginRoot();
    const script = resolve(root, "scripts/pi-providers-snapshot.mjs");
    let runError: string | null = null;
    try {
      await execFileAsync("node", [script, PI_SNAPSHOT], {
        timeout: 60_000,
        maxBuffer: 64 * 1024,
        env: {
          ...process.env,
          ...(values.antigravityClientSecret
            ? { ANTIGRAVITY_CLIENT_SECRET: values.antigravityClientSecret }
            : {}),
        },
      });
    } catch (error) {
      runError = String(error);
    }
    const rows = await readCachedPiRows(runError ?? "No xAI/Antigravity snapshot.");
    if (!runError) return rows;
    return rows.map((row) => ({ ...row, status: "error", windows: [], stale: false, fetchedAt: Date.now(), message: "Provider refresh did not complete. Try again." }));
  };

  const loadDevinRow = async (): Promise<UsageRow> => {
    const root = pluginRoot();
    const devinScript = resolve(root, "scripts/devin-snapshot.mjs");
    const incomplete = emptyRow("devin", "Devin", "Devin CLI GetUserStatus", "Provider refresh did not complete. Try again.");
    const startedAt = Date.now();
    try {
      await execFileAsync("node", [devinScript, DEVIN_SNAPSHOT], { timeout: 15_000, maxBuffer: 64 * 1024 });
    } catch {}
    try {
      const raw = JSON.parse(await readFile(DEVIN_SNAPSHOT, "utf8")) as { fetchedAt?: unknown; rows?: unknown[] };
      const writtenAt = safeNumber(raw.fetchedAt);
      if (writtenAt === null || writtenAt < startedAt || !Array.isArray(raw.rows)) return incomplete;
      return normalizeExternalRow(raw.rows.find((row) => row && typeof row === "object" && "providerId" in row && row.providerId === "devin"), incomplete);
    } catch {
      return incomplete;
    }
  };

  const intervalFrom = (values: { refreshInterval: string }): number => (
    values.refreshInterval === "5 minutes" ? 5 * 60_000 : values.refreshInterval === "15 minutes" ? 15 * 60_000 : 10 * 60_000
  );

  const refreshAll = async (force: boolean): Promise<UsageSnapshot> => {
    if (refreshPromise) return refreshPromise;
    const values = await settings.get();
    const intervalMs = intervalFrom(values);
    const rows = ensureProviderRows(snapshot.rows, providerSeeds(values)).filter((row) => values[settingFor[row.providerId]] !== false);
    const stale = (ids: string[]) => rows.some((row) => ids.includes(row.providerId) && (force || !rowIsFresh(row, intervalMs)));
    const runCore = stale(["codex", "claude-code", "cursor-ide"]);
    const runPi = stale(["xai", "antigravity"]);
    const runDevin = stale(["devin"]);
    const runOpenHands = stale(["openhands"]);
    const runAzure = stale(["azure"]);
    const refreshingIds = [
      ...(runCore ? ["codex", "claude-code", "cursor-ide"] : []),
      ...(runPi ? ["xai", "antigravity"] : []),
      ...(runDevin ? ["devin"] : []),
      ...(runOpenHands ? ["openhands"] : []),
      ...(runAzure ? ["azure"] : []),
    ];
    if (refreshingIds.length === 0) {
      snapshot = { ...snapshot, refreshing: false, rows: finishRefresh(rows) };
      publishSnapshot();
      return snapshot;
    }

    refreshPromise = (async () => {
      snapshot = {
        ...snapshot,
        refreshing: true,
        rows: markRowsRefreshing(rows, refreshingIds),
      };
      publishSnapshot();

      const tasks: Promise<unknown>[] = [];
      if (runCore) tasks.push(loadCoreRows(values).then(applyGroup));
      if (runPi) tasks.push(loadPiRows(values).then(applyGroup));
      if (runDevin) tasks.push(loadDevinRow().then((row) => applyGroup([row])));
      if (runOpenHands) tasks.push(loadOpenHandsRow().then((row) => applyGroup([row])));
      if (runAzure) tasks.push(loadAzureRow().then((row) => applyGroup([row])));
      await Promise.allSettled(tasks);

      snapshot = { fetchedAt: Date.now(), refreshing: false, rows: finishRefresh(snapshot.rows) };
      await bb.storage.kv.set(SNAPSHOT_KEY, snapshot);
      publishSnapshot();
      return snapshot;
    })();
    try {
      return await refreshPromise;
    } finally {
      refreshPromise = null;
    }
  };

  const pendingRefresh = (): UsageSnapshot => {
    const cursorCopy = typeof settingValues.cursorCopy === "string" ? settingValues.cursorCopy : "Cursor IDE CLI — not Pi cursor";
    snapshot = {
      ...snapshot,
      refreshing: true,
      rows: markRowsRefreshing(ensureProviderRows(snapshot.rows, providerSeeds({ cursorCopy }))),
    };
    return visibleSnapshot(snapshot);
  };

  bb.rpc.register(usageRpcContract, {
    claudeRouting: () => loadClaudeRouting(bb.sdk, settingValues.claudePoolAccountId),
    snapshot: () => visibleSnapshot(snapshot),
    refresh: () => {
      const pending = refreshPromise ? visibleSnapshot(snapshot) : pendingRefresh();
      void refreshAll(true).catch((error) => bb.log.warn(`manual refresh failed: ${String(error)}`));
      return pending;
    },
  });

  const jsonResponse = (context: { json: (body: unknown) => unknown }, body: unknown) => {
    const response = context.json(body);
    if (response instanceof Response) return response;
    return new Response(JSON.stringify(body), {
      headers: { "content-type": "application/json" },
    });
  };

  bb.http.route("GET", "/snapshot", (context) => jsonResponse(context, visibleSnapshot(snapshot)), {
    auth: "local",
  });
  bb.http.route("POST", "/refresh", (context) => {
    const pending = refreshPromise ? visibleSnapshot(snapshot) : pendingRefresh();
    void refreshAll(true).catch((error) => bb.log.warn(`http refresh failed: ${String(error)}`));
    return jsonResponse(context, pending);
  }, { auth: "local" });

  bb.cli.register({
    name: "usage",
    summary: "Show the cross-provider usage snapshot",
    commands: [
      { name: "snapshot", summary: "Print cached provider usage, resets, or Claude routing", usage: "bb usage [--refresh | --routing] [--json]" },
    ],
    async run(argv) {
      if (argv.includes("--help") || argv.includes("-h")) return { exitCode: 0, stdout: "Usage: bb usage [--refresh | --routing] [--json]\n\n--routing shows the account used for the latest pooled Claude request.\nThis complements, and does not replace, `bb settings usage`.\n" };
      const unknown = argv.filter((arg) => !["--refresh", "--routing", "--json"].includes(arg));
      if (unknown.length) return { exitCode: 2, stderr: `Unknown option: ${unknown[0]}\nUsage: bb usage [--refresh | --routing] [--json]\n` };
      if (argv.includes("--routing")) {
        if (argv.includes("--refresh")) return { exitCode: 2, stderr: "Use either --routing or --refresh.\n" };
        const routing = await loadClaudeRouting(bb.sdk, settingValues.claudePoolAccountId);
        return { exitCode: 0, stdout: argv.includes("--json") ? JSON.stringify(routing, null, 2) + "\n" : `Claude routing: ${routing.state}${routing.accountLabel ? ` · ${routing.accountLabel}` : ""}\n` };
      }
      const current = visibleSnapshot(argv.includes("--refresh") || snapshot.fetchedAt === 0 ? await refreshAll(true) : snapshot);
      return { exitCode: 0, stdout: argv.includes("--json") ? JSON.stringify(current, null, 2) + "\n" : formatSnapshot(current) };
    },
  });

  bb.background.schedule("refresh", "*/5 * * * *", async () => { await refreshAll(false); });
  let publishedRoutingKey: string | null = null;
  bb.background.service("claude-routing", {
    async start(signal) {
      while (!signal.aborted) {
        const routing = await loadClaudeRouting(bb.sdk, settingValues.claudePoolAccountId);
        const key = routingDisplayKey(routing);
        if (key !== publishedRoutingKey) {
          publishedRoutingKey = key;
          bb.realtime.publish(ROUTING_CHANNEL, routing);
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, ROUTING_CHECK_MS);
          signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
        });
      }
    },
  });
  settings.onChange((values) => {
    settingValues = values;
    void refreshAll(true).catch(() => bb.log.warn("Settings refresh failed."));
    publishSnapshot();
  });

  const initialTimer = setTimeout(() => {
    void refreshAll(snapshot.rows.length === 0).catch((error) => bb.log.error(`initial refresh failed: ${String(error)}`));
  }, 250);
  bb.onDispose(() => clearTimeout(initialTimer));
  bb.log.info("usage plugin ready");
}
