// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@bb/shared-ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { emptyPromptDraftState, type PromptDraftState } from "@bb/client-core";
import { MarkdownPreview } from "./markdown-preview";
import { MessageFollowupProvider } from "./message-followup";
import { MarkdownLocalFileContextMenuContext } from "./markdown-link-routing";
import { ConversationMessageContent } from "@/components/thread/timeline/ConversationMessageContent";

const MESSAGE = {
  id: "msg_1",
  threadId: "thr_1",
  projectId: "proj_personal",
  turnId: null,
  timestamp: 0,
};
const FOLLOWUP =
  ':codex-followup[Review final wording]{prompt="Help me review the corrected package before sending it."}';
const FILE_PATH =
  "/Users/test/.bb/workspaces/thr_1/output/Corrected package.pdf";
const FILE_CITATION = `:codex-file-citation{path="${FILE_PATH}" purpose="output"}`;

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function preview(content: string, onOpenLocalFileLink = vi.fn(() => true)) {
  return (
    <MarkdownPreview
      content={content}
      messageDirectives={{
        registry: { directives: new Map(), unclaimed: "literal" },
        message: MESSAGE,
        openWorkspaceFile: null,
      }}
      linkRouting={{
        localFile: {
          absoluteLinks: { kind: "trusted-host" },
          hostId: null,
          onOpenLink: onOpenLocalFileLink,
          relativeLinks: {
            baseDir: "/Users/test/.bb/workspaces/thr_1",
            rootPath: "/Users/test/.bb/workspaces/thr_1",
          },
        },
      }}
    />
  );
}

describe("Codex message controls", () => {
  it("opens absolute Personal workspace artifacts through the existing file handler and context menu", () => {
    const openFile = vi.fn(() => true);
    const copyPath = vi.fn();
    render(
      <MemoryRouter>
        <TooltipProvider>
          <MarkdownLocalFileContextMenuContext.Provider
            value={() => [
              { id: "copy-path", label: "Copy path", onSelect: copyPath },
            ]}
          >
            {preview(FILE_CITATION, openFile)}
          </MarkdownLocalFileContextMenuContext.Provider>
        </TooltipProvider>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "Corrected package.pdf" });
    expect(link.getAttribute("href")).toBe(
      "file:///Users/test/.bb/workspaces/thr_1/output/Corrected%20package.pdf",
    );
    fireEvent.click(link);
    expect(openFile).toHaveBeenCalledWith({
      path: FILE_PATH,
      lineRange: null,
      openTargetId: null,
    });
    fireEvent.contextMenu(link);
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(copyPath).toHaveBeenCalledOnce();
  });

  it("resolves relative citations on the thread host and leaves external URLs literal", () => {
    const openFile = vi.fn(() => true);
    render(
      <MemoryRouter>
        <TooltipProvider>
          {preview(
            ':codex-file-citation{path="output/report.docx" purpose="output"}\n\n:codex-file-citation{path="https://example.com/report.pdf"}',
            openFile,
          )}
        </TooltipProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: "report.docx" }));
    expect(openFile).toHaveBeenCalledWith({
      path: "/Users/test/.bb/workspaces/thr_1/output/report.docx",
      lineRange: null,
      openTargetId: null,
    });
    expect(screen.getAllByRole("link")).toHaveLength(1);
    expect(
      screen.getByText(
        ':codex-file-citation{path="https://example.com/report.pdf"}',
      ),
    ).toBeTruthy();
  });

  it("appends a follow-up to the latest matching draft without losing mentions or attachments", () => {
    let draft: PromptDraftState = emptyPromptDraftState();
    const focus = vi.fn();
    const setDraft = vi.fn((next: PromptDraftState) => {
      draft = next;
    });
    render(
      <TooltipProvider>
        <MessageFollowupProvider
          threadId="thr_1"
          getCurrent={() => draft}
          setDraft={setDraft}
          focus={focus}
        >
          {preview(FOLLOWUP)}
        </MessageFollowupProvider>
      </TooltipProvider>,
    );
    expect(setDraft).not.toHaveBeenCalled();
    draft = {
      text: "Keep @context",
      mentions: [
        {
          start: 5,
          end: 13,
          resource: {
            kind: "thread",
            threadId: "thr_other",
            projectId: "proj_personal",
            label: "context",
          },
        },
      ],
      attachments: [
        {
          type: "localFile",
          path: FILE_PATH,
          name: "Corrected package.pdf",
          mimeType: "application/pdf",
          sizeBytes: 1200,
        },
      ],
    };
    const { mentions, attachments } = draft;
    fireEvent.click(
      screen.getByRole("button", { name: "Review final wording" }),
    );
    expect(draft.text).toBe(
      "Keep @context\n\nHelp me review the corrected package before sending it.",
    );
    expect(draft.mentions).toBe(mentions);
    expect(draft.attachments).toBe(attachments);
    expect(focus).toHaveBeenCalledOnce();
  });

  it("does not write to a different thread's composer", () => {
    const setDraft = vi.fn();
    render(
      <TooltipProvider>
        <MessageFollowupProvider
          threadId="thr_other"
          getCurrent={emptyPromptDraftState}
          setDraft={setDraft}
          focus={vi.fn()}
        >
          {preview(FOLLOWUP)}
        </MessageFollowupProvider>
      </TooltipProvider>,
    );
    const button = screen.getByRole("button", { name: "Review final wording" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(setDraft).not.toHaveBeenCalled();
  });

  it("renders adjacent controls in prose and lists without nesting block elements or losing labels", () => {
    let draft = emptyPromptDraftState();
    const { container } = render(
      <MemoryRouter>
        <TooltipProvider>
          <MessageFollowupProvider
            threadId="thr_1"
            getCurrent={() => draft}
            setDraft={(next) => {
              draft = next;
            }}
            focus={vi.fn()}
          >
            {preview(
              `${FILE_CITATION}\n${FOLLOWUP}\n:codex-followup[Make it **shorter**]{prompt="Keep &quot;the summary&quot; &amp; shorten it."}\n\n- :codex-followup[Review details]{prompt="Review the details."}`,
            )}
          </MessageFollowupProvider>
        </TooltipProvider>
      </MemoryRouter>,
    );
    expect(
      screen.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Review final wording", "Make it shorter", "Review details"]);
    expect(
      container.querySelector("p p, p div, a button, button button"),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Make it shorter" }));
    expect(draft.text).toBe('Keep "the summary" & shorten it.');
  });

  it("keeps code, incomplete attributes, empty prompts, and nested link directives literal", () => {
    const content = [
      `\`${FOLLOWUP}\``,
      `\n\n\`\`\`\n${FILE_CITATION}\n\`\`\``,
      '\n\n:codex-followup[Incomplete]{prompt="still streaming',
      '\n\n:codex-followup[Empty]{prompt=" "}',
      `\n\n[${FOLLOWUP}](https://example.com)`,
    ].join("");
    const { container } = render(
      <TooltipProvider>{preview(content)}</TooltipProvider>,
    );
    expect(screen.queryByRole("button", { name: "Incomplete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Empty" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Review final wording" }),
    ).toBeNull();
    expect(
      screen.queryByRole("link", { name: "Corrected package.pdf" }),
    ).toBeNull();
    expect(container.textContent).toContain(
      ':codex-followup[Incomplete]{prompt="still streaming',
    );
  });

  it("preserves unrelated container syntax without rendering plugins", () => {
    const { container } = render(
      <ConversationMessageContent
        {...MESSAGE}
        role="assistant"
        text={":::note\nKeep this literal\n:::"}
        streaming={false}
        attachments={null}
        showActions={false}
        mobileActionDisplay="inline"
      />,
    );
    expect(container.textContent).toContain(":::note");
    expect(container.textContent).toContain("Keep this literal");
    expect(container.textContent).toMatch(/:::$/u);
  });

  it("renders stored and streaming assistant messages without any directive plugin installed", () => {
    const message = (text: string, streaming: boolean) => (
      <TooltipProvider>
        <ConversationMessageContent
          {...MESSAGE}
          projectId="proj_personal"
          role="assistant"
          text={text}
          attachments={null}
          showActions={false}
          mobileActionDisplay="inline"
          streaming={streaming}
        />
      </TooltipProvider>
    );
    const { rerender } = render(
      message(':codex-followup[Review final wording]{prompt="Help me', true),
    );
    expect(
      screen.queryByRole("button", { name: "Review final wording" }),
    ).toBeNull();
    rerender(message(FOLLOWUP, true));
    expect(
      screen.getByRole("button", { name: "Review final wording" }),
    ).toBeTruthy();
    rerender(message(FOLLOWUP, false));
    expect(
      screen.getByRole("button", { name: "Review final wording" }),
    ).toBeTruthy();
  });
});
