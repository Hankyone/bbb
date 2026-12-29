import { useEffect, useSyncExternalStore } from "react";
import { getNativeShell } from "@/lib/native-shell/native-shell";

export type KeepScreenOnState = "off" | "on" | "blocked";

const STORAGE_KEY = "bb.keepScreenOn";
const TAP_EVENTS = ["touchend", "click", "keydown"] as const;

let enabled = readStoredPreference();
let blocked = false;
let sentinel: WakeLockSentinel | null = null;
let latestAttempt = 0;
const listeners = new Set<() => void>();

function readStoredPreference(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

function writeStoredPreference(value: boolean): void {
  try {
    if (value) window.localStorage.setItem(STORAGE_KEY, "on");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
}

function emit(): void {
  for (const listener of listeners) listener();
}

function setBlocked(next: boolean): void {
  if (blocked === next) return;
  blocked = next;
  emit();
}

function nativeWakeLock(): WakeLock | null {
  if (window.isSecureContext === false || !("wakeLock" in navigator)) {
    return null;
  }
  return navigator.wakeLock ?? null;
}

function dropLock(): void {
  latestAttempt += 1;
  const current = sentinel;
  sentinel = null;
  if (current && !current.released) void current.release().catch(() => {});
}

async function takeFreshLock(): Promise<void> {
  if (!enabled || document.visibilityState !== "visible") return;
  dropLock();
  const wakeLock = nativeWakeLock();
  if (!wakeLock) {
    setBlocked(true);
    return;
  }
  const attempt = latestAttempt;
  const refusalMeansBlocked = navigator.userActivation?.isActive ?? true;
  try {
    const next = await wakeLock.request("screen");
    if (attempt !== latestAttempt) {
      void next.release().catch(() => {});
      return;
    }
    sentinel = next;
    next.addEventListener("release", () => {
      if (sentinel !== next) return;
      sentinel = null;
      void takeFreshLock();
    });
    setBlocked(false);
  } catch {
    if (attempt === latestAttempt && refusalMeansBlocked) setBlocked(true);
  }
}

function takeLockOnTap(): void {
  if (sentinel !== null && !sentinel.released) return;
  if (navigator.userActivation?.isActive === false) return;
  void takeFreshLock();
}

function getState(): KeepScreenOnState {
  if (!enabled) return "off";
  return blocked ? "blocked" : "on";
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export async function setKeepScreenOn(
  next: boolean,
): Promise<KeepScreenOnState> {
  if (enabled !== next) {
    enabled = next;
    writeStoredPreference(next);
    emit();
  }
  if (next) {
    await takeFreshLock();
  } else {
    dropLock();
    setBlocked(false);
  }
  return getState();
}

export function useKeepScreenOnState(): KeepScreenOnState {
  return useSyncExternalStore(subscribe, getState, () => "off");
}

export function useHoldScreenWhenEnabled(): void {
  useEffect(() => {
    const onResume = () => {
      void takeFreshLock();
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") onResume();
    };
    onResume();
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pageshow", onResume);
    for (const type of TAP_EVENTS) {
      document.addEventListener(type, takeLockOnTap, {
        capture: true,
        passive: true,
      });
    }
    const unsubscribeShell = getNativeShell()?.subscribe((event) => {
      if (event.type === "resume") onResume();
    });
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pageshow", onResume);
      for (const type of TAP_EVENTS) {
        document.removeEventListener(type, takeLockOnTap, { capture: true });
      }
      unsubscribeShell?.();
    };
  }, []);
}
