import type { NetworkInterfaceInfo } from "node:os";
import type { PeerConnection } from "node-datachannel";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DirectLinkServer } from "../src/index.js";

const { interfaces } = vi.hoisted(() => ({
  interfaces: {} as NodeJS.Dict<NetworkInterfaceInfo[]>,
}));
vi.mock("node:os", async (original) => ({
  ...(await original<typeof import("node:os")>()),
  networkInterfaces: () => interfaces,
}));

const HOME = "203.0.113.7";

function ipv4(address: string, prefix: number): NetworkInterfaceInfo {
  return {
    address,
    cidr: `${address}/${prefix}`,
    family: "IPv4",
    internal: false,
    mac: "00:00:00:00:00:00",
    netmask: "",
  };
}

function sdp(hosts: string[], publicAddress: string | null): string {
  return [
    "v=0",
    ...hosts.map(
      (address, index) =>
        `a=candidate:${index} 1 UDP 2114977791 ${address} 5000 typ host`,
    ),
    ...(publicAddress === null
      ? []
      : [
          `a=candidate:9 1 UDP 1678768127 ${publicAddress} 5000 typ srflx raddr 0.0.0.0 rport 0`,
        ]),
    "",
  ].join("\r\n");
}

async function packetSizesFor(offer: string): Promise<{
  tried: (number | undefined)[];
  open: number;
  listed: number;
}> {
  interfaces.wifi = [ipv4("192.168.1.98", 24)];
  interfaces.tailscale = [ipv4("100.64.0.1", 32)];
  const tried: (number | undefined)[] = [];
  let open = 0;
  const server = new DirectLinkServer({
    getLoopbackBaseUrl: () => "http://127.0.0.1:1",
    tunnelMarker: { header: "x-marker", value: "test" },
    log: { warn: () => {} },
    createPeer: (_name, options) => {
      tried.push(options.mtu);
      open += 1;
      return {
        onStateChange: () => {},
        onDataChannel: () => {},
        onGatheringStateChange: () => {},
        setRemoteDescription: () => {},
        gatheringState: () => "complete",
        localDescription: () => ({
          type: "answer",
          sdp: sdp(["192.168.1.98", "100.64.0.1"], HOME),
        }),
        close: () => {
          open -= 1;
        },
      } as unknown as PeerConnection;
    },
  });
  await server.accept({
    sdp: offer,
    label: "Mac",
    appOrigin: null,
    auth: { kind: "session", machineId: null },
  });
  const result = { tried, open, listed: server.list().length };
  server.stop();
  return result;
}

describe("packet size for a direct link", () => {
  afterEach(() => {
    for (const name of Object.keys(interfaces)) delete interfaces[name];
  });

  it("uses small packets for a client in the same home", async () => {
    const result = await packetSizesFor(
      sdp(["192.168.1.243", "100.64.0.2"], HOME),
    );
    expect(result).toEqual({ tried: [750], open: 1, listed: 1 });
  });

  it("keeps full packets for a client elsewhere whose private address looks local", async () => {
    const result = await packetSizesFor(sdp(["192.168.1.50"], "198.51.100.4"));
    expect(result).toEqual({ tried: [750, undefined], open: 1, listed: 1 });
  });

  it("keeps full packets for a client that is only near through a VPN", async () => {
    const result = await packetSizesFor(sdp(["10.0.0.5", "100.64.0.2"], HOME));
    expect(result).toEqual({ tried: [undefined], open: 1, listed: 1 });
  });

  it("keeps full packets when the client could not learn its public address", async () => {
    const result = await packetSizesFor(sdp(["192.168.1.243"], null));
    expect(result).toEqual({ tried: [undefined], open: 1, listed: 1 });
  });
});
