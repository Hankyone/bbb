import {
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { PluginSidebarProject } from "@get-bb/plugin-sdk";
import { toast } from "sonner";
import type { t3sidebarRpcContract } from "./contract";
import { OTHERS_DROP, useMoveToProject } from "./moveToProject";
import { canNestThread } from "./threadNesting";

const DRAG_THRESHOLD_PX = 6;

export function useThreadDrag({
  threads,
  projects,
  onPickProject,
}: {
  threads: readonly PluginSidebarThread[];
  projects: readonly PluginSidebarProject[];
  onPickProject: (thread: PluginSidebarThread) => void;
}) {
  const rpc = useRpc<typeof t3sidebarRpcContract>();
  const moveToProject = useMoveToProject();
  const cleanup = useRef<() => void>(() => {});
  useEffect(() => () => cleanup.current(), []);

  return (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      event.pointerType === "touch" ||
      event.metaKey ||
      event.ctrlKey
    )
      return;
    const element = event.target;
    if (!(element instanceof Element)) return;
    if (
      element.closest("button") &&
      !element.closest<HTMLElement>("[data-t3-child-row]")
    )
      return;
    const source = element.closest<HTMLElement>("[data-sidebar-thread-id]");
    const threadId = source?.dataset.sidebarThreadId;
    if (!threadId || !source) return;

    cleanup.current();
    const root = event.currentTarget;
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    const sourceCard = source.closest<HTMLElement>("[data-t3-child-row]")
      ? source
      : (source.closest<HTMLElement>("[data-card-row]") ?? source);
    const sourceRect = sourceCard.getBoundingClientRect();
    const grabOffsetX = startX - sourceRect.left;
    const grabOffsetY = startY - sourceRect.top;

    let dragging = false;
    let target: HTMLElement | null = null;
    let preview: HTMLElement | null = null;

    const clearTarget = () => {
      target?.removeAttribute("data-t3-drop-target");
      target = null;
    };

    const removePreview = () => {
      preview?.remove();
      preview = null;
      sourceCard.style.opacity = "";
      sourceCard.style.pointerEvents = "";
    };

    const startDrag = (x: number, y: number) => {
      dragging = true;
      sourceCard.style.opacity = "0.4";
      sourceCard.style.pointerEvents = "none";
      preview = sourceCard.cloneNode(true) as HTMLElement;
      preview.style.cssText = [
        "position:fixed",
        `left:${x - grabOffsetX}px`,
        `top:${y - grabOffsetY}px`,
        `width:${sourceRect.width}px`,
        "z-index:9999",
        "pointer-events:none",
        "opacity:0.85",
        "transform:rotate(1.5deg)",
        "box-shadow:0 8px 24px rgb(0 0 0 / 0.35)",
        "border-radius:6px",
      ].join(";");
      document.body.appendChild(preview);
    };

    const movePreview = (x: number, y: number) => {
      if (!preview) return;
      const overProject = target?.dataset.t3ProjectDrop !== undefined;
      preview.style.transformOrigin = `${grabOffsetX}px ${grabOffsetY}px`;
      preview.style.transform = overProject ? "scale(0.4)" : "rotate(1.5deg)";
      preview.style.opacity = overProject ? "0.6" : "0.85";
      preview.style.left = `${x - grabOffsetX}px`;
      preview.style.top = `${y - grabOffsetY}px`;
    };

    const dropTargetAt = (x: number, y: number) => {
      const hovered = document.elementFromPoint(x, y);
      const tile = hovered?.closest<HTMLElement>("[data-t3-project-drop]");
      if (tile && root.contains(tile)) {
        const thread = threads.find((row) => row.id === threadId);
        return thread && tile.dataset.t3ProjectDrop !== thread.projectId
          ? tile
          : null;
      }
      const card = hovered?.closest<HTMLElement>("[data-card-row]");
      if (!card || !root.contains(card)) return null;
      const anchor = card.querySelector<HTMLElement>(
        "a[data-sidebar-thread-id]",
      );
      const parentId = anchor?.dataset.sidebarThreadId;
      if (
        !anchor ||
        !parentId ||
        parentId === threadId ||
        !canNestThread(threads, threadId, parentId)
      )
        return null;
      return anchor;
    };

    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      if (
        !dragging &&
        Math.hypot(pointer.clientX - startX, pointer.clientY - startY) <
          DRAG_THRESHOLD_PX
      )
        return;
      if (!dragging) startDrag(pointer.clientX, pointer.clientY);
      pointer.preventDefault();

      const next = dropTargetAt(pointer.clientX, pointer.clientY);
      if (next !== target) {
        clearTarget();
        target = next;
        target?.setAttribute("data-t3-drop-target", "true");
      }
      movePreview(pointer.clientX, pointer.clientY);
    };

    const suppressClick = (click: MouseEvent) => {
      click.preventDefault();
      click.stopPropagation();
    };

    const finish = (pointer: PointerEvent) => {
      if (pointer.pointerId !== pointerId) return;
      const wasDragging = dragging;
      const parentThreadId = target?.dataset.sidebarThreadId ?? null;
      const projectDrop = target?.dataset.t3ProjectDrop ?? null;
      const source = threads.find((thread) => thread.id === threadId);
      const isNested = source?.parentThreadId != null;
      cleanup.current();
      if (pointer.type !== "pointerup" || !wasDragging) return;
      document.addEventListener("click", suppressClick, {
        capture: true,
        once: true,
      });
      setTimeout(
        () => document.removeEventListener("click", suppressClick, true),
        0,
      );
      if (projectDrop !== null) {
        const project = projects.find((row) => row.id === projectDrop);
        if (source && projectDrop === OTHERS_DROP) onPickProject(source);
        else if (source && project) void moveToProject(source, project);
      } else if (parentThreadId) {
        void rpc
          .call("moveThread", { threadId, parentThreadId })
          .catch(() => toast.error("Couldn't move the thread. Try again."));
      } else if (isNested) {
        void rpc
          .call("moveThread", { threadId, parentThreadId: null })
          .catch(() => toast.error("Couldn't move the thread. Try again."));
      }
    };

    cleanup.current = () => {
      clearTarget();
      removePreview();
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
  };
}
