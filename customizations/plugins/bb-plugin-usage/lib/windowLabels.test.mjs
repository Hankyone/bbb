import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { shortWindowLabel } from "./windowLabels.ts";

describe("shortWindowLabel", () => {
  it("keeps Cursor plan vs on-demand readable", () => {
    const siblings = ["Plan usage", "On-demand spend"];
    assert.equal(shortWindowLabel("Plan usage", siblings), "Plan");
    assert.equal(shortWindowLabel("On-demand spend", siblings), "On-demand");
  });

  it("distinguishes Antigravity weekly pools", () => {
    const siblings = [
      "Gemini Models · Weekly Limit Remaining",
      "Claude and GPT models · Weekly Limit Remaining",
    ];
    assert.equal(shortWindowLabel(siblings[0], siblings), "Gemini");
    assert.equal(shortWindowLabel(siblings[1], siblings), "Claude");
  });

  it("keeps single-period rows as day/wk", () => {
    assert.equal(shortWindowLabel("Weekly limit", ["Weekly limit"]), "wk");
    assert.equal(shortWindowLabel("Daily quota", ["Daily quota", "Weekly quota"]), "day");
    assert.equal(shortWindowLabel("Weekly quota", ["Daily quota", "Weekly quota"]), "wk");
  });
});
