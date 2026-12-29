// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { experimental_makeActionContext } from "@get-bb/plugin-sdk/testing";
import { expect, it } from "vitest";
import {
  useMessageActions,
  type MessageActionSource,
} from "./plugin-message-actions";

function source(
  text: string,
  settled: boolean,
  ran: string[],
): MessageActionSource {
  return {
    slots: [
      {
        pluginId: "test",
        generation: 1,
        id: "copy",
        title: "Copy",
        experimental_surfaces: ["thread-view"],
        experimental_placement: "inline",
        experimental_item: ({ message }) => ({
          label: message.experimental_settled ? "Copy" : "Copy so far",
          run: () => {
            ran.push(message.text);
          },
        }),
      },
    ],
    target: {
      message: {
        id: "msg",
        threadId: "thr",
        role: "assistant" as const,
        text,
        sourceSeqEnd: text.length,
        experimental_messageSeq: text.length,
        experimental_settled: settled,
        experimental_attachments: [],
        experimental_imageUrls: [],
      },
      requestEdit: null,
    },
    composerHost: null,
    actionContext: () => experimental_makeActionContext(),
  };
}

it("keeps the same actions while a message streams, and runs them on the latest text", async () => {
  const ran: string[] = [];
  const view = renderHook(
    ({ text, settled }) => useMessageActions(source(text, settled, ran)),
    { initialProps: { text: "Hel", settled: false } },
  );
  const first = view.result.current;

  view.rerender({ text: "Hello", settled: false });
  expect(view.result.current).toBe(first);
  await first[0]?.run("button");
  expect(ran).toEqual(["Hello"]);

  view.rerender({ text: "Hello", settled: true });
  expect(view.result.current.map((action) => action.label)).toEqual(["Copy"]);
});
