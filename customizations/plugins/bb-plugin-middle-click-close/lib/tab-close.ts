const TAB_PILL_CLOSE = "[data-tab-pill-close]";
const TAB_PILL_CLASS = "group/tab-pill";
const THREAD_INFO_TAB = "[data-testid='thread-info-tab']";
const PANEL_CHROME = "[data-testid='thread-secondary-panel-top-chrome']";
const WINDOW_PANEL_TOGGLE = "[data-testid='window-right-panel-toggle']";
const SPLIT_PANE = "[data-split-pane-id]";
const HIDE_RIGHT_PANEL = "Hide right panel";
const CLOSE_PANE = "Close pane";
const INTERACTIVE = "button, a, input, textarea, select, [role='menuitem']";

export function isMiddleClick(event: MouseEvent): boolean {
  return event.button === 1;
}

export function findTabCloseButton(
  target: EventTarget | null,
): HTMLButtonElement | null {
  if (!(target instanceof Element)) return null;

  let node: Element | null = target;
  while (node && node !== document.documentElement && node !== document.body) {
    if (
      node instanceof HTMLButtonElement &&
      node.hasAttribute("data-tab-pill-close")
    ) {
      return enabledCloseButton(node);
    }

    if (isTabPill(node)) {
      const close = node.querySelector(TAB_PILL_CLOSE);
      return close instanceof HTMLButtonElement
        ? enabledCloseButton(close)
        : null;
    }

    node = node.parentElement;
  }

  return null;
}

export function findThreadInfoTab(target: EventTarget | null): Element | null {
  if (!(target instanceof Element)) return null;
  return target.closest(THREAD_INFO_TAB);
}

export function findHideRightPanelButton(
  from: Element,
): HTMLButtonElement | null {
  const chrome = from.closest(PANEL_CHROME) ?? document.querySelector(PANEL_CHROME);
  const inChrome = chrome ? findLabeledButton(chrome, HIDE_RIGHT_PANEL) : null;
  if (inChrome) return inChrome;

  const toggle = document.querySelector(WINDOW_PANEL_TOGGLE);
  if (!(toggle instanceof HTMLButtonElement)) return null;
  return isLabeled(toggle, HIDE_RIGHT_PANEL) ? enabledCloseButton(toggle) : null;
}

export function findPaneCloseButton(
  target: EventTarget | null,
): HTMLButtonElement | null {
  if (!(target instanceof Element)) return null;
  if (target.closest(INTERACTIVE)) return null;

  const pane = target.closest(SPLIT_PANE);
  if (!pane) return null;

  const close = findLabeledButton(pane, CLOSE_PANE);
  if (!close) return null;

  let node: Element | null = close.parentElement;
  while (node && node !== pane) {
    if (node.contains(target)) return close;
    node = node.parentElement;
  }

  return null;
}

function findLabeledButton(
  root: Element,
  label: string,
): HTMLButtonElement | null {
  for (const button of root.querySelectorAll("button")) {
    if (isLabeled(button, label)) return enabledCloseButton(button);
  }
  return null;
}

function isLabeled(button: HTMLButtonElement, label: string): boolean {
  const aria = button.getAttribute("aria-label") ?? "";
  return aria === label || aria.startsWith(`${label} (`);
}

function isTabPill(node: Element): boolean {
  return (
    node.classList.contains(TAB_PILL_CLASS) ||
    node.querySelector(`:scope > ${TAB_PILL_CLOSE}`) !== null
  );
}

function enabledCloseButton(
  button: HTMLButtonElement,
): HTMLButtonElement | null {
  return button.disabled ? null : button;
}

function activateOnAuxClick(event: MouseEvent, button: HTMLButtonElement): void {
  event.preventDefault();
  event.stopPropagation();
  if (event.type !== "mousedown") {
    button.click();
  }
}

export function handleMiddleClickOnTab(event: MouseEvent): boolean {
  if (!isMiddleClick(event)) return false;

  const close = findTabCloseButton(event.target);
  if (close) {
    activateOnAuxClick(event, close);
    return true;
  }

  const infoTab = findThreadInfoTab(event.target);
  if (infoTab) {
    const hide = findHideRightPanelButton(infoTab);
    if (hide) {
      activateOnAuxClick(event, hide);
      return true;
    }
  }

  const paneClose = findPaneCloseButton(event.target);
  if (!paneClose) return false;
  activateOnAuxClick(event, paneClose);
  return true;
}
