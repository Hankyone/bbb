import { git, gitText } from "./inspect";

const NETWORK_TIMEOUT_MS = 30_000;

export async function pushBranch(repo: string): Promise<void> {
  if (await gitText(repo, ["rev-parse", "--abbrev-ref", "@{upstream}"])) {
    await git(repo, ["push"], NETWORK_TIMEOUT_MS);
    return;
  }
  const remotes = (await gitText(repo, ["remote"]))?.split("\n") ?? [];
  const remote = remotes.includes("origin") ? "origin" : remotes[0];
  if (!remote) throw new Error("This repository has no remote");
  await git(repo, ["push", "--set-upstream", remote, "HEAD"], NETWORK_TIMEOUT_MS);
}

export async function pullBranch(repo: string, merge: boolean): Promise<void> {
  if (!merge) {
    await git(repo, ["pull", "--ff-only"], NETWORK_TIMEOUT_MS);
    return;
  }
  try {
    await git(repo, ["pull", "--no-rebase", "--ff", "--no-edit"], NETWORK_TIMEOUT_MS);
  } catch (error) {
    await git(repo, ["merge", "--abort"]).catch(() => undefined);
    throw error;
  }
}
