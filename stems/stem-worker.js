/* Melitia Master — Stem Splitter Web Worker (SCAFFOLD)
 *
 * Runs OFF the main thread so the UI and the live-preview AudioContext never stall while a model runs.
 * Classic worker (importScripts) so onnxruntime-web's UMD build can be loaded from stems/vendor/.
 *
 * Messages  main -> worker
 *   {type:"init",   backend:"demo"|"ort-webgpu"|"ort-wasm", model?:ArrayBuffer (transferred), ortBase?:string, stemIds?:string[]}
 *   {type:"separate", id, channels:[Float32Array,Float32Array], sampleRate:44100}   (channels are transferred)
 *   {type:"cancel", id}
 * Messages  worker -> main
 *   {type:"ready", backend, stemIds, labels}
 *   {type:"progress", id, phase:"init"|"separate", frac, msg}
 *   {type:"result", id, sampleRate, stems:{[stemId]:[Float32Array,Float32Array]}}   (buffers transferred)
 *   {type:"error", id?, message}
 *
 * Model contract (htdemucs ONNX, e.g. StemSplitio/htdemucs-onnx, MIT): input "mix" float32 [1,2,343980] @44.1 kHz,
 * output "stems" float32 [1,4,2,343980] ordered [drums, bass, other, vocals]. Fixed 7.8 s segments -> overlap-add.
 * Verified against the published model card only; NOT run end-to-end in this repo (no model file is checked in).
 */
"use strict";
const SEG = 343980;                    // samples per model segment (7.8 s @ 44.1 kHz)
const HTDEMUCS_STEMS = ["drums", "bass", "other", "vocals"];
const LABELS = { drums: "Drums", bass: "Bass", other: "Other", vocals: "Vocals", low: "Low band (demo)", mid: "Mid band (demo)", high: "High band (demo)" };

// ---- pure core (also unit-tested in Node: tests/stems-core.test.js) ----
function makeWindow(seg, overlap) { const w = new Float32Array(seg).fill(1); for (let i = 0; i < overlap; i++) { const v = (i + 1) / (overlap + 1); w[i] = v; w[seg - 1 - i] = v } return w }

/** Chunked overlap-add. runSegment(L,R) -> Promise<{[stemId]:[Float32Array,Float32Array]}> for exactly `seg` samples. */
async function separateChunked(opt) {
  const mix = opt.mix, seg = opt.seg || SEG, overlap = opt.overlap == null ? Math.floor(seg / 4) : opt.overlap, ids = opt.stemIds;
  const total = mix[0].length, stride = seg - overlap, n = Math.max(1, Math.ceil(Math.max(0, total - overlap) / stride));
  const out = {}; ids.forEach(id => out[id] = [new Float32Array(total), new Float32Array(total)]);
  const weight = new Float32Array(total), win = makeWindow(seg, overlap), L = new Float32Array(seg), R = new Float32Array(seg);
  for (let k = 0; k < n; k++) {
    if (opt.isCancelled && opt.isCancelled()) throw new Error("cancelled");
    const s = k * stride, e = Math.min(s + seg, total), len = e - s;
    L.fill(0); R.fill(0); L.set(mix[0].subarray(s, e)); R.set(mix[1].subarray(s, e));
    const res = await opt.runSegment(L, R);
    for (const id of ids) { const o = out[id], r = res[id]; for (let i = 0; i < len; i++) { const w = win[i]; o[0][s + i] += r[0][i] * w; o[1][s + i] += r[1][i] * w } }
    for (let i = 0; i < len; i++) weight[s + i] += win[i];
    if (opt.onProgress) opt.onProgress((k + 1) / n);
  }
  for (const id of ids) { const o = out[id]; for (let i = 0; i < total; i++) { const d = Math.max(weight[i], 1e-8); o[0][i] /= d; o[1][i] /= d } }
  return out;
}

// ---- demo backend: three crossover bands (NOT AI). Lets the UI / routing / export be exercised without a model. ----
function demoRunner() {
  const sr = 44100, a = f => 1 - Math.exp(-2 * Math.PI * f / sr);
  return async function (L, R) {
    const res = { low: [new Float32Array(L.length), new Float32Array(L.length)], mid: [new Float32Array(L.length), new Float32Array(L.length)], high: [new Float32Array(L.length), new Float32Array(L.length)] };
    [L, R].forEach((x, c) => {
      let l1 = 0, l2 = 0; const a1 = a(250), a2 = a(3500);
      for (let i = 0; i < x.length; i++) { l1 += a1 * (x[i] - l1); l2 += a2 * (x[i] - l2); res.low[c][i] = l1; res.mid[c][i] = l2 - l1; res.high[c][i] = x[i] - l2 }
    });
    return res;
  };
}

// ---- ONNX Runtime Web backend (needs the model bytes + stems/vendor/ort/ort.min.js — neither is in the repo) ----
async function ortRunner(backend, modelBytes, ortBase) {
  // TODO(vendor): add onnxruntime-web (dist/ort.min.js + the .wasm/.mjs files it references) under stems/vendor/ort/
  //               and pass ortBase="stems/vendor/ort/". Pin the version; do NOT load from a CDN at runtime (offline PWA).
  if (typeof ort === "undefined") importScripts(ortBase + "ort.min.js");
  ort.env.wasm.wasmPaths = ortBase;
  // Multi-threaded WASM needs SharedArrayBuffer => cross-origin isolation (COOP/COEP). GitHub Pages cannot set those
  // headers (TODO: Netlify/Vercel headers, or a coi-serviceworker shim). Without it, single thread (slow).
  ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(4, self.navigator.hardwareConcurrency || 4) : 1;
  if (!modelBytes) throw new Error("TODO: model file missing — download htdemucs_fp16weights.onnx (see stems/README.md) and pass it in `init`");
  const providers = backend === "ort-webgpu" ? ["webgpu", "wasm"] : ["wasm"];
  const session = await ort.InferenceSession.create(new Uint8Array(modelBytes), { executionProviders: providers, graphOptimizationLevel: "all" });
  return async function (L, R) {
    const buf = new Float32Array(2 * SEG); buf.set(L, 0); buf.set(R, SEG);
    const out = await session.run({ mix: new ort.Tensor("float32", buf, [1, 2, SEG]) });
    const d = out.stems.data, res = {};
    HTDEMUCS_STEMS.forEach((id, k) => { const o = k * 2 * SEG; res[id] = [d.slice(o, o + SEG), d.slice(o + SEG, o + 2 * SEG)] });
    return res;
  };
}

if (typeof module !== "undefined") module.exports = { SEG, makeWindow, separateChunked, demoRunner, HTDEMUCS_STEMS };

if (typeof self !== "undefined" && typeof importScripts === "function") {
  let runner = null, backendName = null, stemIds = null; const cancelled = new Set();
  self.onmessage = async (ev) => {
    const m = ev.data;
    try {
      if (m.type === "init") {
        if (m.backend === "demo") { runner = demoRunner(); stemIds = ["low", "mid", "high"] }
        else { runner = await ortRunner(m.backend, m.model, m.ortBase || "vendor/ort/"); stemIds = HTDEMUCS_STEMS }
        backendName = m.backend;
        self.postMessage({ type: "ready", backend: backendName, stemIds, labels: stemIds.map(i => LABELS[i]) });
      } else if (m.type === "cancel") cancelled.add(m.id);
      else if (m.type === "separate") {
        if (!runner) throw new Error("not initialised");
        const stems = await separateChunked({ mix: m.channels, stemIds, runSegment: runner, isCancelled: () => cancelled.has(m.id),
          onProgress: f => self.postMessage({ type: "progress", id: m.id, phase: "separate", frac: f }) });
        const transfer = []; stemIds.forEach(id => stems[id].forEach(a => transfer.push(a.buffer)));
        self.postMessage({ type: "result", id: m.id, sampleRate: m.sampleRate, stems }, transfer);
      }
    } catch (e) { self.postMessage({ type: "error", id: m && m.id, message: String(e && e.message || e) }) }
  };
}
