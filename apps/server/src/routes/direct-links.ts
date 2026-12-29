import {
  DIRECT_LINK_INGRESS_HEADER,
  DirectLinkCapacityError,
  DirectLinkUnavailableError,
  type DirectLinkPeerAuth,
  type DirectLinkServer,
} from "@bb/direct-link";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import { listHostsByConnectMachineIds } from "@bb/db";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import type { AppDeps } from "../types.js";
import {
  getRequestAccess,
  type RequestAccessReader,
} from "../request-access.js";
import type { RequestHeaderReader } from "../request-context.js";

function relayedAccessAuth(
  context: RequestAccessReader,
): DirectLinkPeerAuth | null {
  const access = getRequestAccess(context);
  if (access.kind === "owner" && access.via === "connect") {
    return { kind: "session", machineId: null };
  }
  if (access.kind === "machine" && access.via === "connect") {
    return { kind: "machine", machineId: access.connectMachineId };
  }
  return null;
}

function relayedPeerAuth(
  context: RequestHeaderReader & RequestAccessReader,
): DirectLinkPeerAuth {
  const auth = relayedAccessAuth(context);
  if (
    auth === null ||
    context.req.header(DIRECT_LINK_INGRESS_HEADER) !== undefined
  ) {
    throw new ApiError(
      403,
      "direct_link_requires_relay",
      "Direct links are set up through the bb connect relay",
    );
  }
  return auth;
}

export function registerDirectLinkRoutes(
  app: Hono,
  deps: Pick<AppDeps, "db">,
  directLinks: DirectLinkServer,
): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (message) =>
      new ApiError(400, "invalid_request", message),
  });
  const routes = publicApiRoutes.server;

  get(routes.directLinks, (context) => {
    const links = directLinks.list();
    const machineIds = links.flatMap((link) =>
      link.machineId === null ? [] : [link.machineId],
    );
    const hostNames = new Map(
      listHostsByConnectMachineIds(deps.db, machineIds).flatMap((host) =>
        host.connectMachineId === null
          ? []
          : [[host.connectMachineId, host.name] as const],
      ),
    );
    return context.json({
      links: links.map((link) => ({
        ...link,
        label:
          (link.machineId === null
            ? undefined
            : hostNames.get(link.machineId)) ?? link.label,
      })),
    });
  });

  post(routes.createDirectLink, async (context, payload) => {
    const auth = relayedPeerAuth(context);
    try {
      return context.json(
        await directLinks.accept({
          ...payload,
          appOrigin: auth.kind === "session" ? payload.appOrigin : null,
          auth,
        }),
      );
    } catch (error) {
      if (error instanceof DirectLinkCapacityError) {
        throw new ApiError(503, "direct_link_capacity", error.message);
      }
      if (error instanceof DirectLinkUnavailableError) {
        throw new ApiError(501, "direct_link_unavailable", error.message);
      }
      throw new ApiError(
        400,
        "direct_link_offer_rejected",
        error instanceof Error ? error.message : String(error),
      );
    }
  });

  post(routes.renewDirectLink, (context) => {
    const result = directLinks.renew(
      context.req.param("id"),
      relayedPeerAuth(context),
    );
    if (result === "unknown") {
      throw new ApiError(404, "direct_link_not_found", "Direct link not found");
    }
    if (result === "forbidden") {
      throw new ApiError(
        403,
        "direct_link_forbidden",
        "This direct link belongs to a different identity",
      );
    }
    return context.json({ renewed: true as const });
  });
}
