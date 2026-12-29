import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { NEW, OLD, rehearse } from "./private-build-rehearsal.js";

describe.skipIf(process.platform !== "win32")(
  "installing a prepared Windows build",
  { timeout: 120_000 },
  () => {
    it.concurrent("restores everything from the moment BB stopped, including writes made while the backup was prepared", async ({
      onTestFinished,
    }) => {
      const r = await rehearse({ onTestFinished, role: "broken" });
      expect(r.code, r.log).toBe(1);
      expect(r.log).toMatch(/recovery point prepared/);
      expect(r.log).toMatch(/recovery point complete/);
      expect(r.log).toMatch(/restored the database/);
      expect(r.phase).toBe("failed");
      expect(r.history.map((entry) => [entry.event, entry.commit])).toEqual([
        ["start", OLD],
        ["stop", OLD],
        ["start", NEW],
        ["start", OLD],
      ]);
      const [first, stopped, , restored] = r.history;
      expect(stopped.state).toMatchObject({ integrity: "ok", added: null });
      expect(stopped.state).not.toEqual(first.state);
      expect(restored.state).toEqual(stopped.state);
      expect(
        readFileSync(join(r.dataDir, "attachments/old/kept.txt"), "utf8"),
      ).toBe("kept");
      expect(
        readFileSync(join(r.dataDir, "start-bb-server.ps1"), "utf8"),
      ).toMatch(/# previous\n$/u);
    });

    it.concurrent("hands over the live data unchanged and keeps one recovery point", async ({
      onTestFinished,
    }) => {
      const r = await rehearse({
        onTestFinished,
        role: "healthy",
        olderBackups: [
          "bb-data-before-private-0.9.0-20260101-000000",
          "bb-data-before-private-0.9.1-20260102-000000",
          "bb-app-prefix-before-private-0.9.1-20260102-000000",
        ],
      });
      expect(r.code, r.log).toBe(0);
      expect(r.phase).toBe("done");
      const [, stopped, started] = r.history;
      expect(started.commit).toBe(NEW);
      expect(started.locked).toBe(false);
      expect(started.state).toEqual(stopped.state);
      expect(
        readFileSync(join(r.dataDir, "start-bb-server.ps1"), "utf8"),
      ).not.toMatch(/# previous/u);
      expect(r.backups).toEqual([
        expect.stringMatching(/^bb-app-.*\.tgz$/u),
        expect.stringMatching(/^bb-app-prefix-before-private-1\.0\.0-/u),
        "bb-data-recovery",
      ]);
      const backup = join(r.dataDir, "backups", "bb-data-recovery");
      const live = new DatabaseSync(join(r.dataDir, "bb.db"), {
        readOnly: true,
      });
      const saved = new DatabaseSync(join(backup, "bb.db"));
      const rows = "SELECT * FROM log ORDER BY id";
      expect(saved.prepare(rows).all()).toEqual(live.prepare(rows).all());
      expect(saved.prepare("PRAGMA integrity_check").get()).toEqual({
        integrity_check: "ok",
      });
      live.close();
      saved.close();
    });

    it.concurrent("keeps a version that only fails to start once", async ({
      onTestFinished,
    }) => {
      const r = await rehearse({ onTestFinished, role: "crashes-once" });
      expect(r.code, r.log).toBe(0);
      expect(r.phase).toBe("done");
      expect(
        r.history
          .filter((entry) => entry.event === "start")
          .map((entry) => entry.commit),
      ).toEqual([OLD, NEW, NEW]);
    });

    it.concurrent("goes back as soon as a version keeps crashing, and says why", async ({
      onTestFinished,
    }) => {
      const r = await rehearse({ onTestFinished, role: "crashes" });
      expect(r.code, r.log).toBe(1);
      expect(r.log).toMatch(
        /install failed: bb stopped 3 times while starting\. Its host-daemon reported: a file was locked/u,
      );
      const starts = r.history.filter((entry) => entry.event === "start");
      expect(starts.map((entry) => entry.commit)).toEqual([
        OLD,
        NEW,
        NEW,
        NEW,
        OLD,
      ]);
      const stopped = r.history.find((entry) => entry.event === "stop");
      expect(starts.at(-1)?.state).toEqual(stopped?.state);
    });

    it.concurrent("copies everything after the stop when the live copy is not possible", async ({
      onTestFinished,
    }) => {
      const r = await rehearse({
        onTestFinished,
        role: "broken",
        journal: "delete",
      });
      expect(r.code, r.log).toBe(1);
      expect(r.log).toMatch(/saving everything again now that BB is stopped/);
      const [, stopped, , restored] = r.history;
      expect(restored.state).toEqual(stopped.state);
    });
  },
);
