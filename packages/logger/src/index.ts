import {
  closeSync,
  fstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import pino from "pino";
import type { Logger } from "pino";
import { loadLoggerConfig } from "@bb/config/logger";

export type { Logger };

const ROTATED_LOG_FILE_COUNT = 5;
const MAX_LOG_FILE_BYTES = 10 * 1024 * 1024;
const MAX_PENDING_STDOUT_BYTES = 4 * 1024 * 1024;

interface CreateLoggerOptions {
  component: string;
  base?: Record<string, unknown>;
  dataDir?: string;
}

function sanitizeComponentName(component: string): string {
  const trimmed = component.trim();
  if (!trimmed) {
    throw new Error("Logger component is required");
  }

  return trimmed.replace(/[^a-zA-Z0-9._-]+/gu, "-");
}

function stdoutIsPlainFile(): boolean {
  try {
    return fstatSync(1).isFile();
  } catch {
    return false;
  }
}

interface NumberedLogFile {
  createdAtMs: number;
  modifiedAtMs: number;
  number: number;
  path: string;
}

function listNumberedLogFiles(
  logDir: string,
  component: string,
): NumberedLogFile[] {
  const prefix = `${component}.`;
  return readdirSync(logDir)
    .filter(
      (entry) =>
        entry.startsWith(prefix) &&
        /^\d+\.log$/u.test(entry.slice(prefix.length)),
    )
    .map((entry) => {
      const path = join(logDir, entry);
      const stats = statSync(path);
      return {
        createdAtMs: stats.birthtimeMs,
        modifiedAtMs: stats.mtimeMs,
        number: Number.parseInt(entry.slice(prefix.length), 10),
        path,
      };
    });
}

function pruneRotatedLogFiles(logDir: string, component: string): void {
  const rotatedFiles = listNumberedLogFiles(logDir, component).sort(
    (left, right) => right.modifiedAtMs - left.modifiedAtMs,
  );
  for (const { path } of rotatedFiles.slice(ROTATED_LOG_FILE_COUNT)) {
    rmSync(path, { force: true });
  }
}

interface LogLineWriter {
  write(line: string): void;
}

function createRotatingLogFile(
  logDir: string,
  component: string,
): LogLineWriter {
  let fd: number | null = null;
  let number = 1;
  let size = 0;
  let rotateAtMs = 0;

  const open = (): number => {
    const opened = openSync(join(logDir, `${component}.${number}.log`), "a");
    fd = opened;
    size = fstatSync(opened).size;
    rotateAtMs = new Date().setHours(24, 0, 0, 0);
    return opened;
  };

  const rotate = (): number => {
    if (fd !== null) {
      closeSync(fd);
      fd = null;
    }
    pruneRotatedLogFiles(logDir, component);
    number += 1;
    return open();
  };

  pruneRotatedLogFiles(logDir, component);
  const latest = listNumberedLogFiles(logDir, component).sort(
    (left, right) => right.number - left.number,
  )[0];
  if (latest !== undefined) {
    const startOfToday = new Date().setHours(0, 0, 0, 0);
    number =
      latest.createdAtMs >= startOfToday ? latest.number : latest.number + 1;
  }
  open();

  return {
    write(line) {
      try {
        const target =
          fd === null || size >= MAX_LOG_FILE_BYTES || Date.now() >= rotateAtMs
            ? rotate()
            : fd;
        size += writeSync(target, line);
      } catch {
        process.stderr.write(line);
      }
    },
  };
}

function createPrettyStdout(): LogLineWriter {
  const { prettyFactory }: typeof import("pino-pretty") = createRequire(
    import.meta.url,
  )("pino-pretty");
  const format = prettyFactory({
    ignore: "pid,hostname,component",
    messageFormat: "[{component}] {msg}",
    singleLine: true,
    translateTime: "SYS:HH:MM:ss",
  });
  const stdout = pino.destination({
    dest: 1,
    maxLength: MAX_PENDING_STDOUT_BYTES,
    sync: false,
  });
  return {
    write(line) {
      stdout.write(format(line));
    },
  };
}

export function createLogger(options: CreateLoggerOptions): Logger {
  const component = sanitizeComponentName(options.component);
  const loggerConfig = loadLoggerConfig({ dataDir: options.dataDir });
  const dataDir = loggerConfig.BB_DATA_DIR;
  const logDir = join(dataDir, "logs");
  mkdirSync(logDir, { recursive: true });
  const loggerOptions = {
    level: loggerConfig.BB_LOG_LEVEL,
    base: {
      component,
      ...(options.base ?? {}),
    },
    serializers: {
      err: pino.stdSerializers.errWithCause,
      error: pino.stdSerializers.errWithCause,
    },
  } satisfies pino.LoggerOptions;

  const file = createRotatingLogFile(logDir, component);
  if (process.env.VITEST || stdoutIsPlainFile()) {
    return pino(loggerOptions, file);
  }
  const stdout = createPrettyStdout();
  return pino(loggerOptions, {
    write(line) {
      file.write(line);
      stdout.write(line);
    },
  });
}
