import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import {
  parseUnixProcessTable,
  parseWindowsProcessTable,
  readProcessTreeMemory,
  sumProcessTreeMemory,
} from "../src/process-tree-memory.js";

it("sums a terminal's whole process tree without leaking into a reused parent pid", () => {
  const usage = sumProcessTreeMemory(
    [
      { pid: 10, parentPid: 1, memoryBytes: 100, startedAt: 1_000 },
      { pid: 11, parentPid: 10, memoryBytes: 200, startedAt: 1_100 },
      { pid: 12, parentPid: 11, memoryBytes: 300, startedAt: 1_200 },
      { pid: 13, parentPid: 10, memoryBytes: 50, startedAt: 500 },
      { pid: 20, parentPid: 1, memoryBytes: 999, startedAt: 900 },
    ],
    [10, 20, 99],
  );

  expect(usage.get(10)).toEqual({ memoryBytes: 600, processCount: 3 });
  expect(usage.get(20)).toEqual({ memoryBytes: 999, processCount: 1 });
  expect(usage.has(99)).toBe(false);
});

it("survives a parent cycle in the process table", () => {
  const usage = sumProcessTreeMemory(
    [
      { pid: 1, parentPid: 2, memoryBytes: 10, startedAt: null },
      { pid: 2, parentPid: 1, memoryBytes: 20, startedAt: null },
    ],
    [1],
  );

  expect(usage.get(1)).toEqual({ memoryBytes: 30, processCount: 2 });
});

it("parses ps and Windows process listings", () => {
  expect(parseUnixProcessTable("  42     1  2048\n  bad line\n")).toEqual([
    { pid: 42, parentPid: 1, memoryBytes: 2_097_152, startedAt: null },
  ]);
  expect(
    parseWindowsProcessTable("4,0,1024,\r\n42,4,4096,1700000000000\r\n"),
  ).toEqual([
    { pid: 4, parentPid: 0, memoryBytes: 1024, startedAt: null },
    { pid: 42, parentPid: 4, memoryBytes: 4096, startedAt: 1_700_000_000_000 },
  ]);
});

it("reads real memory for a live child process tree", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], {
    stdio: "ignore",
  });
  try {
    const pid = child.pid;
    if (pid === undefined) throw new Error("child did not start");
    const usage = (await readProcessTreeMemory([pid])).get(pid);
    expect(usage?.processCount).toBeGreaterThanOrEqual(1);
    expect(usage?.memoryBytes).toBeGreaterThan(1024 * 1024);
  } finally {
    child.kill();
  }
}, 20_000);
