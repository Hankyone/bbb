// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { touchesOutsideTimeline } from "./timelineMutations";

const OPTIONS = { childList: true, subtree: true, characterData: true };

function recordChanges(change: () => void): MutationRecord[] {
  const observer = new MutationObserver(() => {});
  observer.observe(document.body, OPTIONS);
  change();
  const records = observer.takeRecords();
  observer.disconnect();
  return records;
}

describe("touchesOutsideTimeline", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("ignores text streamed into a conversation row", () => {
    document.body.innerHTML =
      '<div data-timeline-row-id="row_1"><p>Hello</p></div>';
    const paragraph = document.querySelector("p")!;
    const records = recordChanges(() => {
      (paragraph.firstChild as Text).data = "Hello there";
      paragraph.append(document.createElement("span"));
    });
    expect(records).toHaveLength(2);
    expect(touchesOutsideTimeline(records)).toBe(false);
  });

  it("notices a menu opening while text streams", () => {
    document.body.innerHTML =
      '<div data-timeline-row-id="row_1"><p>Hello</p></div>';
    const records = recordChanges(() => {
      (document.querySelector("p")!.firstChild as Text).data = "Hello there";
      document.body.append(document.createElement("menu"));
    });
    expect(touchesOutsideTimeline(records)).toBe(true);
  });

  it("notices a new conversation row", () => {
    document.body.innerHTML = "<main></main>";
    const records = recordChanges(() => {
      document.querySelector("main")!.innerHTML =
        '<div data-timeline-row-id="row_1"></div>';
    });
    expect(touchesOutsideTimeline(records)).toBe(true);
  });
});
