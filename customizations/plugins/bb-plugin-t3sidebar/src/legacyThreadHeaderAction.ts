import type { ComponentType } from "react";

export interface LegacyThreadHeaderActionProps {
  threadId: string;
  projectId: string;
  isCompactViewport: boolean;
}

export interface LegacyThreadHeaderActionSlot {
  experimental_threadHeaderAction(registration: {
    id: string;
    title: string;
    component: ComponentType<LegacyThreadHeaderActionProps>;
  }): void;
}
