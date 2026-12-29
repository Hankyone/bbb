import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces, type NetworkInterfaceInfo } from "node:os";

function ipv4Candidates(sdp: string, type: "host" | "srflx"): string[] {
  return sdp.split(/\r?\n/u).flatMap((line) => {
    if (!line.startsWith("a=candidate:")) return [];
    const fields = line.split(" ");
    const address = fields[4];
    return address !== undefined && isIPv4(address) && fields[7] === type
      ? [address]
      : [];
  });
}

export function offerMayBeFromHomeNetwork(
  offerSdp: string,
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  if (ipv4Candidates(offerSdp, "srflx").length === 0) return false;
  const subnets = new BlockList();
  for (const info of Object.values(interfaces).flatMap((list) => list ?? [])) {
    if (info.family !== "IPv4" || info.internal || info.cidr === null) continue;
    const prefix = Number(info.cidr.split("/")[1]);
    if (prefix < 32) subnets.addSubnet(info.address, prefix, "ipv4");
  }
  return ipv4Candidates(offerSdp, "host").some((address) =>
    subnets.check(address, "ipv4"),
  );
}

export function sharesPublicAddress(
  offerSdp: string,
  answerSdp: string,
): boolean {
  const own = new Set(ipv4Candidates(answerSdp, "srflx"));
  return ipv4Candidates(offerSdp, "srflx").some((address) => own.has(address));
}
