import { readFile, writeFile } from "node:fs/promises";
import lockfile from "proper-lockfile";

export async function refreshStoredCredential(path, providerId, refresh, previousAccess, force = false) {
  let compromised = false;
  const release = await lockfile.lock(path, {
    realpath: false, stale: 30_000,
    retries: { retries: 5, minTimeout: 100, maxTimeout: 500 },
    onCompromised() { compromised = true; },
  });
  try {
    const auth = JSON.parse(await readFile(path, "utf8"));
    const current = auth[providerId];
    if (!current?.access) throw Object.assign(new Error("Sign in again to refresh usage."), { code: "auth" });
    if (current.expires > Date.now() + 120_000 && (!force || current.access !== previousAccess)) return current;
    const next = await refresh(current);
    if (compromised) throw new Error("Credential storage changed during refresh. Try again.");
    auth[providerId] = next;
    await writeFile(path, JSON.stringify(auth, null, 2) + "\n", { mode: 0o600 });
    return next;
  } finally {
    await release();
  }
}
