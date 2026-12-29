import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";

const execFileAsync = promisify(execFile);
const peerModule = new URL("../src/peer.ts", import.meta.url).href;

const script = `
const { createPeerConnection, retainDataChannel, shutdownDirectLinkRuntime } =
  await import(${JSON.stringify(peerModule)});
for (let index = 0; index < 20; index += 1) {
  const peer = await createPeerConnection("abandoned-" + index);
  retainDataChannel(peer.createDataChannel("probe"));
  peer.close();
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
await settle();
globalThis.gc();
await settle();
globalThis.gc();
await settle();
shutdownDirectLinkRuntime();
console.log("shut down");
`;

describe("retained data channels", () => {
  it("shuts the WebRTC runtime down after abandoned channels were garbage collected", async () => {
    const { stdout } = await execFileAsync(
      process.execPath,
      [
        "--expose-gc",
        "--conditions=source",
        "--import",
        "tsx",
        "--input-type=module",
        "-e",
        script,
      ],
      { cwd: fileURLToPath(new URL("..", import.meta.url)), timeout: 60_000 },
    );
    expect(stdout.trim()).toBe("shut down");
  }, 90_000);
});
