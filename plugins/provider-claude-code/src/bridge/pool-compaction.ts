export async function notifyPoolCompaction(
  env: NodeJS.ProcessEnv,
  sessionId: string,
  signal: AbortSignal,
): Promise<void> {
  const baseUrl = env.BB_ACCOUNT_POOL_PARENT_URL;
  const token = env.BB_ACCOUNT_POOL_PARENT_TOKEN;
  if (!baseUrl || !token) return;
  try {
    const response = await fetch(
      `${baseUrl.replace(/\/+$/u, "")}/session/compacted`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-bb-account-pool-token": token,
        },
        body: JSON.stringify({ sessionId }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
      },
    );
    await response.body?.cancel();
  } catch {}
}
