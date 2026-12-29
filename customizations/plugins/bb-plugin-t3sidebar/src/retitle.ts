export const RETITLE_CONCURRENCY = 6;

export interface RetitleResult {
  threadId: string;
  title: string | null;
  error: string | null;
}

export async function retitleThreads(
  threadIds: readonly string[],
  retitleOne: (threadId: string) => Promise<string | null>,
  concurrency = RETITLE_CONCURRENCY,
): Promise<RetitleResult[]> {
  const unique = [...new Set(threadIds)];
  const results: RetitleResult[] = new Array(unique.length);
  let next = 0;
  const worker = async () => {
    while (next < unique.length) {
      const index = next++;
      const threadId = unique[index]!;
      try {
        results[index] = {
          threadId,
          title: await retitleOne(threadId),
          error: null,
        };
      } catch (error) {
        results[index] = {
          threadId,
          title: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, unique.length) }, worker),
  );
  return results;
}

export function summarizeRetitle(
  results: readonly RetitleResult[],
  skippedFrozen = 0,
): {
  ok: boolean;
  message: string;
  description: string | null;
} {
  const failed = results.filter((result) => result.error !== null);
  const done = results.length - failed.length;
  const noun = results.length === 1 ? "thread" : "threads";
  const frozenNote =
    skippedFrozen === 0
      ? null
      : `Kept ${skippedFrozen} frozen ${skippedFrozen === 1 ? "title" : "titles"}`;
  if (results.length === 0) {
    return {
      ok: true,
      message: skippedFrozen === 1 ? "Title is frozen" : "Titles are frozen",
      description: null,
    };
  }
  if (failed.length === 0) {
    return {
      ok: true,
      message: `Retitled ${done} ${noun}`,
      description:
        frozenNote ?? (results.length === 1 ? results[0]!.title : null),
    };
  }
  return {
    ok: false,
    message:
      done === 0
        ? `Couldn't retitle ${results.length === 1 ? "this thread" : `${results.length} threads`}`
        : `Retitled ${done} of ${results.length} threads`,
    description: failed[0]!.error,
  };
}
