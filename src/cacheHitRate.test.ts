import assert from "node:assert/strict";
import test from "node:test";
import { formatCacheHitRate } from "./cacheHitRate";

test("formatCacheHitRate returns null for non-finite or non-numeric values", () => {
  for (const value of [null, undefined, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, "0.9", {}]) {
    assert.equal(formatCacheHitRate(value, "en-US"), null);
  }
});

test("formatCacheHitRate formats ratios as percentages clamped to [0, 1]", () => {
  assert.equal(formatCacheHitRate(0, "en-US"), "0%");
  assert.equal(formatCacheHitRate(0.78, "en-US"), "78%");
  assert.equal(formatCacheHitRate(0.985, "en-US"), "98.5%");
  assert.equal(formatCacheHitRate(1, "en-US"), "100%");
  assert.equal(formatCacheHitRate(-0.2, "en-US"), "0%");
  assert.equal(formatCacheHitRate(1.5, "en-US"), "100%");
});
