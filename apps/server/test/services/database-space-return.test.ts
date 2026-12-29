import { describe, expect, it } from "vitest";
import {
  createSpaceReturnPacer,
  SPACE_RETURN_CHECK_INTERVAL_MS,
  SPACE_RETURN_SETTLE_MS,
  SPACE_RETURN_SLOW_INTERVAL_MS,
} from "../../src/services/system/database-space-return.js";

const LOTS = 500_000;
const LITTLE = 5_000;

function setup(freePages: number) {
  const isDue = createSpaceReturnPacer();
  const check = (now: number, free = freePages, busyShare = 0) =>
    isDue({ busyShare, freePages: free, now });
  check(0);
  return check;
}

describe("createSpaceReturnPacer", () => {
  it("returns space at every check while a lot is free", () => {
    const check = setup(LOTS);
    expect(check(SPACE_RETURN_SETTLE_MS)).toBe(true);
    expect(check(SPACE_RETURN_SETTLE_MS + SPACE_RETURN_CHECK_INTERVAL_MS)).toBe(
      true,
    );
  });

  it("waits until free space has stopped growing, however slowly it grows", () => {
    const check = setup(LOTS);
    const steps = (2 * SPACE_RETURN_SETTLE_MS) / SPACE_RETURN_CHECK_INTERVAL_MS;
    let free = LOTS;
    let now = 0;
    for (let step = 0; step < steps; step += 1) {
      now += SPACE_RETURN_CHECK_INTERVAL_MS;
      free += 300;
      expect(check(now, free)).toBe(false);
    }
    expect(check(now + SPACE_RETURN_SETTLE_MS, free)).toBe(true);
  });

  it.each([
    { free: LITTLE, busyShare: 0, when: "little is left" },
    { free: LOTS, busyShare: 0.6, when: "bb is busy" },
  ])("keeps to once an hour when $when", ({ free, busyShare }) => {
    const check = setup(free);
    expect(check(SPACE_RETURN_SETTLE_MS, free, busyShare)).toBe(false);
    expect(check(SPACE_RETURN_SLOW_INTERVAL_MS, free, busyShare)).toBe(true);
    expect(
      check(
        SPACE_RETURN_SLOW_INTERVAL_MS + SPACE_RETURN_CHECK_INTERVAL_MS,
        free,
        busyShare,
      ),
    ).toBe(false);
  });
});
