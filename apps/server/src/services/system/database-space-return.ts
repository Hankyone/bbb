import {
  DATABASE_INCREMENTAL_VACUUM_MAX_PAGES,
  DATABASE_INCREMENTAL_VACUUM_MIN_FREELIST_PAGES,
} from "@bb/db";

export const SPACE_RETURN_CHECK_INTERVAL_MS = 20_000;
export const SPACE_RETURN_SLOW_INTERVAL_MS = 60 * 60_000;
export const SPACE_RETURN_SETTLE_MS = 10 * 60_000;
const MAX_BUSY_SHARE = 0.3;

export interface SpaceReturnCheck {
  busyShare: number;
  freePages: number;
  now: number;
}

export function createSpaceReturnPacer(): (check: SpaceReturnCheck) => boolean {
  let state: {
    freePages: number;
    grewAt: number;
    returnedAt: number;
  } | null = null;
  return ({ busyShare, freePages, now }) => {
    if (state === null) {
      state = { freePages, grewAt: now, returnedAt: now };
      return false;
    }
    if (
      freePages - state.freePages >=
      DATABASE_INCREMENTAL_VACUUM_MIN_FREELIST_PAGES
    ) {
      state.freePages = freePages;
      state.grewAt = now;
    } else {
      state.freePages = Math.min(state.freePages, freePages);
    }
    if (now - state.grewAt < SPACE_RETURN_SETTLE_MS) return false;
    const fast =
      freePages >= DATABASE_INCREMENTAL_VACUUM_MAX_PAGES &&
      busyShare <= MAX_BUSY_SHARE;
    if (!fast && now - state.returnedAt < SPACE_RETURN_SLOW_INTERVAL_MS)
      return false;
    state.returnedAt = now;
    return true;
  };
}
