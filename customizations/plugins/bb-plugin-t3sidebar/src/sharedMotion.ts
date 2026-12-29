import { useCallback, type AnimationEvent } from "react";

const ON_SCREEN_ATTRIBUTE = "data-t3-on-screen";

let observer: IntersectionObserver | null = null;

function observeOnScreen(element: Element): () => void {
  if (typeof IntersectionObserver === "undefined") {
    element.setAttribute(ON_SCREEN_ATTRIBUTE, "");
    return () => {};
  }
  observer ??= new IntersectionObserver((entries) => {
    for (const entry of entries)
      entry.target.toggleAttribute(ON_SCREEN_ATTRIBUTE, entry.isIntersecting);
  });
  const current = observer;
  current.observe(element);
  return () => current.unobserve(element);
}

function joinSharedClock(event: AnimationEvent<HTMLElement>): void {
  if (!(event.target instanceof Element)) return;
  for (const animation of event.target.getAnimations()) animation.startTime = 0;
}

export function useSharedMotion() {
  const ref = useCallback(
    (element: HTMLElement | null) =>
      element === null ? undefined : observeOnScreen(element),
    [],
  );
  return { ref, onAnimationStart: joinSharedClock };
}
