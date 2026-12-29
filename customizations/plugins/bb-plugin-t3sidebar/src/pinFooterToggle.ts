import { touchesOutsideTimeline } from "./timelineMutations";

export const FOOTER_TOGGLE_TESTID =
  "plugin-sidebar-footer-action-t3sidebar-toggle-sidebar";

export function pinFooterToggle(root: ParentNode = document): boolean {
  const button = root.querySelector(`[data-testid="${FOOTER_TOGGLE_TESTID}"]`);
  if (!(button instanceof HTMLElement)) return false;
  const item = button.closest("li");
  const row = item?.parentElement;
  if (!item || !row) return false;
  if (row.lastElementChild === item) return true;
  row.append(item);
  return true;
}

export function mountFooterToggle({
  signal,
}: {
  signal: AbortSignal;
}): () => void {
  const pin = () => {
    pinFooterToggle();
  };
  pin();
  const observer = new MutationObserver((mutations) => {
    if (touchesOutsideTimeline(mutations)) pin();
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  const stop = () => observer.disconnect();
  signal.addEventListener("abort", stop);
  return stop;
}
