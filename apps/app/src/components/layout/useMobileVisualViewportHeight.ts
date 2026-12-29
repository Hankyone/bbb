import { useEffect } from "react";

type AppShellElement = HTMLDivElement;

export const SHELL_SAFE_AREA_BOTTOM_PROPERTY = "--bb-safe-area-bottom";

export const KEYBOARD_OPEN_MIN_SHRINK_PX = 80;

export const KEYBOARD_SWIPE_DISMISS_MIN_PX = 24;

export const KEYBOARD_SWIPE_DISMISS_EDGE_SLOP_PX = 8;

export const KEYBOARD_SWIPE_DISMISS_SETTLE_DELAYS_MS = [250, 700];

const KEYBOARD_SWIPE_DISMISS_EXCLUDED_SELECTOR =
  "[role='listbox'], [role='menu']";

function getVisualViewportPageTop(visualViewport: VisualViewport) {
  return Math.round(window.scrollY + visualViewport.offsetTop);
}

export function isKeyboardFocusTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement)
  );
}

function attachMobileVisualViewportHeight(
  shell: AppShellElement,
  restoreImmediatelyOnKeyboardDismissal: boolean,
): (() => void) | undefined {
  const visualViewport = window.visualViewport;
  if (!visualViewport) return undefined;
  const viewportStyleRoot = shell.ownerDocument.body;

  let animationFrame: number | null = null;
  let appliedOverride: { top: number; height: number } | null = null;
  let shellContainingBlockHeight = 0;
  let shellContainingBlockHeightStale = true;
  let viewportHeightBeforeKeyboard: number | null = null;
  let appliedKeyboardInset = false;
  const setKeyboardInset = (open: boolean) => {
    if (open === appliedKeyboardInset) return;
    appliedKeyboardInset = open;
    if (open) {
      viewportStyleRoot.style.setProperty(
        SHELL_SAFE_AREA_BOTTOM_PROPERTY,
        "0px",
      );
    } else {
      viewportStyleRoot.style.removeProperty(SHELL_SAFE_AREA_BOTTOM_PROPERTY);
    }
  };
  const updateKeyboardInset = () => {
    if (
      viewportHeightBeforeKeyboard === null ||
      !isKeyboardFocusTarget(document.activeElement)
    ) {
      setKeyboardInset(false);
      return;
    }
    setKeyboardInset(
      viewportHeightBeforeKeyboard - visualViewport.height >=
        KEYBOARD_OPEN_MIN_SHRINK_PX,
    );
  };
  const clearViewportOverride = () => {
    if (appliedOverride === null) return;
    appliedOverride = null;
    shell.style.removeProperty("top");
    shell.style.removeProperty("height");
    viewportStyleRoot.style.removeProperty("--bb-shell-height");
  };
  const updateHeight = () => {
    animationFrame = null;
    updateKeyboardInset();
    if (visualViewport.scale !== 1) {
      clearViewportOverride();
      return;
    }

    const visualViewportHeight = Math.round(visualViewport.height);
    if (shellContainingBlockHeightStale) {
      shellContainingBlockHeight = document.body.clientHeight;
      shellContainingBlockHeightStale = false;
    }
    const hasVisualViewportPan =
      visualViewport.offsetTop > 1 || window.scrollY > 0;
    if (
      Math.abs(shellContainingBlockHeight - visualViewportHeight) <= 1 &&
      !hasVisualViewportPan
    ) {
      clearViewportOverride();
      return;
    }

    if (hasVisualViewportPan) {
      window.scrollTo(0, 0);
    }
    const shellTop = getVisualViewportPageTop(visualViewport);
    if (
      appliedOverride !== null &&
      appliedOverride.top === shellTop &&
      appliedOverride.height === visualViewportHeight
    ) {
      return;
    }
    appliedOverride = { top: shellTop, height: visualViewportHeight };
    shell.style.top = `${shellTop}px`;
    shell.style.height = `${visualViewportHeight}px`;
    viewportStyleRoot.style.setProperty(
      "--bb-shell-height",
      `${visualViewportHeight}px`,
    );
  };
  const scheduleUpdate = () => {
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    animationFrame = window.requestAnimationFrame(updateHeight);
  };
  const scheduleContainingBlockUpdate = () => {
    shellContainingBlockHeightStale = true;
    scheduleUpdate();
  };
  let settleTimeouts: number[] = [];
  let settlingUntil = 0;
  const handleVisualViewportScroll = () => {
    if (
      performance.now() > settlingUntil &&
      appliedOverride === null &&
      !isKeyboardFocusTarget(document.activeElement)
    ) {
      return;
    }
    scheduleUpdate();
  };

  const handleFocusOut = (event: FocusEvent) => {
    if (!isKeyboardFocusTarget(event.target)) return;
    if (isKeyboardFocusTarget(event.relatedTarget)) return;
    viewportHeightBeforeKeyboard = null;
    setKeyboardInset(false);
    if (!restoreImmediatelyOnKeyboardDismissal) return;
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }
    clearViewportOverride();
  };
  const handleFocusIn = (event: FocusEvent) => {
    if (!isKeyboardFocusTarget(event.target)) return;
    viewportHeightBeforeKeyboard ??= visualViewport.height;
    scheduleContainingBlockUpdate();
  };
  let swipeStart: { x: number; y: number; vertical: boolean } | null = null;
  let dismissedBySwipe = false;
  const clearSettleTimeouts = () => {
    for (const timeout of settleTimeouts) window.clearTimeout(timeout);
    settleTimeouts = [];
  };
  const settleAfterSwipeDismissal = () => {
    clearSettleTimeouts();
    scheduleContainingBlockUpdate();
    settlingUntil =
      performance.now() + Math.max(...KEYBOARD_SWIPE_DISMISS_SETTLE_DELAYS_MS);
    settleTimeouts = KEYBOARD_SWIPE_DISMISS_SETTLE_DELAYS_MS.map((delay) =>
      window.setTimeout(scheduleContainingBlockUpdate, delay),
    );
  };
  const handleTouchStart = (event: TouchEvent) => {
    swipeStart = null;
    const touch = event.touches[0];
    const editor = document.activeElement;
    if (
      event.touches.length !== 1 ||
      touch === undefined ||
      !appliedKeyboardInset ||
      !(editor instanceof HTMLElement) ||
      !isKeyboardFocusTarget(editor) ||
      !(event.target instanceof Node) ||
      editor.contains(event.target) ||
      (event.target instanceof Element &&
        event.target.closest(KEYBOARD_SWIPE_DISMISS_EXCLUDED_SELECTOR))
    ) {
      return;
    }
    swipeStart = { x: touch.clientX, y: touch.clientY, vertical: false };
  };
  const handleTouchMove = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (swipeStart === null || touch === undefined) return;
    if (event.touches.length !== 1) {
      swipeStart = null;
      return;
    }
    const deltaY = touch.clientY - swipeStart.y;
    const deltaX = Math.abs(touch.clientX - swipeStart.x);
    if (!swipeStart.vertical) {
      if (
        deltaX >= KEYBOARD_SWIPE_DISMISS_MIN_PX &&
        deltaX > Math.abs(deltaY)
      ) {
        swipeStart = null;
        return;
      }
      if (Math.abs(deltaY) < KEYBOARD_SWIPE_DISMISS_MIN_PX) return;
      swipeStart.vertical = true;
    }
    const keyboardTop = visualViewport.offsetTop + visualViewport.height;
    if (
      deltaY < KEYBOARD_SWIPE_DISMISS_MIN_PX ||
      touch.clientY < keyboardTop - KEYBOARD_SWIPE_DISMISS_EDGE_SLOP_PX
    ) {
      return;
    }
    swipeStart = null;
    const editor = document.activeElement;
    if (editor instanceof HTMLElement && isKeyboardFocusTarget(editor)) {
      dismissedBySwipe = true;
      editor.blur();
    }
  };
  const handleTouchEnd = () => {
    swipeStart = null;
    if (!dismissedBySwipe) return;
    dismissedBySwipe = false;
    settleAfterSwipeDismissal();
  };

  updateHeight();
  visualViewport.addEventListener("resize", scheduleUpdate);
  visualViewport.addEventListener("scroll", handleVisualViewportScroll);
  window.addEventListener("resize", scheduleContainingBlockUpdate);
  window.addEventListener("orientationchange", scheduleContainingBlockUpdate);
  document.addEventListener("focusout", handleFocusOut);
  document.addEventListener("focusin", handleFocusIn);
  document.addEventListener("touchstart", handleTouchStart, {
    capture: true,
    passive: true,
  });
  document.addEventListener("touchmove", handleTouchMove, {
    capture: true,
    passive: true,
  });
  document.addEventListener("touchend", handleTouchEnd, { capture: true });
  document.addEventListener("touchcancel", handleTouchEnd, { capture: true });

  return () => {
    visualViewport.removeEventListener("resize", scheduleUpdate);
    visualViewport.removeEventListener("scroll", handleVisualViewportScroll);
    window.removeEventListener("resize", scheduleContainingBlockUpdate);
    window.removeEventListener(
      "orientationchange",
      scheduleContainingBlockUpdate,
    );
    document.removeEventListener("focusout", handleFocusOut);
    document.removeEventListener("focusin", handleFocusIn);
    document.removeEventListener("touchstart", handleTouchStart, {
      capture: true,
    });
    document.removeEventListener("touchmove", handleTouchMove, {
      capture: true,
    });
    document.removeEventListener("touchend", handleTouchEnd, { capture: true });
    document.removeEventListener("touchcancel", handleTouchEnd, {
      capture: true,
    });
    clearSettleTimeouts();
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
    }
    setKeyboardInset(false);
    clearViewportOverride();
  };
}

export function useMobileVisualViewportHeight(
  shell: AppShellElement | null,
  restoreImmediatelyOnKeyboardDismissal: boolean,
) {
  useEffect(() => {
    if (!shell) return;
    return attachMobileVisualViewportHeight(
      shell,
      restoreImmediatelyOnKeyboardDismissal,
    );
  }, [restoreImmediatelyOnKeyboardDismissal, shell]);
}
