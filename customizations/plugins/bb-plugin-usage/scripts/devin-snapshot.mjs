import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const outputPath = process.argv[2] || join(homedir(), ".bb/plugins/usage/devin-snapshot.json");
const credentialsPath = process.platform === "win32"
  ? join(process.env.APPDATA || join(homedir(), "AppData", "Roaming"), "devin", "credentials.toml")
  : join(homedir(), ".local/share/devin/credentials.toml");
const defaultServer = "https://server.codeium.com";
const getUserStatusPath = "/exa.seat_management_pb.SeatManagementService/GetUserStatus";
const promoModels = [
  { id: "glm-5-2", label: "GLM 5.2", note: "Current promo/free Devin model" },
  { id: "swe-1-7", label: "SWE 1.7", note: "Current promo/free Devin model" },
];

function redact(message) {
  return String(message).replace(/[A-Za-z0-9._$/-]{32,}/g, "[redacted]").slice(0, 300);
}

function errorRow(message, status = /sign in|login|auth|expired|unauthenticated/i.test(message) ? "unauthenticated" : "error") {
  return {
    providerId: "devin",
    label: "Devin",
    source: "Devin CLI GetUserStatus",
    status,
    planLabel: null,
    windows: [],
    message: redact(message),
    stale: false,
    fetchedAt: Date.now(),
    promoModels,
  };
}

function parseTomlScalars(text) {
  const values = {};
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const index = trimmed.indexOf("=");
    const key = trimmed.slice(0, index).trim();
    let value = trimmed.slice(index + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    values[key] = value;
  }
  return values;
}

function asNumber(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function asIsoFromUnix(value) {
  const seconds = asNumber(value);
  if (seconds === null || seconds <= 0) return null;
  return new Date(seconds * 1000).toISOString();
}

function usedFromRemaining(value) {
  const remaining = asNumber(value);
  if (remaining === null) return null;
  return Math.max(0, Math.min(100, Math.round((100 - remaining) * 10) / 10));
}

function pick(object, ...keys) {
  if (!object || typeof object !== "object") return undefined;
  for (const key of keys) {
    if (object[key] !== undefined) return object[key];
  }
  return undefined;
}

async function atomicWrite(value) {
  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, outputPath);
}

async function fetchUserStatus(server, apiKey) {
  const response = await fetch(`${server.replace(/\/$/, "")}${getUserStatusPath}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Connect-Protocol-Version": "1",
    },
    body: JSON.stringify({
      metadata: {
        apiKey,
        ideName: "devin",
        ideVersion: "0.0.0",
        extensionName: "devin",
        extensionVersion: "0.0.0",
        locale: "en",
      },
    }),
  });
  if (response.status === 401 || response.status === 403) {
    const error = new Error("Devin CLI session expired. Run `devin auth login`.");
    error.unauthenticated = true;
    throw error;
  }
  if (!response.ok) throw new Error(`GetUserStatus HTTP ${response.status}`);
  return response.json();
}

function buildRow(data, fetchedAt) {
  const userStatus = data.userStatus ?? data.user_status ?? {};
  const planStatus = userStatus.planStatus ?? userStatus.plan_status ?? {};
  const planInfo = planStatus.planInfo ?? planStatus.plan_info ?? data.planInfo ?? data.plan_info ?? {};
  const quotaUsed = (remainingKeys, resetKeys) => {
    const remaining = pick(planStatus, ...remainingKeys);
    if (remaining === undefined && pick(planStatus, ...resetKeys) !== undefined) return 100;
    return usedFromRemaining(remaining);
  };
  const dailyUsed = quotaUsed(
    ["dailyQuotaRemainingPercent", "daily_quota_remaining_percent"],
    ["dailyQuotaResetAtUnix", "daily_quota_reset_at_unix"],
  );
  const weeklyUsed = quotaUsed(
    ["weeklyQuotaRemainingPercent", "weekly_quota_remaining_percent"],
    ["weeklyQuotaResetAtUnix", "weekly_quota_reset_at_unix"],
  );
  if (dailyUsed === null && weeklyUsed === null) throw new Error("GetUserStatus returned no quota percentages.");

  const hideDaily = planInfo.hideDailyQuota === true || planInfo.hide_daily_quota === true;
  const hideWeekly = userStatus.hideWeeklyQuota === true || userStatus.hide_weekly_quota === true;
  const windows = [];
  if (!hideDaily && dailyUsed !== null) {
    windows.push({
      label: "Daily quota",
      usedPercent: dailyUsed,
      resetsAt: asIsoFromUnix(pick(planStatus, "dailyQuotaResetAtUnix", "daily_quota_reset_at_unix")),
      cost: null,
      detail: null,
    });
  }
  if (!hideWeekly && weeklyUsed !== null) {
    windows.push({
      label: "Weekly quota",
      usedPercent: weeklyUsed,
      resetsAt: asIsoFromUnix(pick(planStatus, "weeklyQuotaResetAtUnix", "weekly_quota_reset_at_unix")),
      cost: null,
      detail: null,
    });
  }
  if (!windows.length && dailyUsed !== null) {
    windows.push({
      label: "Daily quota",
      usedPercent: dailyUsed,
      resetsAt: asIsoFromUnix(pick(planStatus, "dailyQuotaResetAtUnix", "daily_quota_reset_at_unix")),
      cost: null,
      detail: null,
    });
  }

  const overageMicros = asNumber(pick(planStatus, "overageBalanceMicros", "overage_balance_micros"));
  const overage = overageMicros === null ? null : overageMicros / 1_000_000;
  const planLabel = typeof planInfo.planName === "string"
    ? planInfo.planName
    : typeof planInfo.plan_name === "string" ? planInfo.plan_name : null;

  return {
    providerId: "devin",
    label: "Devin",
    source: "Devin CLI GetUserStatus",
    status: "ok",
    planLabel,
    windows,
    message: [
      overage === null || Math.abs(overage) < 0.005 ? null : `On-demand balance $${overage.toFixed(2)}`,
      "Quota % is subscription usage, not invoice spend.",
    ].filter(Boolean).join(" · "),
    stale: false,
    fetchedAt,
    promoModels,
  };
}

async function main() {
  const fetchedAt = Date.now();
  try {
    let credentialsText;
    try {
      credentialsText = await readFile(credentialsPath, "utf8");
    } catch (error) {
      if (error?.code === "ENOENT") throw Object.assign(new Error("Devin CLI is not logged in. Run `devin auth login`."), { unauthenticated: true });
      throw error;
    }
    const credentials = parseTomlScalars(credentialsText);
    const apiKey = credentials.windsurf_api_key;
    if (!apiKey) throw Object.assign(new Error("Devin CLI is not logged in. Run `devin auth login`."), { unauthenticated: true });
    const server = credentials.api_server_url || defaultServer;
    const row = buildRow(await fetchUserStatus(server, apiKey), fetchedAt);
    await atomicWrite({ fetchedAt: Date.now(), rows: [row] });
    console.log(JSON.stringify({ ok: true, status: row.status, stale: false }));
  } catch (error) {
    const message = redact((error instanceof Error ? error.message : String(error)).split("\n", 1)[0]);
    let row = errorRow(message, error?.unauthenticated ? "unauthenticated" : undefined);
    try {
      const previous = JSON.parse(await readFile(outputPath, "utf8"));
      const lastGood = Array.isArray(previous?.rows)
        ? previous.rows.find((item) => item?.providerId === "devin" && item?.status === "ok")
        : null;
      if (lastGood && row.status === "error") {
        row = { ...lastGood, stale: true, message: `Last good Devin CLI result. Refresh failed: ${message}`.slice(0, 300) };
      }
    } catch {}
    await atomicWrite({ fetchedAt: Date.now(), rows: [row] });
    console.log(JSON.stringify({ ok: false, status: row.status, stale: row.stale === true }));
    process.exitCode = 1;
  }
}

await main();
