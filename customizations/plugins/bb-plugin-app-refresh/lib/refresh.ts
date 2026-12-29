export const REFRESH_KV_KEY = "pending";
export const REFRESH_CHANNEL = "app-refresh";
export const LAST_TOKEN_KEY = "bb-app-refresh-token";
export const TOKEN_TTL_MS = 20_000;

export interface RefreshFlag {
  token: string;
  at: number;
}

export function createRefreshFlag(now = Date.now()): RefreshFlag {
  return {
    token: `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    at: now,
  };
}

export function isFreshFlag(
  flag: RefreshFlag | null,
  now = Date.now(),
): flag is RefreshFlag {
  return flag !== null && now - flag.at <= TOKEN_TTL_MS;
}

export function shouldReloadWindow(
  token: string | null,
  lastHandledToken: string | null,
): token is string {
  return token !== null && token !== lastHandledToken;
}

export function tokenFromPayload(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const token = (payload as { token?: unknown }).token;
  return typeof token === "string" ? token : null;
}
