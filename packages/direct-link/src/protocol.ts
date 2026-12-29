import { publicApiRoutes } from "@bb/server-contract";

export {
  directLinkListResponseSchema,
  directLinkOfferRequestSchema,
  directLinkOfferResponseSchema,
  type DirectLinkListResponse,
  type DirectLinkOfferRequest,
  type DirectLinkOfferResponse,
  type DirectLinkPath,
  type DirectLinkPeerSummary,
} from "@bb/server-contract";

const API_PREFIX = "/api/v1";

export const DIRECT_LINK_OFFERS_PATH = `${API_PREFIX}${publicApiRoutes.server.createDirectLink.path}`;

export function directLinkRenewPath(peerId: string): string {
  return `${API_PREFIX}${publicApiRoutes.server.renewDirectLink.path.replace(
    ":id",
    encodeURIComponent(peerId),
  )}`;
}

export const DIRECT_LINK_ICE_SERVERS = [
  "stun:stun.cloudflare.com:3478",
  "stun:stun.l.google.com:19302",
];

export const DIRECT_LINK_LEASE_MS = 5 * 60_000;
export const DIRECT_LINK_RENEW_INTERVAL_MS = 60_000;
