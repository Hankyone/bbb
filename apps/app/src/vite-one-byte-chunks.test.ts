import { describe, expect, it } from "vitest";
import { escapeNonAscii } from "../vite-one-byte-chunks";

function evaluate(code: string): unknown {
  return new Function(`return (${code})`)();
}

describe("escapeNonAscii", () => {
  it.each([
    `"… 😀 é \\\\— \\—"`,
    "`→ ${1 + 1} \\\\→ 😀`",
    `[/[α-ω]+/.exec("xyαβ")[0], /^😀$/u.test("😀"), /\\—/.test("—")]`,
    `({ "é…": 1 })`,
  ])("keeps the value of %s in ASCII source", (code) => {
    const escaped = escapeNonAscii(code);
    expect(escaped).toMatch(/^[\0-\x7f]*$/);
    expect(evaluate(escaped)).toEqual(evaluate(code));
  });

  it("leaves raw templates alone, where an escape would change the text", () => {
    const code = "String.raw`→`";
    expect(escapeNonAscii(code)).toBe(code);
  });
});
