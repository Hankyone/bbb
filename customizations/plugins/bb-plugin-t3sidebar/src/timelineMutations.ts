const TIMELINE_ROW = "[data-timeline-row-id]";

export function touchesOutsideTimeline(
  mutations: readonly MutationRecord[],
): boolean {
  return mutations.some(({ target }) => {
    const element = target instanceof Element ? target : target.parentElement;
    return element?.closest(TIMELINE_ROW) == null;
  });
}
