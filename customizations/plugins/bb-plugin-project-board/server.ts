import { type BbPluginApi } from "@get-bb/plugin-sdk";
import {
  PROJECT_ICON_ROUTE,
  projectIconResponse,
  projectIconSrc,
} from "@bb-private/project-icon/projectIconDelivery";
import { z } from "zod";
import {
  gitStateSchema,
  prioritySchema,
  projectBoardHostContract,
  projectBoardRpcContract,
  type GitState,
  type Machine,
  type ProjectGit,
  type ProjectLocation,
  type ProjectPriority,
  type RemovalPlan,
  type RemovalStatus,
  type SyncStep,
} from "./lib/contract";
import { subjectFromStat } from "./lib/commitMessage";
import { migrateFavorites } from "./lib/favorites";
import { migrateHiddenProjects } from "./lib/hidden";
import { emptyGitState } from "./lib/inspect";
import { sortCards } from "./lib/sort";
import { needsSync, remoteLabel } from "./lib/sync";

const DEFAULT_MODEL = "openai/gpt-6-luna";
const INSPECT_TTL_MS = 8_000;
const FETCH_MAX_AGE_MS = 5 * 60 * 1000;
const ICON_TTL_MS = 15 * 60 * 1000;
const HOST_CALL_TIMEOUT_MS = 15_000;
const INSPECT_TIMEOUT_MS = 60_000;
const PUSH_TIMEOUT_MS = 45_000;
const BACKUP_TIMEOUT_MS = 45_000;
const TRASH_TIMEOUT_MS = 10 * 60 * 1000;
const ARCHIVE_PAGE_SIZE = 200;
const LEGACY_ICON_PREFIX = "project-icon:";

const STORAGE_MIGRATIONS = [
  "CREATE TABLE git_states (location TEXT PRIMARY KEY, checked_at INTEGER NOT NULL, state TEXT NOT NULL)",
  "CREATE TABLE project_icons (location TEXT PRIMARY KEY, fetched_at INTEGER NOT NULL, data_uri TEXT)",
];

const legacyIconSchema = z.object({
  at: z.number(),
  dataUri: z.string().nullable(),
});
const gitRowSchema = z.object({
  location: z.string(),
  checked_at: z.number(),
  state: z.string(),
});
const iconRowSchema = z.object({
  fetched_at: z.number(),
  data_uri: z.string().nullable(),
});

interface Placement {
  hostId: string;
  hostName: string;
  path: string;
  connected: boolean;
}

type ProjectRow = Awaited<
  ReturnType<BbPluginApi["sdk"]["projects"]["list"]>
>[number];

interface PlacedProject {
  project: ProjectRow;
  locations: Placement[];
}

interface SyncResult {
  ok: boolean;
  steps: SyncStep[];
  error: string | null;
}

type HostRow = Awaited<ReturnType<BbPluginApi["sdk"]["hosts"]["list"]>>[number];

function toMachine(host: HostRow): Machine {
  return {
    hostId: host.id,
    name: host.name,
    platform: host.platform,
    connected: host.status === "connected",
  };
}

const TRASHABLE: ReadonlySet<RemovalStatus> = new Set([
  "backed-up",
  "not-backed-up",
  "missing",
]);

function locationKey(location: { hostId: string; path: string }): string {
  return `${location.hostId}:${location.path}`;
}

function parseLocationKey(key: string): { hostId: string; path: string } {
  const separator = key.indexOf(":");
  return { hostId: key.slice(0, separator), path: key.slice(separator + 1) };
}

function comparablePath(value: string): string {
  const slashed = value.replace(/\\/g, "/").replace(/\/+$/, "");
  return /^[a-z]:/i.test(slashed) || slashed.startsWith("/Users/")
    ? slashed.toLowerCase()
    : slashed;
}

function pathContains(parent: string, child: string): boolean {
  const outer = comparablePath(parent);
  const inner = comparablePath(child);
  return inner === outer || inner.startsWith(`${outer}/`);
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function firstLine(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return detail.split("\n", 1)[0] ?? detail;
}

function cleanCommitMessage(raw: string): string {
  const line =
    raw
      .replace(/^```[\s\S]*?```/g, "")
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part.length > 0 && !part.startsWith("#")) ??
    "Update project files";
  return line.replace(/^["'`]+|["'`]+$/g, "").slice(0, 72);
}

async function writeCommitMessage(
  apiKey: string,
  model: string,
  { stat, diff }: { stat: string | null; diff: string | null },
): Promise<string> {
  const prompt = [
    "Write one conventional-commit subject for this git diff.",
    "No quotes, no body, no explanation, 72 characters max.",
    "",
    stat ?? "(no stat)",
    "",
    (diff ?? "").slice(0, 8000) || "(no diff text)",
  ].join("\n");
  const response = await fetch(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 40,
        reasoning: { enabled: false },
        messages: [
          { role: "system", content: "You write short git commit subjects." },
          { role: "user", content: prompt },
        ],
      }),
    },
  );
  const payload = (await response.json()) as {
    error?: { message?: string };
    choices?: Array<{ message?: { content?: string } }>;
  };
  if (!response.ok) {
    throw new Error(payload.error?.message || `OpenRouter ${response.status}`);
  }
  return cleanCommitMessage(payload.choices?.[0]?.message?.content ?? "");
}

export default async function plugin(bb: BbPluginApi) {
  await migrateFavorites(bb);
  await migrateHiddenProjects(bb);
  const settings = bb.settings.define({
    openrouterApiKey: {
      type: "string",
      label: "OpenRouter API key (optional, writes commit messages)",
      secret: true,
    },
    openrouterModel: {
      type: "string",
      label: "OpenRouter model",
      default: DEFAULT_MODEL,
    },
  });

  const hostClient = bb.hosts.experimental_client({
    contract: projectBoardHostContract,
  });
  const db = bb.storage.database();
  bb.storage.migrate(db, STORAGE_MIGRATIONS);
  const saveIcon = (key: string, at: number, dataUri: string | null) =>
    db
      .prepare(
        "INSERT INTO project_icons (location, fetched_at, data_uri) VALUES (?, ?, ?) ON CONFLICT(location) DO UPDATE SET fetched_at = excluded.fetched_at, data_uri = excluded.data_uri",
      )
      .run(key, at, dataUri);
  for (const key of await bb.storage.kv.list(LEGACY_ICON_PREFIX)) {
    const legacy = legacyIconSchema.safeParse(await bb.storage.kv.get(key));
    if (legacy.success)
      saveIcon(
        key.slice(LEGACY_ICON_PREFIX.length),
        legacy.data.at,
        legacy.data.dataUri,
      );
    await bb.storage.kv.delete(key);
  }

  const gitCache = new Map<string, { at: number; state: GitState }>();
  for (const raw of db
    .prepare("SELECT location, checked_at, state FROM git_states")
    .all()) {
    const row = gitRowSchema.parse(raw);
    const state = gitStateSchema.safeParse(JSON.parse(row.state));
    if (state.success)
      gitCache.set(row.location, { at: row.checked_at, state: state.data });
  }
  const reportCheckoutStates = () => {
    if (typeof bb.hosts.internal_DO_NOT_USE_setCheckoutStates !== "function")
      return;
    bb.hosts.internal_DO_NOT_USE_setCheckoutStates(
      [...gitCache].flatMap(([key, { state }]) =>
        state.git === "ok"
          ? [
              {
                ...parseLocationKey(key),
                ahead: state.ahead,
                behind: state.behind,
                dirty: state.dirty,
              },
            ]
          : [],
      ),
    );
  };
  reportCheckoutStates();
  const rememberState = (key: string, state: GitState) => {
    const at = Date.now();
    gitCache.set(key, { at, state });
    db.prepare(
      "INSERT INTO git_states (location, checked_at, state) VALUES (?, ?, ?) ON CONFLICT(location) DO UPDATE SET checked_at = excluded.checked_at, state = excluded.state",
    ).run(key, at, JSON.stringify(state));
    reportCheckoutStates();
  };
  const expireState = (location: Placement) => {
    const key = locationKey(location);
    const hit = gitCache.get(key);
    if (hit) gitCache.set(key, { ...hit, at: 0 });
  };
  const forgetLocation = (location: Placement) => {
    const key = locationKey(location);
    gitCache.delete(key);
    db.prepare("DELETE FROM git_states WHERE location = ?").run(key);
    db.prepare("DELETE FROM project_icons WHERE location = ?").run(key);
    reportCheckoutStates();
  };

  const fetchDue = new Set<string>();
  const inspectInflight = new Map<string, Promise<GitState>>();
  const startInspections = (
    locations: readonly Placement[],
    fresh: boolean,
  ) => {
    const due = new Map<string, Map<string, number>>();
    for (const location of locations) {
      const key = locationKey(location);
      const hit = gitCache.get(key);
      if (inspectInflight.has(key)) continue;
      if (!fresh && hit && Date.now() - hit.at < INSPECT_TTL_MS) continue;
      const repos = due.get(location.hostId) ?? new Map<string, number>();
      repos.set(location.path, fetchDue.has(key) ? 0 : FETCH_MAX_AGE_MS);
      due.set(location.hostId, repos);
      fetchDue.delete(key);
    }
    for (const [hostId, repos] of due) {
      const batch = hostClient
        .call(
          "inspectMany",
          {
            repos: [...repos].map(([path, maxFetchAgeMs]) => ({
              path,
              maxFetchAgeMs,
            })),
          },
          { hostId, timeoutMs: INSPECT_TIMEOUT_MS },
        )
        .then(
          ({ results }) =>
            new Map(results.map((result) => [result.path, result])),
        );
      for (const path of repos.keys()) {
        const key = locationKey({ hostId, path });
        const work = batch
          .then((results) => {
            const result = results.get(path);
            if (!result) throw new Error("The machine skipped this project");
            if ("error" in result) throw new Error(result.error);
            rememberState(key, result.state);
            return result.state;
          })
          .finally(() => inspectInflight.delete(key));
        inspectInflight.set(key, work);
      }
    }
  };
  const inspected = (location: Placement): Promise<GitState> => {
    const key = locationKey(location);
    const pending = inspectInflight.get(key);
    if (pending) return pending;
    const hit = gitCache.get(key);
    return hit
      ? Promise.resolve(hit.state)
      : Promise.reject(new Error("The project was not inspected"));
  };

  const cachedLocation = (location: Placement): ProjectLocation => ({
    ...(gitCache.get(locationKey(location))?.state ??
      emptyGitState("unknown")),
    hostId: location.hostId,
    hostName: location.hostName,
    path: location.path,
    offline: !location.connected,
  });

  const liveLocation = async (
    projectName: string,
    location: Placement,
  ): Promise<ProjectLocation> => {
    if (!location.connected) return cachedLocation(location);
    try {
      return {
        ...cachedLocation(location),
        ...(await inspected(location)),
      };
    } catch (error) {
      bb.log.warn(
        `project board could not inspect ${projectName} on ${location.hostName}: ${firstLine(error)}`,
      );
      return { ...cachedLocation(location), offline: true };
    }
  };

  const placedProjects = new Map<string, PlacedProject>();
  let machines: Machine[] = [];
  const placeProjects = async (): Promise<PlacedProject[]> => {
    const projects = await bb.sdk.projects.list({ includePersonal: true });
    const hosts = projects.some((project) => project.sources.length)
      ? await bb.sdk.hosts.list()
      : [];
    machines = hosts.map(toMachine);
    const hostsById = new Map(hosts.map((host) => [host.id, host]));
    const placed = projects.map((project) => ({
      project,
      locations: [...project.sources]
        .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
        .map((source) => {
          const host = hostsById.get(source.hostId);
          return {
            hostId: source.hostId,
            hostName: host?.name ?? "Removed machine",
            path: source.path,
            connected: host?.status === "connected",
          };
        }),
    }));
    placedProjects.clear();
    for (const row of placed) placedProjects.set(row.project.id, row);
    return placed;
  };

  const listCards = async () => {
    const [values, placed] = await Promise.all([
      settings.get(),
      placeProjects(),
    ]);
    const cards = placed.map((row) => ({
      id: row.project.id,
      locations: row.locations.map(cachedLocation),
      name: row.project.name,
      kind: row.project.kind,
      remote: row.project.gitRemoteUrl,
      priority: prioritySchema.parse(row.project.priority),
      hidden: row.project.hidden,
    }));
    return {
      cards: sortCards(cards),
      machines,
    };
  };

  const refreshProjects = async ({
    fetch,
  }: {
    fetch: boolean;
  }): Promise<{ projects: ProjectGit[]; machines: Machine[] }> => {
    const placed = await placeProjects();
    const connected = placed.flatMap((row) =>
      row.locations.filter((location) => location.connected),
    );
    if (fetch)
      for (const location of connected) fetchDue.add(locationKey(location));
    startInspections(connected, fetch);
    return {
      machines,
      projects: await Promise.all(
        placed.map(async (row) => ({
          id: row.project.id,
          locations: await Promise.all(
            row.locations.map((location) =>
              liveLocation(row.project.name, location),
            ),
          ),
        })),
      ),
    };
  };

  const iconInflight = new Map<string, Promise<string | null>>();
  const refreshIcon = (location: Placement): Promise<string | null> => {
    const key = locationKey(location);
    const pending = iconInflight.get(key);
    if (pending) return pending;
    const work = hostClient
      .call(
        "icon",
        { path: location.path },
        { hostId: location.hostId, timeoutMs: HOST_CALL_TIMEOUT_MS },
      )
      .then(({ dataUri }) => {
        saveIcon(key, Date.now(), dataUri);
        return dataUri;
      })
      .finally(() => iconInflight.delete(key));
    iconInflight.set(key, work);
    return work;
  };

  const iconFor = async (projectId: string): Promise<string | null> => {
    if (!placedProjects.has(projectId)) await placeProjects();
    const location = placedProjects.get(projectId)?.locations[0];
    if (!location) return null;
    const cached = iconRowSchema
      .optional()
      .parse(
        db
          .prepare(
            "SELECT fetched_at, data_uri FROM project_icons WHERE location = ?",
          )
          .get(locationKey(location)),
      );
    const stale = !cached || Date.now() - cached.fetched_at >= ICON_TTL_MS;
    if (!location.connected || !stale) return cached?.data_uri ?? null;
    if (cached) {
      refreshIcon(location).catch((error) =>
        bb.log.warn(`project icon refresh failed: ${firstLine(error)}`),
      );
      return cached.data_uri;
    }
    return refreshIcon(location).catch(() => null);
  };

  bb.http.route("GET", PROJECT_ICON_ROUTE, async (context) => {
    const projectId = context.req.query("projectId");
    return projectIconResponse(
      projectId ? await iconFor(projectId) : null,
      context.req.query("v"),
    );
  });

  const inspectNow = async (
    location: Placement,
    fetch: boolean,
  ): Promise<GitState> => {
    const { results } = await hostClient.call(
      "inspectMany",
      {
        repos: [
          { path: location.path, maxFetchAgeMs: fetch ? 0 : FETCH_MAX_AGE_MS },
        ],
      },
      { hostId: location.hostId, timeoutMs: INSPECT_TIMEOUT_MS },
    );
    const result = results[0];
    if (!result) throw new Error("The machine skipped this project");
    if ("error" in result) throw new Error(result.error);
    rememberState(locationKey(location), result.state);
    return result.state;
  };

  const commitOn = async (location: Placement): Promise<string> => {
    const values = await settings.get();
    const apiKey = values.openrouterApiKey || process.env.OPENROUTER_API_KEY;
    const callOptions = {
      hostId: location.hostId,
      timeoutMs: HOST_CALL_TIMEOUT_MS,
    };
    const staged = await hostClient.call(
      "stageAll",
      { path: location.path },
      callOptions,
    );
    const message = apiKey
      ? await writeCommitMessage(
          apiKey,
          values.openrouterModel || DEFAULT_MODEL,
          staged,
        )
      : subjectFromStat(staged.stat);
    await hostClient.call(
      "commit",
      { path: location.path, message },
      callOptions,
    );
    return message;
  };

  const syncLocation = async (
    row: PlacedProject,
    location: Placement,
    merge: boolean,
  ): Promise<{ steps: SyncStep[]; error: string | null }> => {
    const steps: SyncStep[] = [];
    const hostName = location.hostName;
    const remote = remoteLabel(row.project.gitRemoteUrl);
    const step = (action: SyncStep["action"], message: string | null = null) =>
      steps.push({ hostName, action, message });
    const run = (method: "pull" | "push", merging = false) =>
      method === "pull"
        ? hostClient.call(
            "pull",
            { path: location.path, merge: merging },
            { hostId: location.hostId, timeoutMs: PUSH_TIMEOUT_MS },
          )
        : hostClient.call(
            "push",
            { path: location.path },
            { hostId: location.hostId, timeoutMs: PUSH_TIMEOUT_MS },
          );
    try {
      if (!location.connected) throw new Error("the machine is offline");
      let state = await inspectNow(location, true);
      if (state.git === "not-git") throw new Error("not a Git repository");
      if (state.git === "missing") throw new Error("the folder is missing");
      if (state.behind > 0 && state.ahead === 0) {
        try {
          await run("pull");
          step("pull");
        } catch (error) {
          if (!merge || state.dirty === 0) throw error;
        }
      }
      if (state.dirty > 0) step("commit", await commitOn(location));
      if (steps.length > 0) state = await inspectNow(location, false);
      if (state.ahead > 0 && state.behind > 0) {
        if (!merge)
          throw new Error(
            `both this machine and ${remote} have new commits; merge them from its cell`,
          );
        await run("pull", true);
        step("merge");
        state = await inspectNow(location, false);
      }
      if (
        !state.upstream &&
        state.remote &&
        state.branch &&
        state.branch !== "detached"
      ) {
        await run("push");
        step("publish");
      } else if (state.upstream && state.ahead > 0) {
        await run("push");
        step("push");
      }
      return { steps, error: null };
    } catch (error) {
      return { steps, error: `${hostName}: ${firstLine(error)}` };
    } finally {
      expireState(location);
      if (steps.some((done) => done.action === "push" || done.action === "publish"))
        for (const other of row.locations)
          if (other !== location) {
            fetchDue.add(locationKey(other));
            expireState(other);
          }
    }
  };

  const sync = async ({
    projectId,
    hostId,
    merge,
  }: {
    projectId: string;
    hostId?: string;
    merge: boolean;
  }): Promise<SyncResult> => {
    const row = (await placeProjects()).find(
      (candidate) => candidate.project.id === projectId,
    );
    if (!row)
      return { ok: false, steps: [], error: `Project ${projectId} was not found` };
    const targets = hostId
      ? row.locations.filter((location) => location.hostId === hostId)
      : row.locations.filter((location) => location.connected);
    if (targets.length === 0)
      return {
        ok: false,
        steps: [],
        error: hostId
          ? "The project is not on that machine"
          : "No machine holding this project is online",
      };
    const steps: SyncStep[] = [];
    const errors = new Map<Placement, string>();
    const pass = async (locations: readonly Placement[]) => {
      for (const location of locations) {
        const result = await syncLocation(row, location, merge);
        steps.push(...result.steps);
        if (result.error) errors.set(location, result.error);
      }
    };
    await pass(targets);
    if (
      !hostId &&
      steps.some((done) => done.action === "push" || done.action === "publish")
    )
      await pass(targets.filter((location) => !errors.has(location)));
    return {
      ok: errors.size === 0,
      steps,
      error: errors.size > 0 ? [...errors.values()].join("; ") : null,
    };
  };

  const syncAll = async ({
    hostId,
  }: {
    hostId?: string;
  }): Promise<{ results: (SyncResult & { projectId: string; name: string })[] }> => {
    const listing = await listCards();
    const fresh = await refreshProjects({ fetch: true });
    const states = new Map(fresh.projects.map((row) => [row.id, row.locations]));
    const results = [];
    for (const card of listing.cards) {
      if (card.hidden) continue;
      const locations = states.get(card.id) ?? card.locations;
      if (
        !locations.some(
          (location) =>
            (!hostId || location.hostId === hostId) && needsSync(location),
        )
      )
        continue;
      results.push({
        projectId: card.id,
        name: card.name,
        ...(await sync(
          hostId
            ? { projectId: card.id, hostId, merge: false }
            : { projectId: card.id, merge: false },
        )),
      });
    }
    return { results };
  };

  const removalPlan = async (projectId: string): Promise<RemovalPlan> => {
    const placed = await placeProjects();
    const row = placed.find((candidate) => candidate.project.id === projectId);
    if (!row) throw new Error(`Project ${projectId} was not found`);
    if (row.project.kind === "personal")
      throw new Error("Personal cannot be deleted");
    const locations = await Promise.all(
      row.locations.map(async (location) => {
        const entry = (status: RemovalStatus, detail: string) => ({
          hostId: location.hostId,
          hostName: location.hostName,
          path: location.path,
          status,
          detail,
        });
        const neighbours = placed
          .filter(
            (other) =>
              other.project.id !== projectId &&
              other.locations.some(
                (place) =>
                  place.hostId === location.hostId &&
                  pathContains(location.path, place.path),
              ),
          )
          .map((other) => other.project.name);
        if (neighbours.length > 0)
          return entry("protected", `Also holds ${neighbours.join(", ")}`);
        if (!location.connected) return entry("offline", "Machine is offline");
        let backup;
        try {
          backup = await hostClient.call(
            "backupState",
            { path: location.path },
            { hostId: location.hostId, timeoutMs: BACKUP_TIMEOUT_MS },
          );
        } catch (error) {
          return entry("offline", firstLine(error));
        }
        if (backup.protectedPath)
          return entry("protected", "Home or top-level folder");
        if (!backup.exists) return entry("missing", "Folder is already gone");
        if (!backup.git)
          return entry(
            "not-backed-up",
            "Not a Git repository, so the Trash holds the only copy",
          );
        if (!backup.remote)
          return entry(
            "not-backed-up",
            "No Git remote, so the Trash holds the only copy",
          );
        const unsaved = [
          backup.dirty > 0 ? plural(backup.dirty, "uncommitted file") : null,
          backup.unpushed > 0
            ? plural(backup.unpushed, "unpushed commit")
            : null,
          backup.stashes > 0 ? plural(backup.stashes, "stash") : null,
        ].filter((part) => part !== null);
        return unsaved.length > 0
          ? entry("unsaved-work", unsaved.join(", "))
          : entry("backed-up", "Everything is on the remote");
      }),
    );
    return {
      locations,
      canTrash: locations.every((location) =>
        TRASHABLE.has(location.status),
      ),
    };
  };

  const remove = async ({
    projectId,
  }: {
    projectId: string;
  }): Promise<{ ok: boolean; error: string | null }> => {
    const row = (await placeProjects()).find(
      (candidate) => candidate.project.id === projectId,
    );
    if (!row) return { ok: false, error: `Project ${projectId} was not found` };
    if (row.project.kind === "personal")
      return { ok: false, error: "Personal cannot be deleted" };
    const plan = await removalPlan(projectId);
    const blocking = plan.locations.find(
      (location) => !TRASHABLE.has(location.status),
    );
    if (blocking)
      return { ok: false, error: `${blocking.hostName}: ${blocking.detail}` };
    for (const location of plan.locations) {
      if (location.status === "missing") continue;
      try {
        await hostClient.call(
          "trash",
          { path: location.path },
          { hostId: location.hostId, timeoutMs: TRASH_TIMEOUT_MS },
        );
      } catch (error) {
        return {
          ok: false,
          error: `Could not move ${location.path} on ${location.hostName} to the Trash: ${firstLine(error)}`,
        };
      }
    }
    await bb.sdk.projects.delete({ projectId });
    for (const location of row.locations) forgetLocation(location);
    placedProjects.delete(projectId);
    return { ok: true, error: null };
  };

  const archive = async ({ projectId }: { projectId: string }) => {
    const project = await bb.sdk.projects.get({ projectId });
    if (project.kind === "personal")
      throw new Error("Personal cannot be archived");
    const archived = new Set<string>();
    while (true) {
      const page = await bb.sdk.threads.list({
        projectId,
        archived: false,
        includeHidden: true,
        limit: ARCHIVE_PAGE_SIZE,
      });
      const pending = page.filter((thread) => !archived.has(thread.id));
      if (pending.length === 0) break;
      for (const thread of pending) {
        if (archived.has(thread.id)) continue;
        const result = await bb.sdk.threads.archive({ threadId: thread.id });
        archived.add(thread.id);
        for (const id of result.archivedThreadIds) archived.add(id);
      }
    }
    await bb.sdk.projects.update({ projectId, hidden: true });
    return { archivedThreads: archived.size, hidden: true as const };
  };

  const handlers = {
    list: () => listCards(),
    refresh: (input: { fetch: boolean }) => refreshProjects(input),
    icons: async ({ projectIds }: { projectIds: string[] }) => ({
      icons: await Promise.all(
        projectIds.map(async (projectId) => ({
          projectId,
          src: projectIconSrc(
            bb.pluginId,
            projectId,
            await iconFor(projectId),
          ),
          unavailable: false,
        })),
      ),
    }),
    async setPriority({
      projectId,
      priority,
    }: {
      projectId: string;
      priority: ProjectPriority;
    }) {
      const project = await bb.sdk.projects.update({
        projectId,
        priority,
        hidden: false,
      });
      return {
        priority: prioritySchema.parse(project.priority),
        hidden: project.hidden,
      };
    },
    async setHidden({
      projectId,
      hidden,
    }: {
      projectId: string;
      hidden: boolean;
    }) {
      const project = await bb.sdk.projects.update({ projectId, hidden });
      return { hidden: project.hidden };
    },
    async recentThreads({ projectId }: { projectId: string }) {
      const threads = await bb.sdk.threads.list({
        projectId,
        sort: "recent",
        limit: 5,
      });
      return {
        threads: threads.map((thread) => ({
          id: thread.id,
          title:
            thread.title?.trim() ||
            thread.titleFallback?.trim() ||
            "Untitled thread",
          updatedAt: thread.updatedAt,
          archived: thread.archivedAt !== null,
        })),
      };
    },
    sync,
    removalPlan: ({ projectId }: { projectId: string }) =>
      removalPlan(projectId),
    remove,
    archive,
  };
  bb.rpc.register(projectBoardRpcContract, handlers);

  bb.cli.register({
    name: "project-board",
    summary:
      "Manage new-thread projects: visibility, favorites, machines, sync, archiving, and deletion",
    commands: [
      {
        name: "list",
        summary: "List projects with Git state on every machine",
        usage: "bb project-board list",
      },
      {
        name: "priority",
        summary: "Set a priority and show the project",
        usage: "bb project-board priority <project-id> <0|1|2>",
      },
      {
        name: "hide",
        summary: "Hide a project from the board and the project picker",
        usage: "bb project-board hide <project-id>",
      },
      {
        name: "show",
        summary: "Restore a hidden project with its saved priority",
        usage: "bb project-board show <project-id>",
      },
      {
        name: "recent",
        summary: "List the five most recent threads",
        usage: "bb project-board recent <project-id>",
      },
      {
        name: "sync",
        summary:
          "Bring a project up to date on one machine or all of them: pull, commit, merge with --merge, then push",
        usage: "bb project-board sync <project-id> [machine-id] [--merge]",
      },
      {
        name: "sync-all",
        summary:
          "Sync every visible project that needs it, on one machine or all of them, skipping diverged copies",
        usage: "bb project-board sync-all [machine-id]",
      },
      {
        name: "removal",
        summary: "Check every machine's folder before deleting a project",
        usage: "bb project-board removal <project-id>",
      },
      {
        name: "archive",
        summary:
          "Archive every thread in the project and hide it from New thread, deleting nothing",
        usage: "bb project-board archive <project-id>",
      },
      {
        name: "delete",
        summary:
          "Move the project's folders to the Trash on every machine, then permanently delete the project and all its threads",
        usage: "bb project-board delete <project-id>",
      },
    ],
    async run(rawArgv) {
      const merge = rawArgv.includes("--merge");
      const argv = rawArgv.filter((arg) => arg !== "--merge");
      const [command, projectId, value] = argv;
      let result;
      if (merge && command !== "sync") {
        result = null;
      } else if (command === "list" && argv.length === 1) {
        const [listing, fresh] = await Promise.all([
          handlers.list(),
          handlers.refresh({ fetch: false }),
        ]);
        const states = new Map(fresh.projects.map((row) => [row.id, row]));
        result = {
          ...listing,
          cards: listing.cards.map((card) => ({
            ...card,
            ...states.get(card.id),
          })),
        };
      } else if (command === "priority" && argv.length === 3) {
        const input = projectBoardRpcContract.setPriority.input.parse({
          projectId,
          priority: Number(z.enum(["0", "1", "2"]).parse(value)),
        });
        result = await handlers.setPriority(input);
      } else if (
        (command === "hide" || command === "show") &&
        argv.length === 2
      ) {
        const input = projectBoardRpcContract.setHidden.input.parse({
          projectId,
          hidden: command === "hide",
        });
        result = await handlers.setHidden(input);
      } else if (
        command === "sync" &&
        (argv.length === 2 || argv.length === 3)
      ) {
        result = await handlers.sync(
          projectBoardRpcContract.sync.input.parse({
            projectId,
            merge,
            ...(value === undefined ? {} : { hostId: value }),
          }),
        );
      } else if (command === "sync-all" && argv.length <= 2) {
        const synced = await syncAll(
          projectId === undefined ? {} : { hostId: projectId },
        );
        result = {
          ok: synced.results.every((entry) => entry.ok),
          ...synced,
        };
      } else if (
        (command === "recent" ||
          command === "removal" ||
          command === "archive" ||
          command === "delete") &&
        argv.length === 2
      ) {
        const input = projectBoardRpcContract.recentThreads.input.parse({
          projectId,
        });
        result =
          command === "recent"
            ? await handlers.recentThreads(input)
            : command === "removal"
              ? await handlers.removalPlan(input)
              : command === "archive"
                ? await handlers.archive(input)
                : await handlers.remove(input);
      } else {
        result = null;
      }
      if (result === null)
        return {
          exitCode: 1,
          stderr:
            "Usage: bb project-board list | priority <project-id> <0|1|2> | hide|show|recent|archive|removal|delete <project-id> | sync <project-id> [machine-id] [--merge] | sync-all [machine-id]",
        };
      return {
        exitCode: "ok" in result && !result.ok ? 1 : 0,
        stdout: JSON.stringify(result, null, 2),
      };
    },
  });

  bb.log.info("project-board ready");
}
