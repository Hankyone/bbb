import assert from "node:assert/strict";
import {
  createRefreshFlag,
  isFreshFlag,
  shouldReloadWindow,
  tokenFromPayload,
  TOKEN_TTL_MS,
} from "./refresh.ts";

{
  const flag = createRefreshFlag(1_000);
  assert.equal(typeof flag.token, "string");
  assert.ok(flag.token.length > 4);
  assert.equal(flag.at, 1_000);
  assert.equal(isFreshFlag(flag, 1_000), true);
  assert.equal(isFreshFlag(flag, 1_000 + TOKEN_TTL_MS), true);
  assert.equal(isFreshFlag(flag, 1_000 + TOKEN_TTL_MS + 1), false);
  assert.equal(isFreshFlag(null, 1_000), false);
}

{
  assert.equal(shouldReloadWindow("abc", null), true);
  assert.equal(shouldReloadWindow("abc", "def"), true);
  assert.equal(shouldReloadWindow("abc", "abc"), false);
  assert.equal(shouldReloadWindow(null, null), false);
}

{
  assert.equal(tokenFromPayload({ token: "abc", at: 1 }), "abc");
  assert.equal(tokenFromPayload({ token: null }), null);
  assert.equal(tokenFromPayload(null), null);
  assert.equal(tokenFromPayload("abc"), null);
}

console.log("refresh tests passed");
