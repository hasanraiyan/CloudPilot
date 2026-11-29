import test from "node:test";
import assert from "node:assert/strict";
import { createObservationHistory } from "../history.mjs";

const a = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const initial = 1_700_000_000_000;
const path = (runtime, from, to) => `/internal/docker-history/${runtime}/${from}/${to}`;

test("bounds history, scopes reads to runtime, and discards duplicates and out-of-order samples", async () => {
  let now = initial;
  let row;
  const history = createObservationHistory(async () => row ? [row] : [], () => now);
  for (let sequence = 1; sequence <= 125; sequence++) {
    now++;
    row = { slot: 1, sequence, collectedAtMs: now, runtimeInstanceId: sequence === 10 ? b : a };
    await history.sample();
  }
  await history.sample();
  row = { ...row, sequence: 124, collectedAtMs: ++now };
  await history.sample();
  row = undefined;
  await history.sample();
  const result = history.read(path(a, initial, now));
  assert.equal(result.length, 119);
  assert.equal(result[0].sequence, 6);
  assert.equal(result.at(-1).sequence, 125);
  assert.deepEqual(history.read(path(b, initial, now)).map((entry) => entry.sequence), [10]);
  assert.equal(history.read(path(a, initial, now + 1)), undefined);
  now += 1_200_001;
  assert.deepEqual(history.read(path(a, now - 1_200_000, now)), []);
  await history.stop();
});
