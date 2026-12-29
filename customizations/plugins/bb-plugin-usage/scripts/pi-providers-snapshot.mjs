import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { refreshStoredCredential } from "./oauth-store.mjs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const execFileAsync = promisify(execFile);

const outputPath = process.argv[2] || join(homedir(), ".bb/plugins/usage/pi-snapshot.json");
const piAuthPath = join(homedir(), ".pi/agent/auth.json");
const grokAuthPath = join(homedir(), ".grok/auth.json");
const XAI_USER_URL = "https://cli-chat-proxy.grok.com/v1/user";
const XAI_BILLING_URL = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const XAI_TOKEN_URL = "https://auth.x.ai/oauth2/token";
const XAI_CLIENT_ID = "b1a00492-073a-47ea-816f-4c329264a828";
const XAI_CLIENT_VERSION = "1.5.0";
const ANTIGRAVITY_ENDPOINTS = [
  "https://cloudcode-pa.googleapis.com",
  "https://daily-cloudcode-pa.sandbox.googleapis.com",
];
const ANTIGRAVITY_TOKEN_URL = "https://oauth2.googleapis.com/token";
const ANTIGRAVITY_CLIENT_ID = "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com";
const ANTIGRAVITY_CLIENT_SECRET = process.env.ANTIGRAVITY_CLIENT_SECRET;

function redact(message) {
  return String(message).replace(/[A-Za-z0-9._$/-]{32,}/g, "[redacted]").slice(0, 300);
}

function emptyRow(providerId, label, source, message, status = "error") {
  return {
    providerId,
    label,
    source,
    status,
    planLabel: null,
    windows: [],
    message: redact(message),
    stale: false,
    fetchedAt: Date.now(),
    promoModels: [],
  };
}

async function readJson(path) {
  return JSON.parse(await readFile(path, "utf8"));
}

async function atomicWrite(value) {
  await mkdir(dirname(outputPath), { recursive: true, mode: 0o700 });
  const temporary = `${outputPath}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
  await rename(temporary, outputPath);
}

function parseExpiry(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return numeric;
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return 0;
}

async function readPiAuth() {
  try {
    const data = await readJson(piAuthPath);
    return data && typeof data === "object" ? data : {};
  } catch {
    return {};
  }
}

function xaiFromPi(auth) {
  const stored = auth["xai-auth"];
  if (!stored || typeof stored !== "object" || !stored.access) return null;
  return {
    access: String(stored.access),
    refresh: stored.refresh ? String(stored.refresh) : "",
    expires: parseExpiry(stored.expires),
    origin: "pi",
  };
}

async function xaiFromGrok() {
  try {
    const data = await readJson(grokAuthPath);
    const oidc = data?.["https://auth.x.ai::b1a00492-073a-47ea-816f-4c329264a828"];
    if (!oidc || typeof oidc !== "object") return null;
    const access = String(oidc.key || oidc.access_token || "");
    if (!access) return null;
    return {
      access,
      refresh: String(oidc.refresh_token || ""),
      expires: parseExpiry(oidc.expires_at),
      origin: "grok",
    };
  } catch {
    return null;
  }
}

async function refreshXai(credential) {
  if (!credential.refresh) throw Object.assign(new Error("xAI login expired. Run grok login or /login xai-auth in Pi."), { code: "auth" });
  const response = await fetch(XAI_TOKEN_URL, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: credential.refresh,
      client_id: XAI_CLIENT_ID,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`xAI login could not be refreshed (${response.status}). Run grok login or /login xai-auth in Pi.`), { code: response.status === 400 || response.status === 401 ? "auth" : "http" });
  const payload = await response.json();
  if (!payload?.access_token) throw new Error("xAI token refresh returned no access token");
  return {
    ...credential,
    access: String(payload.access_token),
    refresh: payload.refresh_token ? String(payload.refresh_token) : credential.refresh,
    expires: Date.now() + Number(payload.expires_in || 3600) * 1000,
  };
}

function xaiHeaders(access, userId) {
  return {
    Authorization: `Bearer ${access}`,
    "X-XAI-Token-Auth": "xai-grok-cli",
    "x-grok-client-version": XAI_CLIENT_VERSION,
    "x-grok-client-mode": "headless",
    ...(userId ? { "x-userid": userId } : {}),
  };
}

async function fetchXaiJson(url, access, userId) {
  const response = await fetch(url, {
    method: "GET",
    redirect: "error",
    headers: xaiHeaders(access, userId),
    signal: AbortSignal.timeout(12_000),
  });
  if (response.status === 401 || response.status === 403) {
    const error = new Error("xAI authentication was rejected");
    error.code = "auth";
    throw error;
  }
  if (!response.ok) throw new Error(`xAI usage request failed (${response.status})`);
  return response.json();
}

async function freshXai(credential, force = false) {
  if (!force && credential.expires > Date.now() + 120_000) return credential;
  if (credential.origin === "grok") {
    try {
      await execFileAsync("grok", ["models"], { timeout: 15_000, maxBuffer: 64 * 1024 });
    } catch {
      throw Object.assign(new Error("Grok login could not be refreshed. Run grok login."), { code: "auth" });
    }
    const next = await xaiFromGrok();
    if (!next || next.expires <= Date.now()) {
      throw Object.assign(new Error("Grok login expired. Run grok login."), { code: "auth" });
    }
    return next;
  }
  const next = await refreshStoredCredential(piAuthPath, "xai-auth", refreshXai, credential.access, force);
  return { ...next, origin: "pi" };
}

export function xaiWindows(billing) {
  const config = billing?.config && typeof billing.config === "object" ? billing.config : {};
  const amount = (value) => {
    const candidate = typeof value === "object" && value !== null ? value.val : value;
    return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : null;
  };
  const used = amount(config.used);
  const limit = amount(config.monthlyLimit);
  const prepaid = amount(config.prepaidBalance);
  const percent = amount(config.creditUsagePercent) ?? (used !== null && limit !== null && limit > 0 ? used / limit * 100 : null);
  return [{
    label: String(config.currentPeriod?.type || "").includes("WEEKLY") ? "Weekly included usage" : "Included usage",
    usedPercent: percent === null ? null : Math.max(0, Math.min(100, percent)),
    resetsAt: config.currentPeriod?.end ?? config.billingPeriodEnd ?? null,
    cost: used !== null ? { usedUsdCents: used, limitUsdCents: limit } : null,
    detail: prepaid !== null ? `$${(prepaid / 100).toFixed(2)} prepaid balance` : null,
  }];
}

async function xaiRow(auth) {
  const candidates = [xaiFromPi(auth), await xaiFromGrok()].filter(Boolean).sort((a, b) => b.expires - a.expires);
  let failure = Object.assign(new Error("Sign in with grok login or /login xai-auth in Pi."), { code: "auth" });
  for (const candidate of candidates) {
    try {
      let credential = await freshXai(candidate);
      const load = async () => {
        const identity = await fetchXaiJson(XAI_USER_URL, credential.access);
        const userId = typeof identity?.userId === "string" ? identity.userId : undefined;
        return fetchXaiJson(XAI_BILLING_URL, credential.access, userId);
      };
      let billing;
      try {
        billing = await load();
      } catch (error) {
        if (error.code !== "auth") throw error;
        credential = await freshXai(credential, true);
        billing = await load();
      }
      const windows = xaiWindows(billing);
      return {
        providerId: "xai", label: "xAI",
        source: credential.origin === "grok" ? "Grok CLI OAuth · /user + /billing credits" : "Pi xAI OAuth · /user + /billing credits",
        status: "ok", planLabel: typeof billing?.subscriptionTier === "string" ? billing.subscriptionTier : null,
        windows,
        message: windows[0].usedPercent === null ? "Signed in. xAI did not report a quota percentage." : "Included-credit percentage; not invoice spend.",
        stale: false, fetchedAt: Date.now(), promoModels: [],
      };
    } catch (error) {
      failure = error;
      if (error.code !== "auth") break;
    }
  }
  return emptyRow("xai", "xAI", "Pi / Grok OAuth", failure.message, failure.code === "auth" ? "unauthenticated" : "error");
}

async function refreshAntigravity(record) {
  if (!record.refresh) throw Object.assign(new Error("Antigravity login expired. Run /login antigravity in Pi."), { code: "auth" });
  if (!ANTIGRAVITY_CLIENT_SECRET) {
    throw Object.assign(new Error("Antigravity client secret is not configured"), { code: "auth" });
  }
  const response = await fetch(ANTIGRAVITY_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: String(record.refresh),
      client_id: ANTIGRAVITY_CLIENT_ID,
      client_secret: ANTIGRAVITY_CLIENT_SECRET,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw Object.assign(new Error(`Antigravity login could not be refreshed (${response.status}).`), { code: response.status === 400 || response.status === 401 ? "auth" : "http" });
  const payload = await response.json();
  if (!payload?.access_token) throw new Error("Antigravity token refresh returned no access token");
  return {
    ...record,
    access: String(payload.access_token),
    expires: Date.now() + Number(payload.expires_in || 3600) * 1000,
  };
}

async function antigravityPost(path, token, body) {
  let lastError = "No Antigravity endpoint responded";
  for (const endpoint of ANTIGRAVITY_ENDPOINTS) {
    try {
      const response = await fetch(`${endpoint}${path}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          "User-Agent": `antigravity/1.15.8 ${process.platform === "darwin" ? "darwin" : process.platform === "win32" ? "windows" : "linux"}/${process.arch === "x64" ? "amd64" : process.arch}`,
          "X-Goog-Api-Client": "google-cloud-sdk vscode_cloudshelleditor/0.1",
          "Client-Metadata": JSON.stringify({
            ideType: "ANTIGRAVITY",
            platform: process.platform === "darwin" ? "PLATFORM_MACOS" : process.platform === "win32" ? "PLATFORM_WINDOWS" : "PLATFORM_LINUX",
            pluginType: "GEMINI",
          }),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 401 || response.status === 403) {
        const error = new Error("Antigravity authentication was rejected");
        error.code = "auth";
        throw error;
      }
      if (!response.ok) {
        lastError = `Antigravity ${path} failed (${response.status})`;
        continue;
      }
      return await response.json();
    } catch (error) {
      if (error.code === "auth") throw error;
      lastError = error.message || String(error);
    }
  }
  throw new Error(lastError);
}

function quotaWindows(summary) {
  const groups = Array.isArray(summary?.groups) ? summary.groups : [];
  return groups.flatMap((group) => {
    const buckets = Array.isArray(group?.buckets) ? group.buckets : [];
    return buckets.map((bucket) => {
      const remaining = typeof bucket.remainingFraction === "number" ? bucket.remainingFraction : null;
      return {
        label: `${group.displayName || "Quota"} · ${bucket.displayName || bucket.bucketId || "Limit"}`,
        usedPercent: remaining === null ? null : Math.round((1 - remaining) * 1000) / 10,
        resetsAt: typeof bucket.resetTime === "string" ? bucket.resetTime : null,
        cost: null,
        detail: typeof bucket.window === "string" ? bucket.window : null,
      };
    });
  });
}

async function antigravityRow(auth) {
  const source = "Pi Antigravity 5h/weekly quota groups";
  let record = auth.antigravity;
  if (!record || typeof record !== "object" || !record.access) {
    return emptyRow("antigravity", "Antigravity", "Pi Antigravity quota summary", "OAuth login required in Pi (/login antigravity).", "unauthenticated");
  }
  try {
    if (parseExpiry(record.expires) - Date.now() < 2 * 60_000) {
      record = await refreshStoredCredential(piAuthPath, "antigravity", refreshAntigravity, record.access);
    }
    const [assist, summary] = await Promise.all([
      antigravityPost("/v1internal:loadCodeAssist", record.access, {
        metadata: { ideType: "ANTIGRAVITY", platform: "PLATFORM_UNSPECIFIED", pluginType: "GEMINI" },
      }).catch(() => null),
      antigravityPost("/v1internal:retrieveUserQuotaSummary", record.access, {}),
    ]);
    const paid = assist?.paidTier;
    const current = assist?.currentTier;
    const planLabel = paid?.name
      ? `${paid.name}${paid.id ? ` (${paid.id})` : ""}`
      : current?.name
        ? `${current.name}${current.id ? ` (${current.id})` : ""}`
        : null;
    return {
      providerId: "antigravity",
      label: "Antigravity",
      source,
      status: "ok",
      planLabel,
      windows: quotaWindows(summary),
      message: "Shared quota pools. Antigravity model cost is $0.",
      stale: false,
      fetchedAt: Date.now(),
      promoModels: [],
    };
  } catch (error) {
    const status = error.code === "auth" || /auth|login|unauthenticated/i.test(String(error.message)) ? "unauthenticated" : "error";
    return emptyRow("antigravity", "Antigravity", source, error.message || String(error), status);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const auth = await readPiAuth();
  const rows = await Promise.all([xaiRow(auth), antigravityRow(auth)]);
  const snapshot = { fetchedAt: Date.now(), rows };
  await atomicWrite(snapshot);
  console.log(JSON.stringify({
    ok: true,
    fetchedAt: snapshot.fetchedAt,
    providers: rows.map((row) => ({ id: row.providerId, status: row.status })),
  }));
}
