import assert from "node:assert/strict";
import test from "node:test";
import { cpuPercentages, memoryRatio } from "../../src/alerting/adapters.ts";

test("cpuPercentages converts cumulative ns to percentage points", () => {
  const out = cpuPercentages([
    { timestampMs: 1_000, cpuNs: 0 },
    { timestampMs: 2_000, cpuNs: 500_000_000 }, // 0.5s CPU over 1s => 50%
    { timestampMs: 3_000, cpuNs: 1_500_000_000 }, // 1.0s over 1s => 100%
  ]);
  assert.equal(out.length, 2);
  assert.equal(out[0]!.value, 50);
  assert.equal(out[1]!.value, 100);
});

test("cpuPercentages skips counter resets and non-advancing time", () => {
  const out = cpuPercentages([
    { timestampMs: 1_000, cpuNs: 1_000 },
    { timestampMs: 1_000, cpuNs: 1_000 },
    { timestampMs: 2_000, cpuNs: 500 },
  ]);
  assert.equal(out.length, 0);
});

test("memoryRatio normalizes to 0..1 and rejects unknown limits", () => {
  assert.equal(memoryRatio({ timestampMs: 1, usageBytes: 50, limitBytes: 100 }), 0.5);
  assert.equal(memoryRatio({ timestampMs: 1, usageBytes: 50, limitBytes: 0 }), null);
});