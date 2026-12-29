import { useSyncExternalStore } from "react";

const STORAGE_KEY = "t3sidebar.project-scope.v1";

let scope = readStoredScope();
const listeners = new Set<() => void>();

function readStoredScope(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    return raw ? raw : null;
  } catch {
    return null;
  }
}

export function setProjectScope(next: string | null) {
  if (next === scope) return;
  scope = next;
  try {
    if (next === null) globalThis.localStorage?.removeItem(STORAGE_KEY);
    else globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {}
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getScope() {
  return scope;
}

export function useProjectScope(): string | null {
  return useSyncExternalStore(subscribe, getScope);
}

export function resetProjectScopeForTests() {
  globalThis.localStorage?.removeItem(STORAGE_KEY);
  scope = null;
}
