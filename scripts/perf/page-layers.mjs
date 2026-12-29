import {
  closeSync,
  fstatSync,
  ftruncateSync,
  openSync,
  readFileSync,
  readSync,
  writeFileSync,
  writeSync,
} from "node:fs";

const PAGE_BYTES = 4_096;
const PAGES_PER_CHUNK = 2_048;
const CHUNK_BYTES = PAGE_BYTES * PAGES_PER_CHUNK;

function openLayer(path) {
  const { size, pages } = JSON.parse(readFileSync(`${path}.json`, "utf8"));
  return {
    size,
    file: openSync(`${path}.pages`, "r"),
    slots: new Map(pages.map((page, slot) => [page, slot])),
  };
}

function openStack({ source, layers }) {
  const file = openSync(source, "r");
  const opened = layers.map(openLayer);
  return {
    size: opened.at(-1)?.size ?? fstatSync(file).size,
    read(chunk, buffer) {
      buffer.fill(0);
      readSync(file, buffer, 0, CHUNK_BYTES, chunk * CHUNK_BYTES);
      for (const layer of opened) {
        for (let index = 0; index < PAGES_PER_CHUNK; index += 1) {
          const slot = layer.slots.get(chunk * PAGES_PER_CHUNK + index);
          if (slot === undefined) continue;
          readSync(
            layer.file,
            buffer,
            index * PAGE_BYTES,
            PAGE_BYTES,
            slot * PAGE_BYTES,
          );
        }
      }
    },
    close() {
      for (const layer of opened) closeSync(layer.file);
      closeSync(file);
    },
  };
}

function forEachChangedPage({ file, size, stack }, visit) {
  const actual = Buffer.allocUnsafe(CHUNK_BYTES);
  const expected = Buffer.allocUnsafe(CHUNK_BYTES);
  for (let chunk = 0; chunk * CHUNK_BYTES < size; chunk += 1) {
    const start = chunk * CHUNK_BYTES;
    actual.fill(0);
    readSync(file, actual, 0, CHUNK_BYTES, start);
    stack.read(chunk, expected);
    const length = Math.min(CHUNK_BYTES, size - start);
    if (actual.subarray(0, length).equals(expected.subarray(0, length))) {
      continue;
    }
    for (let at = 0; at < length; at += PAGE_BYTES) {
      const end = Math.min(length, at + PAGE_BYTES);
      const now = actual.subarray(at, end);
      const wanted = expected.subarray(at, end);
      if (!now.equals(wanted)) visit((start + at) / PAGE_BYTES, now, wanted);
    }
  }
}

export function captureLayer({ path, source, layers, layer }) {
  const file = openSync(path, "r");
  const output = openSync(`${layer}.pages`, "w");
  const stack = openStack({ source, layers });
  try {
    const { size } = fstatSync(file);
    if (size % PAGE_BYTES !== 0) {
      throw new Error(`${path} is not made of whole pages`);
    }
    const pages = [];
    forEachChangedPage({ file, size, stack }, (page, now) => {
      writeSync(output, now);
      pages.push(page);
    });
    writeFileSync(`${layer}.json`, JSON.stringify({ size, pages }));
    return pages.length * PAGE_BYTES;
  } finally {
    stack.close();
    closeSync(output);
    closeSync(file);
  }
}

export function restorePages({ path, source, layers }) {
  const file = openSync(path, "r+");
  const stack = openStack({ source, layers });
  try {
    if (fstatSync(file).size !== stack.size) ftruncateSync(file, stack.size);
    let written = 0;
    forEachChangedPage(
      { file, size: stack.size, stack },
      (page, _now, wanted) => {
        written += writeSync(file, wanted, 0, wanted.length, page * PAGE_BYTES);
      },
    );
    return written;
  } finally {
    stack.close();
    closeSync(file);
  }
}
