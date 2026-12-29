// @vitest-environment jsdom

import {
  buildBridgeEventScript,
  buildBridgeInjectionScript,
} from "@bb/mobile-bridge";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type Sentinel = WakeLockSentinel & { fireRelease(): void };

function makeSentinel(): Sentinel {
  const target = new EventTarget();
  const sentinel = Object.assign(target, {
    released: false,
    type: "screen" as const,
    onrelease: null,
    release: vi.fn(async () => {
      sentinel.released = true;
    }),
    fireRelease() {
      sentinel.released = true;
      target.dispatchEvent(new Event("release"));
    },
  });
  return sentinel as unknown as Sentinel;
}

function setWakeLock(request: WakeLock["request"] | null): void {
  if (request === null) {
    Reflect.deleteProperty(navigator, "wakeLock");
    return;
  }
  Object.defineProperty(navigator, "wakeLock", {
    configurable: true,
    value: { request },
  });
}

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => state,
  });
}

function setTapActive(isActive: boolean): void {
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive, hasBeenActive: isActive },
  });
}

async function loadModule() {
  vi.resetModules();
  return import("./useKeepScreenOn");
}

beforeEach(() => {
  window.localStorage.clear();
  setVisibility("visible");
  setTapActive(true);
});

afterEach(async () => {
  const { cleanup } = await import("@testing-library/react");
  cleanup();
  vi.restoreAllMocks();
  setWakeLock(null);
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(navigator, "userActivation");
  window.localStorage.clear();
});

it("takes the lock on the first tap when a freshly loaded page was refused it", async () => {
  window.localStorage.setItem("bb.keepScreenOn", "on");
  setTapActive(false);
  const sentinel = makeSentinel();
  const request = vi.fn(async () => {
    if (!navigator.userActivation.isActive) throw new Error("NotAllowedError");
    return sentinel;
  });
  setWakeLock(request);
  const { useHoldScreenWhenEnabled, useKeepScreenOnState } = await loadModule();
  const { renderHook } = await import("@testing-library/react");
  renderHook(() => useHoldScreenWhenEnabled());
  const state = renderHook(() => useKeepScreenOnState());
  await expect(request.mock.results[0]?.value).rejects.toThrow();

  document.dispatchEvent(new Event("touchend"));
  expect(request).toHaveBeenCalledTimes(1);
  expect(state.result.current).toBe("on");

  setTapActive(true);
  const held = vi.spyOn(sentinel, "addEventListener");
  document.dispatchEvent(new Event("touchend"));
  expect(request).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect(held).toHaveBeenCalled());

  document.dispatchEvent(new Event("click"));
  expect(request).toHaveBeenCalledTimes(2);
});

it("takes the lock again when the system releases it while the page is visible", async () => {
  const first = makeSentinel();
  const request = vi
    .fn(async () => makeSentinel())
    .mockImplementationOnce(async () => first);
  setWakeLock(request);
  const { setKeepScreenOn } = await loadModule();
  await setKeepScreenOn(true);

  first.fireRelease();

  expect(request).toHaveBeenCalledTimes(2);
});

it("does not wait on a request that stalled while the phone was asleep", async () => {
  let finishStalled: (sentinel: Sentinel) => void = () => {};
  const stalled = makeSentinel();
  const fresh = makeSentinel();
  const request = vi
    .fn(async () => fresh)
    .mockImplementationOnce(
      () =>
        new Promise<Sentinel>((resolve) => {
          finishStalled = resolve;
        }),
    );
  setWakeLock(request);
  const { setKeepScreenOn, useHoldScreenWhenEnabled } = await loadModule();
  const { renderHook } = await import("@testing-library/react");
  renderHook(() => useHoldScreenWhenEnabled());
  void setKeepScreenOn(true);

  document.dispatchEvent(new Event("visibilitychange"));
  expect(request).toHaveBeenCalledTimes(2);
  finishStalled(stalled);

  await vi.waitFor(() => expect(stalled.release).toHaveBeenCalledTimes(1));
  expect(fresh.release).not.toHaveBeenCalled();
});

it("reports blocked when the browser refuses a tap or has no wake lock", async () => {
  setWakeLock(vi.fn(async () => Promise.reject(new Error("NotAllowed"))));
  const { setKeepScreenOn } = await loadModule();
  await expect(setKeepScreenOn(true)).resolves.toBe("blocked");
  await expect(setKeepScreenOn(false)).resolves.toBe("off");

  setWakeLock(null);
  await expect(setKeepScreenOn(true)).resolves.toBe("blocked");
});

it("takes the wake lock again when the page becomes visible after the system dropped it", async () => {
  const sentinels: Sentinel[] = [];
  const request = vi.fn(async () => {
    const sentinel = makeSentinel();
    sentinels.push(sentinel);
    return sentinel;
  });
  setWakeLock(request);
  const { setKeepScreenOn, useHoldScreenWhenEnabled } = await loadModule();
  const { renderHook } = await import("@testing-library/react");
  renderHook(() => useHoldScreenWhenEnabled());

  await setKeepScreenOn(true);
  expect(request).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  sentinels[0]?.fireRelease();
  document.dispatchEvent(new Event("visibilitychange"));
  setVisibility("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

it("takes a fresh wake lock on return even when the system dropped it without saying so", async () => {
  const request = vi.fn(async () => makeSentinel());
  setWakeLock(request);
  const { setKeepScreenOn, useHoldScreenWhenEnabled } = await loadModule();
  const { renderHook } = await import("@testing-library/react");
  renderHook(() => useHoldScreenWhenEnabled());

  await setKeepScreenOn(true);
  setVisibility("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  setVisibility("visible");
  document.dispatchEvent(new Event("visibilitychange"));

  await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
});

it("takes a fresh wake lock when the phone app reports it came back to the foreground", async () => {
  vi.stubGlobal("ReactNativeWebView", { postMessage: () => {} });
  new Function(
    "window",
    buildBridgeInjectionScript({
      bridgeVersion: 1,
      appVersion: "0.39.0",
      platform: "ios",
      profileMode: "connect",
      secureContext: true,
      safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
      capabilities: [],
    }),
  )(window);
  try {
    const request = vi.fn(async () => makeSentinel());
    setWakeLock(request);
    const { setKeepScreenOn, useHoldScreenWhenEnabled } = await loadModule();
    const { renderHook } = await import("@testing-library/react");
    renderHook(() => useHoldScreenWhenEnabled());
    await setKeepScreenOn(true);

    new Function(buildBridgeEventScript({ type: "resume" }))();

    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
  } finally {
    Reflect.deleteProperty(window, "bb");
    vi.unstubAllGlobals();
  }
});

it("releases the lock and remembers the choice across reloads", async () => {
  const sentinel = makeSentinel();
  setWakeLock(vi.fn(async () => sentinel));
  const first = await loadModule();
  await first.setKeepScreenOn(true);

  const reloaded = await loadModule();
  const { renderHook } = await import("@testing-library/react");
  expect(renderHook(() => reloaded.useKeepScreenOnState()).result.current).toBe(
    "on",
  );

  await first.setKeepScreenOn(false);
  expect(sentinel.release).toHaveBeenCalledTimes(1);
  expect(window.localStorage.getItem("bb.keepScreenOn")).toBeNull();
});
