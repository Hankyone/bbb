import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const common = resolve(
  import.meta.dirname,
  "../../../customizations/scripts/windows/common.ps1",
);
const scratchDirs: string[] = [];
const commit = "a".repeat(40);

afterEach(() => {
  for (const dir of scratchDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function write(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function fixture() {
  const dataDir = mkdtempSync(join(tmpdir(), "bb-prepared-windows-"));
  scratchDirs.push(dataDir);
  const preparedPrefix = join(dataDir, "private-build-stage", "prefix-ready");
  const backup = join(dataDir, "backups", "previous");
  const failed = join(dataDir, "backups", "failed");
  const tarball = join(dataDir, "private-build-stage", "bb-app.tgz");
  const packageDir = join(preparedPrefix, "node_modules", "bb-app");
  write(join(dataDir, "npm", "identity"), "old package");
  write(join(preparedPrefix, "identity"), "new package");
  write(
    join(packageDir, "dist", "build-info.json"),
    JSON.stringify({ commit, version: "0.45.0" }),
  );
  for (const file of ["dist/bb-app.js", "dist/bb.js", "server/dist/index.js"])
    write(join(packageDir, file), "package payload");
  write(
    join(
      preparedPrefix,
      "private-customizations",
      "skills",
      "example",
      "SKILL.md",
    ),
    "staged skill",
  );
  write(
    join(
      preparedPrefix,
      "private-customizations",
      "theme",
      "example",
      "theme.css",
    ),
    "staged theme",
  );
  write(join(dataDir, "skills", "unrelated", "SKILL.md"), "existing skill");
  write(tarball, "archive retained for recovery");
  mkdirSync(dirname(backup));
  const manifest = join(dataDir, "private-build-stage", "build.json");
  const build = { preparedPrefix, tarball, commit, version: "0.45.0" };
  write(manifest, JSON.stringify(build));
  return {
    dataDir,
    preparedPrefix,
    backup,
    failed,
    manifest,
    packageDir,
    build,
  };
}

function quote(value: string) {
  return `'${value.replaceAll("'", "''")}'`;
}

function run(script: string) {
  return execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      Buffer.from(`. ${quote(common)}; ${script}`, "utf16le").toString(
        "base64",
      ),
    ],
    { encoding: "utf8", timeout: 20_000, windowsHide: true, stdio: "pipe" },
  );
}

describe.skipIf(process.platform !== "win32")(
  "prepared Windows private update",
  { timeout: 45_000 },
  () => {
    it("hands off the installed package and staged assets, retaining the previous package for rollback", () => {
      const f = fixture();
      run(`
      $build = Get-Content -LiteralPath ${quote(f.manifest)} -Raw | ConvertFrom-Json
      $prepared = Get-BbPreparedPrefix ${quote(f.dataDir)} $build
      Switch-BbPreparedPrefix ${quote(f.dataDir)} $prepared ${quote(f.backup)}
      Copy-BbPreparedCustomizations (Join-Path ${quote(f.dataDir)} 'npm') ${quote(f.dataDir)}
    `);
      expect(readFileSync(join(f.dataDir, "npm", "identity"), "utf8")).toBe(
        "new package",
      );
      expect(readFileSync(join(f.backup, "identity"), "utf8")).toBe(
        "old package",
      );
      expect(existsSync(f.preparedPrefix)).toBe(false);
      expect(
        readFileSync(join(f.dataDir, "skills", "example", "SKILL.md"), "utf8"),
      ).toBe("staged skill");
      expect(
        readFileSync(join(f.dataDir, "theme", "example", "theme.css"), "utf8"),
      ).toBe("staged theme");
      expect(
        readFileSync(
          join(f.dataDir, "skills", "unrelated", "SKILL.md"),
          "utf8",
        ),
      ).toBe("existing skill");
      run(
        `Restore-BbPrefix ${quote(f.dataDir)} ${quote(f.backup)} ${quote(f.failed)}`,
      );
      expect(readFileSync(join(f.dataDir, "npm", "identity"), "utf8")).toBe(
        "old package",
      );
      expect(readFileSync(join(f.failed, "identity"), "utf8")).toBe(
        "new package",
      );
    });

    it("restores the old package if Windows refuses to move the prepared package", () => {
      const f = fixture();
      const output = run(`
      $lock = [IO.File]::Open(${quote(join(f.preparedPrefix, "identity"))}, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
      try {
        try { Switch-BbPreparedPrefix ${quote(f.dataDir)} ${quote(f.preparedPrefix)} ${quote(f.backup)}; throw 'Unexpected success' }
        catch { if ($_.Exception.Message -eq 'Unexpected success') { throw }; Write-Output $_.Exception.Message }
      } finally { $lock.Dispose() }
    `);
      expect(output).toMatch(/another process|being used|access.*denied/i);
      expect(readFileSync(join(f.dataDir, "npm", "identity"), "utf8")).toBe(
        "old package",
      );
      expect(readFileSync(join(f.preparedPrefix, "identity"), "utf8")).toBe(
        "new package",
      );
      expect(existsSync(f.backup)).toBe(false);
    });

    it.each(["unprepared", "wrong commit", "outside staging", "junction"])(
      "rejects %s before changing the live installation",
      (kind) => {
        const f = fixture();
        if (kind === "unprepared") {
          const { preparedPrefix, ...unprepared } = f.build;
          write(f.manifest, JSON.stringify(unprepared));
        } else if (kind === "wrong commit") {
          write(
            join(f.packageDir, "dist", "build-info.json"),
            JSON.stringify({ commit: "b".repeat(40), version: "0.45.0" }),
          );
        } else if (kind === "outside staging") {
          write(
            f.manifest,
            JSON.stringify({
              ...f.build,
              preparedPrefix: join(f.dataDir, "npm"),
            }),
          );
        } else {
          const linked = join(
            f.dataDir,
            "private-build-stage",
            "linked-prefix",
          );
          symlinkSync(f.preparedPrefix, linked, "junction");
          write(
            f.manifest,
            JSON.stringify({ ...f.build, preparedPrefix: linked }),
          );
        }
        expect(() =>
          run(`
      $build = Get-Content -LiteralPath ${quote(f.manifest)} -Raw | ConvertFrom-Json
      $prepared = Get-BbPreparedPrefix ${quote(f.dataDir)} $build
      Switch-BbPreparedPrefix ${quote(f.dataDir)} $prepared ${quote(f.backup)}
    `),
        ).toThrow(/prepared installation|does not match|inside|junction/);
        expect(readFileSync(join(f.dataDir, "npm", "identity"), "utf8")).toBe(
          "old package",
        );
        expect(existsSync(f.backup)).toBe(false);
      },
    );
  },
);
