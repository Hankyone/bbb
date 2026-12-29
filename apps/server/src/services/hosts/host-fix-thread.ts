import { getProject } from "@bb/db";
import {
  HOST_PLATFORM_LABELS,
  PERSONAL_PROJECT_ID,
  type Host,
  type ThreadCreateOrigin,
} from "@bb/domain";
import { HOST_DAEMON_PROTOCOL_VERSION } from "@bb/host-daemon-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { requireNonDestroyedHostWithStatus } from "../lib/entity-lookup.js";
import { readPrivateBuildSource } from "../system/private-build.js";
import { createThreadFromRequest } from "../threads/thread-create.js";

const HOST_FEATURE_DESCRIPTIONS: Record<
  Host["unavailableFeatures"][number]["feature"],
  string
> = {
  "direct-link": "the direct link (peer-to-peer WebRTC connection to bb)",
};

function describeHostProblems(host: Host): string[] {
  const problems: string[] = [];
  const rejected = host.lastRejectedProtocolVersion;
  if (host.status === "disconnected" && rejected !== null) {
    problems.push(
      rejected < HOST_DAEMON_PROTOCOL_VERSION
        ? `Its daemon update did not finish. It last connected with daemon protocol ${rejected}; this server runs ${HOST_DAEMON_PROTOCOL_VERSION}. ${
            host.lastUpdateFailure === null
              ? "It has not reported why, so it may have crashed while updating or gone offline."
              : `It reported: ${host.lastUpdateFailure}`
          }`
        : `Its daemon is newer than this server (daemon protocol ${rejected}, server ${HOST_DAEMON_PROTOCOL_VERSION}), so the server needs updating before it can connect.`,
    );
  }
  if (host.status === "connected") {
    for (const unavailable of host.unavailableFeatures) {
      problems.push(
        `It is running without ${HOST_FEATURE_DESCRIPTIONS[unavailable.feature]}: ${unavailable.reason}`,
      );
    }
  }
  return problems;
}

function hostFixPrompt(args: {
  host: Host;
  problems: string[];
  inBbSource: boolean;
}): string {
  const { host, problems } = args;
  const platform =
    host.platform === null ? null : HOST_PLATFORM_LABELS[host.platform];
  const lastSeen =
    host.lastSeenAt === null
      ? "never"
      : new Date(host.lastSeenAt).toISOString();
  return [
    `The bb machine "${host.name}" (id ${host.id}${platform === null ? "" : `, ${platform}`}) needs fixing. bb detected:`,
    ...problems.map((problem) => `- ${problem}`),
    `It is ${host.status}; last seen ${lastSeen}.`,
    "",
    "Find the cause and fix it so the machine works fully again:",
    `- \`bb machine show ${host.id}\` has its current state, and \`bb guide machines\` explains daemon updates, logs, and retries.`,
    "- If the machine is connected, run commands on it through a machine terminal (`bb guide terminals`).",
    args.inBbSource
      ? "- If the package this server gives machines is at fault, fix it in this checkout, with a test, and commit."
      : "- If the package this server gives machines is at fault, explain what bb needs to change.",
    `- You are done when \`bb machine show ${host.id}\` reports it connected with \`lastUpdateFailure: null\` and \`unavailableFeatures: []\`.`,
    "",
    "Ask me before restarting the bb server, installing a build, or anything else that would stop running threads.",
  ].join("\n");
}

function fixThreadProject(deps: AppDeps): {
  projectId: string;
  inBbSource: boolean;
} {
  const source = readPrivateBuildSource(deps.config.dataDir);
  const project =
    source === null ? null : getProject(deps.db, source.projectId);
  return project !== null && project.deletedAt === null
    ? { projectId: project.id, inBbSource: true }
    : { projectId: PERSONAL_PROJECT_ID, inBbSource: false };
}

export async function startHostFixThread(
  deps: AppDeps,
  args: { hostId: string; origin: ThreadCreateOrigin; createdByUserId: string },
) {
  const host = requireNonDestroyedHostWithStatus(deps, args.hostId);
  const problems = describeHostProblems(host);
  if (problems.length === 0) {
    throw new ApiError(
      409,
      "host_has_no_problem",
      "bb has not detected a problem on this machine",
    );
  }
  const { projectId, inBbSource } = fixThreadProject(deps);
  return createThreadFromRequest(deps, {
    projectId,
    origin: args.origin,
    createdByUserId: args.createdByUserId,
    title: `Fix ${host.name}`,
    input: [
      {
        type: "text",
        text: hostFixPrompt({ host, problems, inBbSource }),
        mentions: [],
      },
    ],
    environment: { type: "project-default" },
    startedOnBehalfOf: null,
    originKind: null,
  });
}
