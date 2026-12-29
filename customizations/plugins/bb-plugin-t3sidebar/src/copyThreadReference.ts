import {
  Archive02Icon,
  ArrowTurnBackwardIcon,
  CopyLinkIcon,
  Delete02Icon,
  Edit02Icon,
  FolderOpenIcon,
  Mail01Icon,
  MailOpen01Icon,
  PinIcon,
  PinOffIcon,
  TableColumnsSplitIcon,
} from "@hugeicons/core-free-icons";
import type { IconSvgElement } from "@hugeicons/react";
import { toast } from "sonner";

const STYLE_ID = "t3-copy-thread-reference";
const COPY_LABEL = "Copy thread reference";
const FINDER_LABEL = "Open in Finder";
const THREAD_ID_ATTR = "data-t3-copy-thread-id";
const COPY_ATTR = "data-t3-copy-ref";
const FINDER_ATTR = "data-t3-open-finder";
const ICON_ATTR = "data-t3-thread-menu-icon";
const MENU_SELECTOR = '[role="menu"][aria-label="Thread actions"]';
const MENU_ITEM_SELECTOR =
  '[role="menuitem"], [data-radix-context-menu-item], [data-radix-collection-item]';
const PENDING_MENU_WINDOW_MS = 1_500;

const MENU_ICONS: Record<string, { icon: IconSvgElement; name: string }> = {
  "Open in split": { icon: TableColumnsSplitIcon, name: "Columns2" },
  [FINDER_LABEL]: { icon: FolderOpenIcon, name: "FolderOpen" },
  [COPY_LABEL]: { icon: CopyLinkIcon, name: "CopyLink" },
  "New parent thread": {
    icon: ArrowTurnBackwardIcon,
    name: "ArrowTurnBackward",
  },
  "Mark read": { icon: MailOpen01Icon, name: "MailOpen" },
  "Mark unread": { icon: Mail01Icon, name: "Mail" },
  Pin: { icon: PinIcon, name: "Pin" },
  Unpin: { icon: PinOffIcon, name: "PinOff" },
  Rename: { icon: Edit02Icon, name: "Edit" },
  Archive: { icon: Archive02Icon, name: "Archive" },
  Delete: { icon: Delete02Icon, name: "Delete" },
};

export function threadReference(threadId: string): string {
  return `bb://thread/${threadId}`;
}

export function copyThreadReference(threadId: string): Promise<void> {
  return navigator.clipboard.writeText(threadReference(threadId));
}

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    [data-t3-copy-ref],
    [data-t3-open-finder] {
      cursor: pointer;
      transition: none;
    }
    [data-t3-copy-ref]:hover,
    [data-t3-copy-ref][data-highlighted],
    [data-t3-copy-ref]:focus-visible,
    [data-t3-open-finder]:hover,
    [data-t3-open-finder][data-highlighted],
    [data-t3-open-finder]:focus-visible {
      background-color: var(--state-hover);
      color: var(--foreground);
      outline: none;
    }
    [data-t3-thread-menu-icon] {
      width: 1rem;
      height: 1rem;
      flex: 0 0 auto;
      pointer-events: none;
    }
  `;
  document.head.append(style);
}

function findThreadId(target: EventTarget | null): string | null {
  const el = target instanceof Element ? target : null;
  if (!el) return null;
  const row = el.closest("[data-sidebar-thread-id]");
  return row?.getAttribute("data-sidebar-thread-id") ?? null;
}

function closeContextMenu(trigger: Element | null): void {
  const content = trigger?.closest(MENU_SELECTOR) as HTMLElement | null;
  if (content) {
    content.focus();
    content.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    window.setTimeout(() => {
      if (document.body.contains(content)) {
        document.body.dispatchEvent(
          new PointerEvent("pointerdown", { bubbles: true }),
        );
      }
    }, 0);
  }
}

function activateCopyItem(item: HTMLElement): void {
  const threadId = item.getAttribute(THREAD_ID_ATTR);
  if (threadId) void copyThreadReference(threadId);
  closeContextMenu(item);
}

async function openFinder(pluginId: string, threadId: string): Promise<void> {
  try {
    const response = await fetch(
      `/api/v1/plugins/${encodeURIComponent(pluginId)}/rpc/openThreadInFinder`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ threadId }),
      },
    );
    const payload = (await response.json()) as {
      ok?: boolean;
      result?: { ok?: boolean; error?: string | null };
      error?: { message?: string };
    };
    if (!response.ok || !payload.ok || !payload.result?.ok) {
      toast.error("Couldn't open Finder", {
        description:
          payload.result?.error ??
          payload.error?.message ??
          "The workspace is not available.",
      });
    }
  } catch {
    toast.error("Couldn't open Finder", {
      description: "The workspace is not available.",
    });
  }
}

function activateFinderItem(item: HTMLElement, pluginId: string): void {
  const threadId = item.getAttribute(THREAD_ID_ATTR);
  if (threadId) void openFinder(pluginId, threadId);
  closeContextMenu(item);
}

function svgAttributeName(name: string): string {
  if (name === "className") return "class";
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

function createMenuIcon(
  definition: IconSvgElement,
  name: string,
): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("color", "currentColor");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-icon", name);
  svg.setAttribute(ICON_ATTR, "");

  for (const [tagName, attributes] of definition) {
    const child = document.createElementNS(
      "http://www.w3.org/2000/svg",
      tagName,
    );
    for (const [attribute, value] of Object.entries(attributes)) {
      if (attribute === "key" || value == null) continue;
      child.setAttribute(svgAttributeName(attribute), String(value));
    }
    svg.append(child);
  }
  return svg;
}

function menuItemLabel(item: Element): string {
  return (item.textContent ?? "").replace(/\s+/g, " ").trim();
}

function ensureMenuItemIcon(item: Element): void {
  if (item.querySelector(`:scope > svg, :scope > [${ICON_ATTR}]`)) return;
  const match = MENU_ICONS[menuItemLabel(item)];
  if (!match) return;
  item.prepend(createMenuIcon(match.icon, match.name));
}

function decorateMenuIcons(menu: Element): void {
  for (const item of menu.querySelectorAll(MENU_ITEM_SELECTOR)) {
    ensureMenuItemIcon(item);
  }
}

function reconcileNativeActions(menu: Element): void {
  for (const [attribute, label] of [
    [FINDER_ATTR, FINDER_LABEL],
    [COPY_ATTR, COPY_LABEL],
  ] as const) {
    const injected = menu.querySelector<HTMLElement>(`[${attribute}]`);
    if (!injected) continue;
    const nativeItem = Array.from(
      menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR),
    ).find(
      (item) =>
        item !== injected &&
        !item.hasAttribute(attribute) &&
        menuItemLabel(item) === label,
    );
    if (nativeItem) injected.remove();
  }
}

function createActionItem(
  menu: Element,
  {
    attribute,
    icon,
    iconName,
    label,
    onActivate,
    threadId,
  }: {
    attribute: string;
    icon: IconSvgElement;
    iconName: string;
    label: string;
    onActivate: (item: HTMLElement) => void;
    threadId: string;
  },
): HTMLElement {
  const existing = menu.querySelector<HTMLElement>(
    '[data-radix-context-menu-item], [data-radix-collection-item], [role="menuitem"]',
  );
  if (!existing) {
    const fallback = document.createElement("button");
    fallback.type = "button";
    fallback.role = "menuitem";
    fallback.className =
      "relative flex w-full select-none items-center rounded-sm px-2 py-1.5 text-sm outline-none transition-colors";
    fallback.className += " gap-2";
    fallback.textContent = label;
    fallback.prepend(createMenuIcon(icon, iconName));
    fallback.setAttribute(attribute, "true");
    fallback.setAttribute(THREAD_ID_ATTR, threadId);
    fallback.addEventListener("click", () => {
      onActivate(fallback);
    });
    return fallback;
  }

  const item = existing.cloneNode(true) as HTMLElement;
  item.textContent = label;
  item.prepend(createMenuIcon(icon, iconName));
  item.setAttribute(attribute, "true");
  item.setAttribute(THREAD_ID_ATTR, threadId);
  item.removeAttribute("data-radix-context-menu-item");
  item.removeAttribute("data-radix-collection-item");
  item.removeAttribute("data-highlighted");
  item.removeAttribute("data-disabled");
  item.removeAttribute("aria-disabled");
  item.removeAttribute("aria-label");
  item.setAttribute("role", "menuitem");
  item.setAttribute("tabindex", "-1");
  if (item instanceof HTMLButtonElement) {
    item.type = "button";
    item.disabled = false;
  } else {
    item.removeAttribute("disabled");
  }

  item.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    onActivate(item);
  });

  item.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    item.click();
  });

  return item;
}

function addActionItem(
  menu: Element,
  {
    attribute,
    icon,
    iconName,
    label,
    onActivate,
    threadId,
  }: {
    attribute: string;
    icon: IconSvgElement;
    iconName: string;
    label: string;
    onActivate: (item: HTMLElement) => void;
    threadId: string;
  },
): HTMLElement | null {
  const injected = menu.querySelector<HTMLElement>(`[${attribute}]`);
  if (injected) {
    injected.setAttribute(THREAD_ID_ATTR, threadId);
    return injected;
  }
  const nativeItem = Array.from(menu.querySelectorAll(MENU_ITEM_SELECTOR)).find(
    (item) => menuItemLabel(item) === label,
  );
  if (nativeItem) return null;

  return createActionItem(menu, {
    attribute,
    icon,
    iconName,
    label,
    onActivate,
    threadId,
  });
}

function addThreadItems(
  menu: Element,
  threadId: string,
  pluginId: string,
): HTMLElement[] {
  const inserted: HTMLElement[] = [];

  const items = Array.from(menu.querySelectorAll(MENU_ITEM_SELECTOR));
  const openInSplit = items.find(
    (item) => menuItemLabel(item) === "Open in split",
  );

  const finder = addActionItem(menu, {
    attribute: FINDER_ATTR,
    icon: FolderOpenIcon,
    iconName: "FolderOpen",
    label: FINDER_LABEL,
    onActivate: (item) => activateFinderItem(item, pluginId),
    threadId,
  });
  if (finder) {
    if (openInSplit) openInSplit.after(finder);
    else if (items[0]) items[0].before(finder);
    else menu.appendChild(finder);
    inserted.push(finder);
  }

  const finderAnchor =
    menu.querySelector<HTMLElement>(`[${FINDER_ATTR}]`) ??
    Array.from(menu.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).find(
      (item) => menuItemLabel(item) === FINDER_LABEL,
    ) ??
    null;
  const copy = addActionItem(menu, {
    attribute: COPY_ATTR,
    icon: CopyLinkIcon,
    iconName: "CopyLink",
    label: COPY_LABEL,
    onActivate: activateCopyItem,
    threadId,
  });
  if (copy) {
    if (finderAnchor) finderAnchor.after(copy);
    else if (openInSplit) openInSplit.after(copy);
    else if (items[0]) items[0].before(copy);
    else menu.appendChild(copy);
    inserted.push(copy);
  }

  decorateMenuIcons(menu);
  return inserted;
}

export function mountCopyThreadReference({
  pluginId,
  signal,
}: {
  pluginId: string;
  signal: AbortSignal;
}): () => void {
  ensureStyle();

  let pendingThreadId: string | null = null;
  let pendingUntil = 0;
  let scanTimer: number | null = null;
  const insertedItems = new Set<HTMLElement>();

  const clearPending = () => {
    pendingThreadId = null;
    pendingUntil = 0;
  };

  const handleMenu = (menu: Element) => {
    reconcileNativeActions(menu);
    decorateMenuIcons(menu);
    if (!pendingThreadId || Date.now() > pendingUntil) {
      clearPending();
      return;
    }

    const items = addThreadItems(menu, pendingThreadId, pluginId);
    if (items.length > 0) {
      for (const staleItem of insertedItems) {
        if (!staleItem.isConnected) insertedItems.delete(staleItem);
      }
      for (const item of items) insertedItems.add(item);
    }
    clearPending();
  };

  const scanMenus = (root: ParentNode = document) => {
    if (root instanceof Element && root.matches(MENU_SELECTOR)) {
      handleMenu(root);
      return;
    }
    const menu = root.querySelector(MENU_SELECTOR);
    if (menu) handleMenu(menu);
  };

  const onContextMenu = (event: MouseEvent) => {
    const threadId = findThreadId(event.target);
    if (!threadId) {
      clearPending();
      return;
    }

    pendingThreadId = threadId;
    pendingUntil = Date.now() + PENDING_MENU_WINDOW_MS;

    if (scanTimer !== null) window.clearTimeout(scanTimer);
    scanTimer = window.setTimeout(() => {
      scanTimer = null;
      scanMenus();
    }, 0);
  };

  document.addEventListener("contextmenu", onContextMenu, { capture: true });

  const observer = new MutationObserver((mutations) => {
    for (const mutation of mutations) {
      for (const node of mutation.addedNodes) {
        if (!(node instanceof Element)) continue;
        const ownerMenu = node.closest(MENU_SELECTOR);
        if (ownerMenu) handleMenu(ownerMenu);
        else scanMenus(node);
      }
      if (
        mutation.type === "attributes" &&
        mutation.target instanceof Element
      ) {
        scanMenus(mutation.target);
      }
    }
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-label", "data-state"],
  });

  const cleanup = () => {
    document.removeEventListener("contextmenu", onContextMenu, {
      capture: true,
    });
    observer.disconnect();
    if (scanTimer !== null) window.clearTimeout(scanTimer);
    for (const item of insertedItems) item.remove();
    insertedItems.clear();
    document.getElementById(STYLE_ID)?.remove();
  };

  signal.addEventListener("abort", cleanup);
  return cleanup;
}
