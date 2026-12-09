# Stem Splitter (scaffold — feature flagged)

Splits a mixed track into stems and routes them into the existing Melitia Master chain.
**Off by default.** Open the app with `?stems=1` (or `localStorage.mm_stems="1"`) to load it.

| File | What it is |
|---|---|
| `stem-splitter.js` | UI card, capability probe, backend choice, model download + Cache Storage, stem mixer (mute / solo / gain), "Master this" routing (`sendToMaster` → sets `audioBuffer` exactly like `loadFile`), WAV export (share sheet) |
| `stem-worker.js` | Web Worker: chunked overlap-add core (7.8 s segments, 25 % overlap, cancel, progress) + `demo` backend (band split, **not AI**) + ONNX Runtime Web backend (needs files below) |
| `api/demucs-replicate.example.js` | Example serverless proxy for the cloud option. Not deployed, not tested. Key is read from server env only. |
| `../tests/stems-core.test.js` | Node test of the overlap-add core with the demo runner |

## What works today
Demo backend end-to-end: split → 3 band stems → mute/solo/gain → "Use stem mix as master input" / "Master this" / Save WAV.
Verified in headless Chrome (sum of stems == input, routing enables Master / Smart Master).

## TODO before a real split works (nothing below is in the repo)
1. **Model file** — `htdemucs_fp16weights.onnx` (~166 MB, MIT per its model card), from `StemSplitio/htdemucs-onnx` on Hugging Face.
   Set `CONFIG.modelUrl` in `stem-splitter.js` (host it yourself, e.g. GitHub Release / R2, so the app does not depend on a third party's CDN).
2. **ONNX Runtime Web** — vendor a pinned `onnxruntime-web` build into `stems/vendor/ort/` (`ort.min.js` + its `.wasm`). Do not load from a CDN (offline PWA).
3. **Threads** — multi-threaded WASM needs COOP/COEP headers. GitHub Pages cannot set them; serve from Netlify/Vercel with headers or add a `coi-serviceworker`.
4. **Real-iPad spike** — run a 30 s clip on her iPad (iPadOS 26 Safari has WebGPU; older does not). Measure RAM, time per 7.8 s segment, and tab survival. Tune `maxSecondsOnDevice`.
5. **Cloud fallback** (optional) — deploy a proxy based on `api/demucs-replicate.example.js`, set `REPLICATE_API_TOKEN` in the host's env (paid), pin a model version, add temp storage + auth, then set `CONFIG.remoteEndpoint`.
6. **Memory** — stems are Float32 (4 stems × 2 ch ≈ 8× input size). Consider Int16 storage / OPFS for tracks > ~4 min.
7. Per-stem chains (e.g. VoxBox on the vocals stem only, then re-sum) are not built; today a stem or the stem-mix becomes the single master input.
