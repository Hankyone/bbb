import { createContext, useContext } from "react";
import type { Nodes, PhrasingContent } from "mdast";
import type {} from "mdast-util-to-hast";
import { SKIP, visit } from "unist-util-visit";
import { Button } from "@bb/shared-ui/button";
import { Icon } from "@bb/shared-ui/icon";
import { Tooltip, TooltipContent, TooltipTrigger } from "@bb/shared-ui/tooltip";
import { useMessageFollowup } from "./message-followup.js";

const CODEX_DIRECTIVE_LIMIT = 32;

export interface CodexFollowup {
  label: string;
  prompt: string;
}

interface CodexFollowupElementProps {
  "data-followup-index"?: string;
}

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      "bb-codex-followup": CodexFollowupElementProps;
    }
  }
}

function directiveLabel(node: Nodes): string {
  let label = "";
  visit(node, (child) => {
    if (child.type === "text" || child.type === "inlineCode")
      label += child.value;
    if (child.type === "break") label += " ";
  });
  return label.trim();
}

export function remarkCodexDirectives({
  followups,
  resolveFile,
}: {
  followups: CodexFollowup[];
  resolveFile: (path: string) => { href: string; path: string } | null;
}) {
  return (tree: Nodes): void => {
    followups.length = 0;
    let mounted = 0;
    visit(tree, (node, index, parent) => {
      if (node.type === "link" || node.type === "linkReference") return SKIP;
      if (
        (node.type !== "textDirective" && node.type !== "leafDirective") ||
        parent === undefined ||
        index === undefined ||
        mounted >= CODEX_DIRECTIVE_LIMIT
      )
        return;

      let replacement: PhrasingContent;
      if (node.name === "codex-file-citation") {
        const path = node.attributes?.path;
        if (typeof path !== "string" || path.length === 0) return;
        const file = resolveFile(path);
        if (file === null) return;
        replacement = {
          type: "link",
          url: file.href,
          children: [
            { type: "text", value: file.path.split("/").at(-1) ?? file.path },
          ],
          data: { hProperties: { dataCodexFileCitation: "true" } },
        };
      } else if (node.name === "codex-followup") {
        const prompt = node.attributes?.prompt;
        const label = directiveLabel(node);
        if (
          typeof prompt !== "string" ||
          prompt.trim().length === 0 ||
          label.length === 0
        )
          return;
        replacement = {
          type: "text",
          value: "",
          data: {
            hName: "bb-codex-followup",
            hProperties: { dataFollowupIndex: followups.length },
          },
        };
        followups.push({ label, prompt });
      } else {
        return;
      }
      mounted += 1;
      parent.children.splice(
        index,
        1,
        node.type === "leafDirective"
          ? { type: "paragraph", children: [replacement] }
          : replacement,
      );
      return SKIP;
    });
  };
}

function FollowupButton({
  followup,
  threadId,
}: {
  followup: CodexFollowup;
  threadId: string;
}) {
  const addToDraft = useMessageFollowup(threadId);
  return (
    <Tooltip delayDuration={0}>
      <TooltipTrigger asChild>
        <span className="my-1 mr-1.5 inline-flex max-w-full align-middle">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-auto min-h-8 whitespace-normal rounded-full py-1.5 text-left font-normal"
            disabled={addToDraft === null}
            onClick={() => addToDraft?.(followup.prompt)}
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {followup.label}
            </span>
            <Icon name="ArrowUpRight" aria-hidden />
          </Button>
        </span>
      </TooltipTrigger>
      <TooltipContent>
        {addToDraft === null
          ? "Open this thread to use this suggestion."
          : followup.prompt}
      </TooltipContent>
    </Tooltip>
  );
}

export const CodexFollowupsContext = createContext<{
  followups: readonly CodexFollowup[];
  threadId: string;
} | null>(null);

export function CodexFollowupElement(props: CodexFollowupElementProps) {
  const context = useContext(CodexFollowupsContext);
  const index = props["data-followup-index"];
  const followup =
    index === undefined ? undefined : context?.followups[Number(index)];
  return context === null || followup === undefined ? null : (
    <FollowupButton followup={followup} threadId={context.threadId} />
  );
}
