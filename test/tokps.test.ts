import { accumulateActiveMs, estimateTokPerSec, sessionAverage, tokensFromChars } from "../extensions/tok-per-second.ts";
import assert from "node:assert";

// 1s window, 400 chars ≈ 100 tokens
assert.equal(estimateTokPerSec(400, 1000), 100);
// 2s window, 800 chars ≈ 200 tokens
assert.equal(estimateTokPerSec(800, 2000), 100);
// no elapsed time yet → 0, never NaN/Infinity
assert.equal(estimateTokPerSec(0, 0), 0);
assert.equal(estimateTokPerSec(100, 0), 0);

assert.equal(tokensFromChars(400), 100);
assert.equal(tokensFromChars(0), 0);

// session average: 50 tokens + 100 streaming tokens, over 2s + 1s
assert.equal(sessionAverage(50, 2000, 100, 1000), 50);
assert.equal(sessionAverage(100, 2000, 100, 0), 200 / 2);
// nothing streamed yet → 0
assert.equal(sessionAverage(0, 0, 0, 0), 0);

// elapsed activo: gaps continuos suman, el hueco por tool execution no
assert.equal(accumulateActiveMs(0, 50), 50);
assert.equal(accumulateActiveMs(1000, 300), 1300);
assert.equal(accumulateActiveMs(1000, 600), 1600);
assert.equal(accumulateActiveMs(1000, 601), 1000); // gap > IDLE_GAP_MS = tool corriendo
assert.equal(accumulateActiveMs(1000, 30_000), 1000); // tool de 30s no diluye el tok/s
// 400 tokens en 4s activos + 60s de tool → 100 tok/s, no 6.7
assert.equal(estimateTokPerSec(1600, accumulateActiveMs(4000, 60_000)), 100);

// un tick de red (<600ms) sigue siendo generación; un silencio de 1s no
assert.equal(accumulateActiveMs(1000, 599), 1599);
assert.equal(accumulateActiveMs(1000, 1000), 1000);
console.log("tokps: all checks passed");