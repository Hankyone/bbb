import { claudeRoutingSchema, type ClaudeRouting, type UsageRow, type UsageSnapshot, type UsageWindow } from "../lib/contract";
import { shortWindowLabel, windowPeriod } from "../lib/windowLabels";
import { providerIconHtml } from "./providerIcons";

export const USAGE_TOGGLE_EVENT = "bb-usage-popover-toggle";
export const USAGE_SNAPSHOT_EVENT = "bb-usage-snapshot";
export const USAGE_ROUTING_EVENT = "bb-usage-routing";

const POLL_MS = 400;
const HOVER_REFRESH_MS = 60_000;

function resetMs(value: string | null): number | null {
  if (!value) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function formatReset(ms: number): string {
  const minutes = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  if (minutes < 1) return "<1m";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

function resetTitle(ms: number): string {
  const minutes = Math.max(0, Math.round((ms - Date.now()) / 60_000));
  if (minutes < 1) return "Resets now";
  if (minutes < 60) return `Resets in ${minutes} minute${minutes === 1 ? "" : "s"}`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Resets in ${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `Resets in ${days} day${days === 1 ? "" : "s"}`;
}

function formatFetched(fetchedAt: number | null): string {
  if (fetchedAt === null || fetchedAt <= 0) return "Not updated yet";
  const minutes = Math.max(0, Math.round((Date.now() - fetchedAt) / 60_000));
  if (minutes < 1) return "Updated just now";
  if (minutes < 60) return `Updated ${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `Updated ${hours}h ago`;
  return `Updated ${Math.round(hours / 24)}d ago`;
}

function formatFetchedShort(fetchedAt: number | null): string {
  if (fetchedAt === null || fetchedAt <= 0) return "never";
  const minutes = Math.max(0, Math.round((Date.now() - fetchedAt) / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function lastUpdatedAt(snapshot: UsageSnapshot): number | null {
  const times = snapshot.rows
    .map((row) => row.fetchedAt)
    .filter((value): value is number => typeof value === "number" && value > 0);
  if (times.length === 0) return snapshot.fetchedAt > 0 ? snapshot.fetchedAt : null;
  return Math.max(...times);
}

function nextReset(windows: UsageWindow[]): number | null {
  const times = windows.map((window) => resetMs(window.resetsAt)).filter((value): value is number => value !== null && value > Date.now());
  return times.length ? Math.min(...times) : null;
}

function shortName(row: UsageRow): string {
  if (row.providerId === "cursor-ide") return "Cursor";
  if (row.providerId === "claude-code") return row.account?.label ? `Claude · ${row.account.label}` : "Claude";
  return row.label;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function windowLine(window: UsageWindow, siblingLabels: readonly string[]): string {
  const percent = window.usedPercent === null ? null : Math.max(0, Math.min(100, 100 - window.usedPercent));
  const label = shortWindowLabel(window.label, siblingLabels);
  const reset = resetMs(window.resetsAt);
  const title = [window.label, percent === null ? "Quota unavailable" : `${Math.round(percent)}% remaining`, reset !== null && reset > Date.now() ? resetTitle(reset) : null].filter(Boolean).join(" · ");
  return `<div class="usage-window" title="${escapeHtml(title)}">
    <span class="usage-k">${escapeHtml(label)}</span>
    ${percent === null ? '<span class="usage-unavailable">Quota unavailable</span>' : `<div class="usage-track" role="meter" aria-label="${escapeHtml(label)} remaining" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}"><span style="width:${percent}%"></span></div><strong>${Math.round(percent)}%</strong>`}
  </div>`;
}

function emptyLabel(row: UsageRow): string {
  switch (row.status) {
    case "no_subscription": return "No subscription";
    case "unauthenticated": return "Sign in to check usage";
    case "expired": return "Session expired · sign in again";
    case "not_installed": return "Provider unavailable";
    case "error": return "Could not refresh usage";
    case "ok": return "Quota unavailable";
  }
}

function rowMark(row: UsageRow): string {
  if (row.refreshing) {
    return `<span class="usage-updating" title="Updating…" aria-label="Updating"></span>`;
  }
  if (row.stale) {
    return `<span class="usage-badge usage-badge-warn" title="${escapeHtml(row.message ?? "Stale")}">stale</span>`;
  }
  return "";
}

function claudeResetTimes(row: UsageRow): string {
  if (row.providerId !== "claude-code" || row.status !== "ok" || row.stale) return "";
  const session = row.windows.find((window) => windowPeriod(window.label) === "5h");
  const weekly = row.windows.find((window) => window.label.toLowerCase() === "weekly limit")
    ?? row.windows.find((window) => windowPeriod(window.label) === "wk");
  const times = [["5h", session], ["Weekly", weekly]] as const;
  return `<div class="usage-reset-times">${times.map(([label, window]) => {
    const ms = resetMs(window?.resetsAt ?? null);
    const value = ms !== null && ms > Date.now()
      ? `<span class="usage-reset-countdown" title="${escapeHtml(new Date(ms).toLocaleString())}">Resets in ${escapeHtml(formatReset(ms))}</span>`
      : '<span class="usage-reset-unavailable">Not available</span>';
    return `<span class="usage-reset-name">${label}</span>${value}`;
  }).join("")}</div>`;
}

function rowHtml(row: UsageRow): string {
  const title = [row.refreshing ? "Updating…" : formatFetched(row.fetchedAt), row.planLabel, row.source, row.message]
    .filter(Boolean)
    .join(" · ");
  const soonest = row.stale || row.status !== "ok" || row.providerId === "claude-code" ? null : nextReset(row.windows);
  const reset = soonest === null
    ? ""
    : `<span class="usage-eta" title="${escapeHtml(resetTitle(soonest))}">Resets in ${escapeHtml(formatReset(soonest))}</span>`;
  const siblingLabels = row.windows.map((window) => window.label);
  const body = row.status === "ok" && row.windows.length
    ? row.windows.map((window) => windowLine(window, siblingLabels)).join("")
    : `<div class="usage-empty">${escapeHtml(row.refreshing ? "Updating…" : emptyLabel(row))}</div>`;
  return `<article class="usage-card" data-refreshing="${row.refreshing ? "true" : "false"}" data-status="${escapeHtml(row.status)}" title="${escapeHtml(title)}">
    <div class="usage-card-head">
      ${providerIconHtml(row.providerId)}
      <strong>${escapeHtml(shortName(row))}</strong>
      ${rowMark(row)}
      ${reset}
    </div>
    ${body}
    ${claudeResetTimes(row)}
    ${row.stale ? `<div class="usage-empty">${escapeHtml(formatFetched(row.fetchedAt))}</div>` : ""}
  </article>`;
}

function snapshotBusy(snapshot: UsageSnapshot | null): boolean {
  return snapshot !== null && (snapshot.refreshing || snapshot.rows.some((row) => row.refreshing));
}

function findUsageButton(): HTMLElement | null {
  return document.querySelector<HTMLElement>('button[aria-label="Usage"]');
}

function place(host: HTMLElement): void {
  const button = findUsageButton();
  const rect = button?.getBoundingClientRect();
  const width = 280;
  const left = rect ? Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)) : 12;
  const bottom = rect ? Math.max(12, window.innerHeight - rect.top + 8) : 56;
  host.style.left = `${left}px`;
  host.style.bottom = `${bottom}px`;
}

export function mountUsagePopover({
  pluginId,
  signal,
}: {
  pluginId: string;
  signal: AbortSignal;
}): () => void {
  const host = document.createElement("div");
  host.className = "usage-popover";
  host.hidden = true;
  document.body.appendChild(host);

  let open = false;
  let error: string | null = null;
  let snapshot: UsageSnapshot | null = null;
  let pollTimer: number | null = null;
  let refreshInFlight = false;
  let lastHoverRefreshAt = 0;
  let ageTimer: number | null = null;
  let routing: ClaudeRouting = { state: "unknown", primaryAccountLabel: null, accountLabel: null, lastUsedAt: null };
  let routingInFlight = false;
  const decoratedButtons = new Map<HTMLElement, { title: string | null; description: string | null }>();
  const decoratedPaths = new Map<Element, string | null>();

  const paintRouting = () => {
    const button = findUsageButton();
    const path = button?.querySelector('svg[data-icon="Zap"] path');
    if (!button || !path) return;
    const fill = routing.state === "backup" ? "currentColor" : "none";
    const description = routing.state === "unknown"
      ? "Usage · Claude routing unavailable"
      : `Usage · Latest Claude request used ${routing.state === "backup" ? "backup" : "primary"} account${routing.accountLabel ? `: ${routing.accountLabel}` : ""}. The first Claude card is your main account.`;
    if (path.getAttribute("fill") === fill && button.getAttribute("title") === description) return;
    if (!decoratedButtons.has(button)) decoratedButtons.set(button, {
      title: button.getAttribute("title"), description: button.getAttribute("aria-description"),
    });
    if (!decoratedPaths.has(path)) decoratedPaths.set(path, path.getAttribute("fill"));
    path.setAttribute("fill", fill);
    button.dataset.claudeRouting = routing.state;
    button.setAttribute("title", description);
    button.setAttribute("aria-description", description);
  };

  const loadRouting = async () => {
    if (routingInFlight || signal.aborted) return;
    routingInFlight = true;
    try {
      const response = await fetch(`/api/v1/plugins/${pluginId}/rpc/claudeRouting`, {
        method: "POST", headers: { Accept: "application/json", "content-type": "application/json" },
        body: "{}", signal,
      });
      const envelope: unknown = await response.json();
      const parsed = claudeRoutingSchema.safeParse(
        envelope && typeof envelope === "object" && "result" in envelope ? envelope.result : null,
      );
      if (!response.ok || !parsed.success) throw new Error("Routing unavailable");
      routing = parsed.data;
    } catch {
      routing = { state: "unknown", primaryAccountLabel: null, accountLabel: null, lastUsedAt: null };
    } finally {
      routingInFlight = false;
      if (!signal.aborted) paintRouting();
    }
  };

  const paint = () => {
    host.hidden = !open;
    if (!open) return;
    place(host);
    const busy = snapshotBusy(snapshot);
    if (!snapshot) {
      host.innerHTML = `<div class="usage-popover-chrome">
        <div class="usage-section-head"><strong>Usage</strong></div>
        <div class="${error ? "usage-error" : "usage-loading"}">${error ? escapeHtml(error) : "Loading…"}</div>
      </div>`;
      return;
    }
    const updated = lastUpdatedAt(snapshot);
    const updatedLabel = busy ? "Refreshing…" : `Updated ${formatFetchedShort(updated)}`;
    const updatedTitle = updated === null ? "No successful update yet" : `Last updated ${new Date(updated).toLocaleString()}`;
    host.innerHTML = `<div class="usage-popover-chrome">
      <div class="usage-section-head">
        <strong>Usage</strong>
        <span class="usage-legend">Remaining</span>
        <span class="usage-updated" title="${escapeHtml(updatedTitle)}">${escapeHtml(updatedLabel)}</span>
        <button class="usage-refresh" type="button" data-usage-refresh data-loading="${busy ? "true" : "false"}" aria-label="${busy ? "Refreshing usage" : "Refresh usage"}" title="${error ?? (busy ? "Refreshing…" : "Refresh usage")}"><span class="usage-refresh-icon" aria-hidden="true">↻</span></button>
      </div>
      ${error ? `<div class="usage-error">${escapeHtml(error)}</div>` : ""}
      ${snapshot.rows.length > 0 ? `<div class="usage-grid">${snapshot.rows.map(rowHtml).join("")}</div>` : `<div class="usage-empty">${busy ? "Checking which services you use…" : "Sign in to an agent such as Claude Code or Codex to see its usage here."}</div>`}
    </div>`;
  };

  const stopPoll = () => {
    if (pollTimer === null) return;
    window.clearInterval(pollTimer);
    pollTimer = null;
  };

  const load = async (refresh = false) => {
    if (refresh) {
      if (refreshInFlight) return;
      refreshInFlight = true;
    }
    try {
      const response = await fetch(`/api/v1/plugins/${pluginId}/rpc/${refresh ? "refresh" : "snapshot"}`, {
        method: "POST",
        headers: { Accept: "application/json", "content-type": "application/json" },
        body: "{}",
      });
      const payload = (await response.json()) as {
        ok?: boolean;
        result?: UsageSnapshot;
        error?: { message?: string } | string;
      };
      if (!response.ok || payload.ok === false || !payload.result) {
        const detail = typeof payload.error === "string" ? payload.error : payload.error?.message;
        throw new Error(detail || "Could not load usage");
      }
      snapshot = payload.result;
      error = null;
    } catch (next) {
      error = next instanceof Error ? next.message : String(next);
    } finally {
      if (refresh) refreshInFlight = false;
    }
    paint();
    if (open && snapshotBusy(snapshot)) startPoll();
    else stopPoll();
  };

  const startPoll = () => {
    if (pollTimer !== null) return;
    pollTimer = window.setInterval(() => {
      if (!open) {
        stopPoll();
        return;
      }
      void load(false);
    }, POLL_MS);
  };

  const setOpen = (next: boolean) => {
    open = next;
    paint();
    if (open) {
      void load(false).then(() => {
        if (open) maybeRefreshOnHover();
      });
      if (ageTimer === null) {
        ageTimer = window.setInterval(() => {
          if (open && snapshot && !snapshotBusy(snapshot)) paint();
        }, 30_000);
      }
    } else {
      stopPoll();
      if (ageTimer !== null) {
        window.clearInterval(ageTimer);
        ageTimer = null;
      }
    }
  };

  const maybeRefreshOnHover = () => {
    if (refreshInFlight) return;
    if (snapshot !== null && snapshot.refreshing) return;
    const now = Date.now();
    if (now - lastHoverRefreshAt < HOVER_REFRESH_MS) return;
    if (snapshot !== null && snapshot.fetchedAt > 0 && now - snapshot.fetchedAt < HOVER_REFRESH_MS && !snapshot.rows.some((row) => row.stale)) return;
    lastHoverRefreshAt = now;
    void load(true);
  };

  const onHover = (event: PointerEvent) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const button = target.closest('button[aria-label="Usage"]');
    if (!button || (event.relatedTarget instanceof Node && button.contains(event.relatedTarget))) return;
    maybeRefreshOnHover();
  };

  const onToggle = () => setOpen(!open);
  const onRouting = (event: Event) => {
    const parsed = claudeRoutingSchema.safeParse((event as CustomEvent<unknown>).detail);
    if (!parsed.success) return;
    routing = parsed.data;
    paintRouting();
  };
  const onSnapshot = (event: Event) => {
    const detail = (event as CustomEvent<UsageSnapshot>).detail;
    if (!detail || !Array.isArray(detail.rows)) return;
    snapshot = detail;
    error = null;
    void loadRouting();
    if (open) paint();
    if (open && snapshotBusy(snapshot)) startPoll();
    else stopPoll();
  };
  const onPointer = (event: Event) => {
    if (!open) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (host.contains(target) || findUsageButton()?.contains(target)) return;
    setOpen(false);
  };
  const onClick = (event: Event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest("[data-usage-refresh]")) void load(true);
  };
  const onKeydown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && open) setOpen(false);
  };

  window.addEventListener(USAGE_TOGGLE_EVENT, onToggle);
  window.addEventListener(USAGE_SNAPSHOT_EVENT, onSnapshot);
  window.addEventListener(USAGE_ROUTING_EVENT, onRouting);
  document.addEventListener("pointerover", onHover);
  document.addEventListener("pointerdown", onPointer, true);
  document.addEventListener("keydown", onKeydown);
  host.addEventListener("click", onClick);
  window.addEventListener("resize", paint);
  const routingObserver = new window.MutationObserver(paintRouting);
  routingObserver.observe(document.body, { childList: true, subtree: true });
  void loadRouting();

  const stop = () => {
    routingObserver.disconnect();
    for (const [button, original] of decoratedButtons) {
      const restore = (element: Element, key: string, value: string | null) => {
        if (value === null) element.removeAttribute(key);
        else element.setAttribute(key, value);
      };
      restore(button, "title", original.title);
      restore(button, "aria-description", original.description);
      delete button.dataset.claudeRouting;
    }
    for (const [path, fill] of decoratedPaths) {
      if (fill === null) path.removeAttribute("fill");
      else path.setAttribute("fill", fill);
    }
    stopPoll();
    if (ageTimer !== null) window.clearInterval(ageTimer);
    window.removeEventListener(USAGE_TOGGLE_EVENT, onToggle);
    window.removeEventListener(USAGE_SNAPSHOT_EVENT, onSnapshot);
    window.removeEventListener(USAGE_ROUTING_EVENT, onRouting);
    document.removeEventListener("pointerover", onHover);
    document.removeEventListener("pointerdown", onPointer, true);
    document.removeEventListener("keydown", onKeydown);
    host.removeEventListener("click", onClick);
    window.removeEventListener("resize", paint);
    host.remove();
  };
  signal.addEventListener("abort", stop, { once: true });
  return stop;
}
