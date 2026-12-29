import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backupState, isProtectedPath, trashFolder } from "./backup";
import { pullBranch, pushBranch } from "./gitSync";
import { inspectRepo } from "./inspect";

const roots: string[] = [];

function run(cwd: string, ...args: string[]) {
  execFileSync("git", args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
}

function commitFile(dir: string, file: string, text: string, message: string) {
  writeFileSync(path.join(dir, file), `${text}\n`);
  run(dir, "add", "-A");
  run(dir, "commit", "--quiet", "-m", message);
}

function remoteWithClones() {
  const root = mkdtempSync(path.join(os.tmpdir(), "project-board-"));
  roots.push(root);
  const remote = path.join(root, "remote.git");
  run(root, "init", "--bare", "--initial-branch=main", remote);
  const clone = (name: string) => {
    const dir = path.join(root, name);
    run(root, "clone", "--quiet", remote, dir);
    run(dir, "config", "user.email", "test@example.com");
    run(dir, "config", "user.name", "Test");
    run(dir, "config", "commit.gpgsign", "false");
    return dir;
  };
  const first = clone("first");
  writeFileSync(path.join(first, "a.txt"), "one\n");
  run(first, "add", "-A");
  run(first, "commit", "--quiet", "-m", "one");
  run(first, "push", "--quiet", "-u", "origin", "main");
  return { root, first, second: clone("second") };
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("machine-side backup checks", { timeout: 30_000 }, () => {
  it("counts unpushed commits on other branches, stashes, and edits before calling a folder backed up", async () => {
    const { first, root } = remoteWithClones();
    expect(await backupState(first)).toMatchObject({
      exists: true,
      git: true,
      remote: true,
      dirty: 0,
      unpushed: 0,
      stashes: 0,
    });

    run(first, "checkout", "--quiet", "-b", "side");
    writeFileSync(path.join(first, "b.txt"), "side\n");
    run(first, "add", "-A");
    run(first, "commit", "--quiet", "-m", "side");
    run(first, "checkout", "--quiet", "main");
    writeFileSync(path.join(first, "a.txt"), "stashed\n");
    run(first, "stash", "--quiet");
    writeFileSync(path.join(first, "c.txt"), "new\n");
    expect(await backupState(first)).toMatchObject({
      dirty: 1,
      unpushed: 1,
      stashes: 1,
    });

    const plain = path.join(root, "plain");
    run(root, "init", "--quiet", plain);
    expect(await backupState(plain)).toMatchObject({ git: true, remote: false });
    expect(await backupState(path.join(root, "gone"))).toMatchObject({
      exists: false,
    });
  });

  it("sees commits another machine pushed once the remote is fetched", async () => {
    const { first, second } = remoteWithClones();
    writeFileSync(path.join(first, "a.txt"), "two\n");
    run(first, "commit", "--quiet", "-am", "two");
    expect(await inspectRepo(first, Number.MAX_SAFE_INTEGER)).toMatchObject({
      upstream: true,
      ahead: 1,
      behind: 0,
    });
    run(first, "push", "--quiet");
    expect(await inspectRepo(second, 0)).toMatchObject({
      upstream: true,
      ahead: 0,
      behind: 1,
      remote: true,
      upstreamSubject: "two",
    });
  });

  it("merges diverged copies, but backs out cleanly when files conflict", async () => {
    const { first, second } = remoteWithClones();
    commitFile(first, "a.txt", "first", "first edit");
    run(first, "push", "--quiet");
    commitFile(second, "b.txt", "second", "second edit");
    await expect(pullBranch(second, false)).rejects.toThrow();
    await pullBranch(second, true);
    await pushBranch(second);
    expect(await inspectRepo(second, 0)).toMatchObject({ ahead: 0, behind: 0, dirty: 0 });

    await pullBranch(first, false);
    commitFile(first, "c.txt", "first", "first conflict");
    run(first, "push", "--quiet");
    commitFile(second, "c.txt", "second", "second conflict");
    await expect(pullBranch(second, true)).rejects.toThrow(/conflict/i);
    expect(await inspectRepo(second, 0)).toMatchObject({
      ahead: 1,
      behind: 1,
      dirty: 0,
    });
  });

  it("publishes a branch the remote does not have yet", async () => {
    const { first, second } = remoteWithClones();
    run(first, "checkout", "--quiet", "-b", "feature");
    commitFile(first, "f.txt", "feature", "feature work");
    expect(await inspectRepo(first, 0)).toMatchObject({
      branch: "feature",
      upstream: false,
      remote: true,
    });
    await pushBranch(first);
    expect(await inspectRepo(first, 0)).toMatchObject({
      upstream: true,
      ahead: 0,
      upstreamSubject: "feature work",
    });
    run(second, "fetch", "--quiet");
    run(second, "rev-parse", "--verify", "origin/feature");
  });

  it("refuses to trash home, its parents, and top-level folders", async () => {
    const home = os.homedir();
    expect(isProtectedPath(home)).toBe(true);
    expect(isProtectedPath(path.dirname(home))).toBe(true);
    expect(isProtectedPath(path.parse(home).root)).toBe(true);
    expect(isProtectedPath(path.join(path.parse(home).root, "opt"))).toBe(true);
    expect(isProtectedPath(path.join(home, "projects", "app"))).toBe(false);
    await expect(trashFolder(home)).rejects.toThrow("Refusing");
  });
});
