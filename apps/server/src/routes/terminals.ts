import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@bb/server-contract";
import type { Hono } from "hono";
import { ApiError } from "../errors.js";
import { callHostRetryableOnlineRpc } from "../services/hosts/online-rpc.js";
import type { AppDeps } from "../types.js";

const TERMINAL_USAGE_TIMEOUT_MS = 20_000;

export function registerTerminalRoutes(app: Hono, deps: AppDeps): void {
  const { get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });
  const routes = publicApiRoutes.terminals;

  get(routes.list, async (context, query) => {
    const sessions = await deps.terminalSessions.listTerminals({ query });
    return context.json({ sessions });
  });

  get(routes.usage, async (context, query) => {
    const terminalIdsByHost = new Map<string, string[]>();
    for (const session of await deps.terminalSessions.listTerminals({
      query,
    })) {
      if (session.status !== "running") continue;
      const ids = terminalIdsByHost.get(session.hostId);
      if (ids === undefined)
        terminalIdsByHost.set(session.hostId, [session.id]);
      else ids.push(session.id);
    }
    const perHost = await Promise.all(
      [...terminalIdsByHost].map(async ([hostId, terminalIds]) => {
        try {
          const result = await callHostRetryableOnlineRpc(deps, {
            hostId,
            command: { type: "terminal.resource_usage", terminalIds },
            signal: context.req.raw.signal,
            timeoutMs: TERMINAL_USAGE_TIMEOUT_MS,
          });
          return result.terminals;
        } catch (error) {
          deps.logger.warn(
            { error, hostId },
            "Failed to read terminal resource usage",
          );
          return [];
        }
      }),
    );
    return context.json({ terminals: perHost.flat() });
  });

  post(routes.create, async (context, payload) => {
    const session = await deps.terminalSessions.createTerminal({ payload });
    return context.json(session, 201);
  });

  get(routes.get, async (context) => {
    const session = await deps.terminalSessions.getTerminal({
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  patch(routes.update, async (context, payload) => {
    const session = await deps.terminalSessions.renameTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.restart, async (context) => {
    const session = await deps.terminalSessions.restartTerminal({
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session, 201);
  });

  post(routes.close, async (context, payload) => {
    const session = await deps.terminalSessions.closeTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.input, async (context, payload) => {
    const session = await deps.terminalSessions.sendTerminalInput({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  post(routes.resize, async (context, payload) => {
    const session = await deps.terminalSessions.resizeTerminal({
      payload,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(session);
  });

  get(routes.output, async (context, query) => {
    const output = await deps.terminalSessions.readTerminalOutput({
      query,
      terminalId: context.req.param("terminalId"),
    });
    return context.json(output);
  });
}
