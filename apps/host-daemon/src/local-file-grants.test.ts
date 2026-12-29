import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  appendFile,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { get, request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  LOCAL_FILE_KEY_HEADER,
  LOCAL_FILE_PATH_PREFIX,
} from "@bb/host-daemon-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { grantLocalFile } from "./command-handlers/host-files.js";
import {
  startDesktopBrowserBroker,
  type DesktopBrowserBroker,
} from "./desktop-browser-broker.js";

const KEY = "app-secret";
const KEY_HASH = createHash("sha256").update(KEY).digest("hex");
const CONTENT = randomBytes(1024 * 1024);

describe("reading a file for the desktop app on this machine", () => {
  let directory: string;
  let rootPath: string;
  let filePath: string;
  let broker: DesktopBrowserBroker;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "bb-local-files-"));
    rootPath = join(directory, "root");
    filePath = join(rootPath, "clips", "clip.mp4");
    await mkdir(join(rootPath, "clips"), { recursive: true });
    await writeFile(filePath, CONTENT);
    broker = await startDesktopBrowserBroker({
      dataDir: join(directory, "data"),
      hostId: "host-1",
      serverUrl: "https://bb.example",
      onChanged: () => undefined,
    });
    broker.setConnected(true);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await broker.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function connectApp(): Promise<void> {
    const socket = new WebSocket(broker.descriptor.url, {
      headers: { authorization: `Bearer ${broker.descriptor.token}` },
    });
    socket.on("error", () => undefined);
    await once(socket, "open");
  }

  async function grant(path = filePath, knownRevisions: string[] = []) {
    return grantLocalFile(
      {
        type: "host.grant_local_file",
        path,
        rootPath,
        knownRevisions,
        keyHash: KEY_HASH,
      },
      broker,
      new AbortController().signal,
    );
  }

  async function ticketFor(path = filePath): Promise<string> {
    const { ticket } = await grant(path);
    if (ticket === null) throw new Error("Expected a ticket");
    return ticket;
  }

  function ask(
    ticket: string,
    overrides: Record<string, string | undefined> = {},
    method = "GET",
  ): Promise<IncomingMessage> {
    const headers = {
      authorization: `Bearer ${broker.descriptor.token}`,
      range: `bytes=0-${CONTENT.byteLength - 1}`,
      [LOCAL_FILE_KEY_HEADER]: KEY,
      ...overrides,
    };
    return new Promise((resolve, reject) => {
      httpRequest(
        {
          agent: false,
          headers: Object.fromEntries(
            Object.entries(headers).filter(([, value]) => value !== undefined),
          ),
          host: "127.0.0.1",
          method,
          path: `${LOCAL_FILE_PATH_PREFIX}${ticket}`,
          port: new URL(broker.descriptor.url).port,
        },
        resolve,
      )
        .on("error", reject)
        .end();
    });
  }

  async function body(response: IncomingMessage): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  async function expectRefused(response: IncomingMessage, status: number) {
    expect(response.statusCode).toBe(status);
    expect(await body(response)).toHaveLength(0);
  }

  it("serves exactly the approved file and range, once", async () => {
    await connectApp();
    const ticket = await ticketFor();
    const response = await ask(ticket, { range: "bytes=1000-600999" });
    expect(response.statusCode).toBe(200);
    expect((await body(response)).equals(CONTENT.subarray(1000, 601_000))).toBe(
      true,
    );
    await expectRefused(await ask(ticket), 404);
  });

  it.each([
    ["without the app's password", { authorization: undefined }, "GET"],
    ["with a wrong password", { authorization: "Bearer nope" }, "GET"],
    ["from a web page", { origin: "https://bb.example" }, "GET"],
    ["from a page without an origin", { origin: "null" }, "GET"],
    ["for another request", { [LOCAL_FILE_KEY_HEADER]: "other" }, "GET"],
    [
      "without the request's key",
      { [LOCAL_FILE_KEY_HEADER]: undefined },
      "GET",
    ],
    ["past the end", { range: `bytes=0-${CONTENT.byteLength}` }, "GET"],
    ["without a range", { range: undefined }, "GET"],
    ["as a write", {}, "POST"],
  ])("refuses a ticket %s", async (_name, overrides, method) => {
    await connectApp();
    await expectRefused(await ask(await ticketFor(), overrides, method), 404);
  });

  it("refuses made-up and expired tickets, and all of them once the server is gone", async () => {
    await connectApp();
    await expectRefused(await ask("0".repeat(64)), 404);
    await expectRefused(await ask("../../etc/passwd"), 404);

    const expired = await ticketFor();
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 10_001);
    await expectRefused(await ask(expired), 404);
    vi.restoreAllMocks();

    const revoked = await ticketFor();
    broker.setConnected(false);
    broker.setConnected(true);
    await expectRefused(await ask(revoked), 404);
  });

  it("only hands out tickets while the desktop app is connected, and none for a version it holds", async () => {
    await expect(grant()).rejects.toThrow("No desktop app");
    await connectApp();
    const { revision } = await grant();
    expect(await grant(filePath, [revision])).toMatchObject({
      revision,
      ticket: null,
    });
  });

  it("refuses paths and links that lead out of the approved folder", async () => {
    await connectApp();
    const outside = join(directory, "outside");
    await mkdir(outside);
    await writeFile(join(outside, "clip.mp4"), "secret");
    await symlink(outside, join(rootPath, "link"), "junction");
    for (const path of [
      join(rootPath, "link", "clip.mp4"),
      `${rootPath}/../outside/clip.mp4`,
    ]) {
      await expect(grant(path)).rejects.toMatchObject({ code: "invalid_path" });
    }
    await expect(grant("clips/clip.mp4")).rejects.toMatchObject({
      code: "invalid_path",
    });
    await expect(grant(join(rootPath, "clips"))).rejects.toThrow();
  });

  it.each([
    ["is overwritten", () => writeFile(filePath, Buffer.from(CONTENT).fill(1))],
    ["grows", () => appendFile(filePath, "x")],
    [
      "is replaced",
      async () => {
        await writeFile(`${filePath}.new`, CONTENT);
        await rename(`${filePath}.new`, filePath);
      },
    ],
    ["is deleted", () => rm(filePath)],
    [
      "sits in a folder swapped for a link to another inside the root",
      async () => {
        await rename(join(rootPath, "clips"), join(rootPath, "old"));
        await mkdir(join(rootPath, "decoy"));
        await writeFile(join(rootPath, "decoy", "clip.mp4"), CONTENT);
        await symlink(
          join(rootPath, "decoy"),
          join(rootPath, "clips"),
          "junction",
        );
      },
    ],
    [
      "sits in a folder swapped for a link out of the root",
      async () => {
        await rename(join(rootPath, "clips"), join(directory, "moved"));
        await symlink(
          join(directory, "moved"),
          join(rootPath, "clips"),
          "junction",
        );
      },
    ],
  ])(
    "sends nothing when the file %s after the check",
    async (_name, change) => {
      await connectApp();
      const ticket = await ticketFor();
      await change();
      await expectRefused(await ask(ticket), 409);
    },
  );

  it("breaks off when the file changes, or the server goes away, while it is being read", async () => {
    await connectApp();
    const large = join(rootPath, "large.bin");
    for (const interrupt of [
      () => appendFile(large, "x"),
      async () => broker.setConnected(false),
    ]) {
      await writeFile(large, Buffer.alloc(24 * 1024 * 1024));
      const ticket = await ticketFor(large);
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        get(
          {
            agent: false,
            headers: {
              authorization: `Bearer ${broker.descriptor.token}`,
              range: `bytes=0-${24 * 1024 * 1024 - 1}`,
              [LOCAL_FILE_KEY_HEADER]: KEY,
            },
            host: "127.0.0.1",
            path: `${LOCAL_FILE_PATH_PREFIX}${ticket}`,
            port: new URL(broker.descriptor.url).port,
          },
          resolve,
        ).on("error", reject);
      });
      expect(response.statusCode).toBe(200);
      await interrupt();
      await expect(body(response)).rejects.toThrow();
    }
  });
});
