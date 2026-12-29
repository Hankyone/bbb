import { describe, expect, it } from "vitest";
import { FragmentAssembler, fragmentMessage } from "../src/channel.js";

describe("direct link fragments", () => {
  it.each([
    { size: 0, isBinary: false },
    { size: 9, isBinary: true },
    { size: 10, isBinary: true },
    { size: 11, isBinary: false },
    { size: 95, isBinary: true },
  ])(
    "round-trips $size bytes split into 10-byte messages",
    ({ size, isBinary }) => {
      const data = Buffer.from(
        Array.from({ length: size }, (_, index) => index % 256),
      );
      const fragments = fragmentMessage(data, isBinary, 10);
      expect(fragments.every((fragment) => fragment.byteLength <= 10)).toBe(
        true,
      );
      const assembler = new FragmentAssembler();
      const results = fragments.map((fragment) => assembler.push(fragment));
      expect(results.slice(0, -1).every((result) => result === null)).toBe(
        true,
      );
      expect(results.at(-1)).toEqual({ data, isBinary });
    },
  );

  it("rejects an endless run of empty fragments", () => {
    const assembler = new FragmentAssembler(1024);
    const empty = Buffer.from([1]);
    expect(() => {
      for (let index = 0; index < 1_000; index++) assembler.push(empty);
    }).toThrow("message too large");
  });

  it("keeps consecutive messages separate", () => {
    const assembler = new FragmentAssembler();
    const first = fragmentMessage(Buffer.from("abcdefghijklmnop"), false, 6);
    const second = fragmentMessage(Buffer.from([1, 2, 3]), true, 6);
    const outputs = [...first, ...second]
      .map((fragment) => assembler.push(fragment))
      .filter((result) => result !== null);
    expect(outputs).toEqual([
      { data: Buffer.from("abcdefghijklmnop"), isBinary: false },
      { data: Buffer.from([1, 2, 3]), isBinary: true },
    ]);
  });
});
