// Unit test for the stem worker's chunked overlap-add core using the demo (band-split) runner.
// Run: node tests/stems-core.test.js
const { SEG, separateChunked, demoRunner } = require("../stems/stem-worker.js");
(async () => {
  const sr = 44100, N = sr * 20, L = new Float32Array(N), R = new Float32Array(N);
  for (let i = 0; i < N; i++) { L[i] = 0.3 * Math.sin(2 * Math.PI * 110 * i / sr) + 0.2 * Math.sin(2 * Math.PI * 1500 * i / sr) + 0.1 * Math.sin(2 * Math.PI * 9000 * i / sr); R[i] = L[i] * 0.8 }
  let calls = 0, last = 0; const run = demoRunner();
  const out = await separateChunked({ mix: [L, R], stemIds: ["low", "mid", "high"], runSegment: async (a, b) => { calls++; return run(a, b) }, onProgress: f => last = f });
  let maxErr = 0, nan = 0;
  for (let i = 0; i < N; i++) { const s = out.low[0][i] + out.mid[0][i] + out.high[0][i]; if (!isFinite(s)) nan++; maxErr = Math.max(maxErr, Math.abs(s - L[i])) }
  console.log({ samples: N, segments: calls, expectedSegments: Math.ceil((N - Math.floor(SEG / 4)) / (SEG - Math.floor(SEG / 4))), progressEnd: last, maxSumError: maxErr, nan });
  if (nan || maxErr > 1e-4 || last !== 1) { console.error("FAIL"); process.exit(1) }
  // cancel path
  let threw = false; try { await separateChunked({ mix: [L, R], stemIds: ["low"], runSegment: run, isCancelled: () => true }) } catch (e) { threw = /cancelled/.test(e.message) }
  if (!threw) { console.error("FAIL: cancel"); process.exit(1) }
  console.log("PASS");
})();
