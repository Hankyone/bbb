import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  createProject,
  createThread,
  getThreadStartupContext,
  markThreadProvisioningStartupContextDispatched,
  setThreadStartupContext,
  upsertHost,
} from "../../src/data/index.js";
import { getOwnerUserId } from "../../src/data/users.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "../../src/testing.js";

const fork = { sourceProviderThreadId: "provider-source" };
const provisioning = JSON.stringify({
  kind: "provisioning",
  request: { fork, input: [{ type: "text", text: "p".repeat(50_000) }] },
  state: { provisioningId: "tprv_1" },
});

function setup() {
  const db = createMigratedConnection();
  const host = upsertHost(db, noopNotifier, { name: "host" });
  const { project } = createProject(db, noopNotifier, {
    name: "Project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/project" },
  });
  const thread = createThread(db, noopNotifier, {
    createdByUserId: getOwnerUserId(db),
    projectId: project.id,
    providerId: "codex",
    startupContext: provisioning,
  });
  const stored = () =>
    JSON.parse(getThreadStartupContext(db, thread.id) ?? "null");
  return { db, stored, threadId: thread.id };
}

describe("a dispatched thread's startup context", () => {
  it("keeps the fork the start still reads and drops the prompt", () => {
    const { db, stored, threadId } = setup();

    markThreadProvisioningStartupContextDispatched(db, {
      provisioningId: "tprv_other",
      threadId,
    });
    expect(stored().kind).toBe("provisioning");

    markThreadProvisioningStartupContextDispatched(db, {
      provisioningId: "tprv_1",
      threadId,
    });
    expect(stored()).toEqual({ kind: "dispatched", fork });
  });

  it("is trimmed by the migration for threads dispatched before it", () => {
    const { db, stored, threadId } = setup();
    const migration = readFileSync(
      new URL(
        "../../drizzle/0188_trim_dispatched_startup_context.sql",
        import.meta.url,
      ),
      "utf8",
    );

    db.$client.exec(migration);
    expect(stored()).toEqual(JSON.parse(provisioning));

    setThreadStartupContext(db, {
      threadId,
      startupContext: provisioning.replace("provisioning", "dispatched"),
    });
    db.$client.exec(migration);
    expect(stored()).toEqual({ kind: "dispatched", fork });
  });
});
