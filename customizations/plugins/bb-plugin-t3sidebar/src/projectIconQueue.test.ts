import { describe, expect, it } from "vitest";
import {
  createProjectIconQueue,
  createProjectIconStore,
} from "./projectIconQueue";

describe("project icon request queue", () => {
  it("coalesces a repeated request", async () => {
    const queue = createProjectIconQueue();
    let requests = 0;
    const producer = async () => {
      requests += 1;
      return "data:image/png;base64,a";
    };

    const first = queue.load("proj_1", producer);
    const duplicate = queue.load("proj_1", producer);
    expect(first).toBe(duplicate);
    await expect(first).resolves.toContain("data:image/png");
    expect(requests).toBe(1);
  });

  it("never runs more loads at once than its limit", async () => {
    const queue = createProjectIconQueue(4);
    let active = 0;
    let peak = 0;
    const requests = Array.from({ length: 12 }, (_, index) =>
      queue.load(`proj_${index}`, async () => {
        active += 1;
        peak = Math.max(peak, active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        return null;
      }),
    );

    await Promise.all(requests);
    expect(peak).toBe(4);
  });

  it("forgets a failed load and asks consumers to retry it once later", async () => {
    const retries: Array<() => void> = [];
    const queue = createProjectIconQueue(4, 30_000, (retry) => {
      retries.push(retry);
    });
    let notified = 0;
    queue.subscribe(() => {
      notified += 1;
    });
    let online = false;
    const producer = async () => {
      if (!online) throw new Error("host unavailable");
      return "data:image/png;base64,a";
    };

    await expect(queue.load("proj_mac", producer)).resolves.toBeNull();
    await expect(queue.load("proj_other", producer)).resolves.toBeNull();
    expect(retries).toHaveLength(1);

    online = true;
    retries[0]();
    expect(notified).toBe(1);
    await expect(queue.load("proj_mac", producer)).resolves.toContain(
      "data:image/png",
    );
  });
});

it("keeps the last icon when a refetch fails, and drops it once the project has none", async () => {
  const queue = createProjectIconQueue(4, 30_000, () => {});
  const icon = "data:image/png;base64,a";
  expect(queue.peek("proj_1")).toBeUndefined();
  await queue.load("proj_1", async () => icon);

  queue.reload();
  expect(queue.peek("proj_1")).toBe(icon);
  await expect(
    queue.load("proj_1", async () => {
      throw new Error("connection lost");
    }),
  ).resolves.toBe(icon);

  queue.invalidate();
  expect(queue.peek("proj_1")).toBe(icon);
  await expect(queue.load("proj_1", async () => null)).resolves.toBeNull();
  expect(queue.peek("proj_1")).toBeNull();
});

describe("persisted project icons", () => {
  function memoryStorage() {
    const values = new Map<string, string>();
    return {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => void values.set(key, value),
      removeItem: (key: string) => void values.delete(key),
    };
  }

  it("serves a reload from storage until the icon expires or a change invalidates it", async () => {
    const storage = memoryStorage();
    let now = 1_000;
    let requests = 0;
    const producer = async () => {
      requests += 1;
      return `data:image/png;base64,${requests}`;
    };
    const firstPage = createProjectIconQueue(
      4,
      30_000,
      undefined,
      createProjectIconStore(storage, () => now, 60_000),
    );
    await expect(firstPage.load("id:proj_1", producer)).resolves.toBe(
      "data:image/png;base64,1",
    );

    const reloaded = createProjectIconQueue(
      4,
      30_000,
      undefined,
      createProjectIconStore(storage, () => now, 60_000),
    );
    await expect(reloaded.load("id:proj_1", producer)).resolves.toBe(
      "data:image/png;base64,1",
    );
    expect(requests).toBe(1);

    reloaded.invalidate();
    await expect(reloaded.load("id:proj_1", producer)).resolves.toBe(
      "data:image/png;base64,2",
    );
    expect(requests).toBe(2);

    now += 60_001;
    const expired = createProjectIconQueue(
      4,
      30_000,
      undefined,
      createProjectIconStore(storage, () => now, 60_000),
    );
    await expect(expired.load("id:proj_1", producer)).resolves.toBe(
      "data:image/png;base64,3",
    );
    expect(requests).toBe(3);
  });

  it("does not persist a failed load", async () => {
    const storage = memoryStorage();
    const queue = createProjectIconQueue(
      4,
      30_000,
      () => {},
      createProjectIconStore(storage),
    );
    await queue.load("id:proj_1", async () => {
      throw new Error("host unavailable");
    });
    expect(createProjectIconStore(storage)?.read("id:proj_1")).toBeUndefined();
  });

  it("keeps an in-flight load and still persists it when the connection reloads icons", async () => {
    const storage = memoryStorage();
    const queue = createProjectIconQueue(
      4,
      30_000,
      undefined,
      createProjectIconStore(storage),
    );
    let requests = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const producer = async () => {
      requests += 1;
      await gate;
      return "data:image/png;base64,a";
    };
    const first = queue.load("id:proj_1", producer);
    queue.reload();
    expect(queue.load("id:proj_1", producer)).toBe(first);
    release();
    await first;
    expect(requests).toBe(1);
    expect(createProjectIconStore(storage)?.read("id:proj_1")).toBe(
      "data:image/png;base64,a",
    );
  });

  it("does not persist a load that a change invalidated while it was in flight", async () => {
    const storage = memoryStorage();
    const queue = createProjectIconQueue(
      4,
      30_000,
      undefined,
      createProjectIconStore(storage),
    );
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stale = queue.load("id:proj_1", async () => {
      await gate;
      return "data:image/png;base64,old";
    });
    queue.invalidate();
    release();
    await stale;
    expect(createProjectIconStore(storage)?.read("id:proj_1")).toBeUndefined();
  });
});
