import { createHash } from "node:crypto";
import {
  createServer,
  type IncomingHttpHeaders,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import {
  LOCAL_FILE_GRANT_CONTENT_TYPE,
  LOCAL_FILE_READER_HEADER,
  parseLocalFileReader,
} from "@bb/server-contract";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DirectLinkClient,
  shutdownDirectLinkRuntime,
  startDirectLinkProxy,
  type DirectLinkProxy,
  type OpenLocalFileArgs,
} from "../src/index.js";

const FILE = "/api/v1/hosts/host_mac/files/Users/me/clip.mp4";
const TICKET = "c".repeat(64);

describe("files that live on this machine", () => {
  const seen: Array<{ url: string; headers: IncomingHttpHeaders }> = [];
  const opened: OpenLocalFileArgs[] = [];
  const closers: Array<() => Promise<void> | void> = [];
  let answer: (request: IncomingMessage, response: ServerResponse) => void;
  let open: (args: OpenLocalFileArgs) => Promise<Readable>;
  let machine: string | null;
  let bridge: DirectLinkProxy;

  const viaServer = (response: ServerResponse) =>
    response
      .writeHead(200, { "content-type": "video/mp4", etag: '"file-1"' })
      .end("from the server");
  const grant = (response: ServerResponse, body: unknown) =>
    response
      .writeHead(200, { "content-type": LOCAL_FILE_GRANT_CONTENT_TYPE })
      .end(typeof body === "string" ? body : JSON.stringify(body));
  const validGrant = {
    ticket: TICKET,
    status: 206,
    headers: [
      ["content-type", "video/mp4"],
      ["etag", '"file-1"'],
      ["cache-control", "private, no-cache"],
      ["content-range", "bytes 4-8/20"],
      ["content-security-policy", "sandbox allow-scripts"],
    ],
    offset: 4,
    length: 5,
  };

  beforeEach(async () => {
    seen.length = 0;
    opened.length = 0;
    machine = "host_mac";
    answer = (request, response) =>
      request.headers[LOCAL_FILE_READER_HEADER] === undefined
        ? viaServer(response)
        : grant(response, validGrant);
    open = async () => Readable.from([Buffer.from("local")]);
    const server = createServer((request, response) => {
      seen.push({ url: request.url ?? "", headers: request.headers });
      answer(request, response);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", () => resolve()),
    );
    closers.push(() => {
      server.closeAllConnections();
      server.close();
    });
    const relayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const relayHeaders = async () => ({ cookie: "session=ok" });
    const log = { warn: () => {} };
    const client = new DirectLinkClient({
      relayUrl,
      label: "test-mac",
      appOrigin: null,
      relayHeaders,
      log,
    });
    closers.push(() => client.stop());
    bridge = await startDirectLinkProxy({
      client,
      relayUrl,
      relayHeaders,
      accessKey: { pathPrefix: "/secret" },
      allowedOrigin: null,
      migrateRelaySocket: () => false,
      localFiles: () =>
        machine === null
          ? null
          : {
              hostId: machine,
              open: (args) => {
                opened.push(args);
                return open(args);
              },
            },
      log,
    });
    closers.push(() => bridge.close());
  });

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });
  afterAll(() => shutdownDirectLinkRuntime());

  const read = (path = FILE, init: RequestInit = {}) =>
    fetch(`${bridge.url}${path}`, init);

  it("reads them here with the server's own status and headers", async () => {
    const response = await read(FILE, { headers: { range: "bytes=4-8" } });
    expect(response.status).toBe(206);
    expect(await response.text()).toBe("local");
    expect(Object.fromEntries(response.headers)).toMatchObject({
      "content-type": "video/mp4",
      "content-length": "5",
      "content-range": "bytes 4-8/20",
      "content-security-policy": "sandbox allow-scripts",
      "cache-control": "private, no-cache",
      etag: '"file-1"',
    });
    expect(opened).toMatchObject([{ ticket: TICKET, offset: 4, length: 5 }]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.headers).toMatchObject({
      cookie: "session=ok",
      range: "bytes=4-8",
    });
    expect(
      parseLocalFileReader(String(seen[0]!.headers[LOCAL_FILE_READER_HEADER])),
    ).toEqual({
      hostId: "host_mac",
      keyHash: createHash("sha256").update(opened[0]!.key).digest("hex"),
    });
  });

  it.each([
    [
      "the machine refuses",
      () => {
        open = async () => {
          throw new Error("409");
        };
      },
    ],
    [
      "the permission makes no sense",
      () => {
        answer = (request, response) =>
          request.headers[LOCAL_FILE_READER_HEADER] === undefined
            ? viaServer(response)
            : grant(response, { ...validGrant, ticket: "../../etc/passwd" });
      },
    ],
    [
      "the permission is cut off",
      () => {
        answer = (request, response) =>
          request.headers[LOCAL_FILE_READER_HEADER] === undefined
            ? viaServer(response)
            : grant(response, '{"ticket":');
      },
    ],
  ])("asks the server for the file when %s", async (_name, arrange) => {
    arrange();
    const response = await read();
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("from the server");
    expect(seen).toHaveLength(2);
    expect(seen[1]!.headers[LOCAL_FILE_READER_HEADER]).toBeUndefined();
  });

  it("passes on whatever else the server answers, asking once", async () => {
    for (const status of [200, 304, 403, 404]) {
      seen.length = 0;
      answer = (_request, response) =>
        response.writeHead(status, { etag: '"file-1"' }).end();
      const response = await read();
      expect(response.status).toBe(status);
      expect(response.headers.get("etag")).toBe('"file-1"');
      expect(seen).toHaveLength(1);
    }
    expect(opened).toHaveLength(0);
  });

  it("asks only for plain reads of files, and never for a page that claims to be the app", async () => {
    await read(FILE, { method: "HEAD" });
    await read("/api/v1/threads");
    machine = null;
    await read(FILE, {
      headers: { [LOCAL_FILE_READER_HEADER]: `host_mac ${"a".repeat(64)}` },
    });
    expect(seen).toHaveLength(3);
    for (const request of seen) {
      expect(request.headers[LOCAL_FILE_READER_HEADER]).toBeUndefined();
    }
  });

  it("stops reading here when the app stops listening", async () => {
    const source = new Readable({ read() {} });
    source.push("local");
    open = async () => source;
    answer = (_request, response) =>
      grant(response, { ...validGrant, length: 5_000 });
    const abort = new AbortController();
    const response = await read(FILE, { signal: abort.signal });
    expect(response.status).toBe(206);
    abort.abort();
    await expect
      .poll(() => opened[0]!.signal.aborted, { timeout: 2_000 })
      .toBe(true);
  });
});
