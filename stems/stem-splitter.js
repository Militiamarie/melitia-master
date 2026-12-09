/* Melitia Master — Stem Splitter (SCAFFOLD, behind a feature flag)
 * Enable with  ?stems=1  (or localStorage.mm_stems="1"). Nothing here loads otherwise.
 *
 * Backends
 *   demo        three crossover bands, runs today, NOT AI — proves UI / worker / routing / export.
 *   on-device   htdemucs ONNX in stem-worker.js via onnxruntime-web (WebGPU, else WASM).  TODO: model file + ORT vendoring.
 *   cloud       POST to your own serverless proxy (stems/api/*.example.js) that calls hosted Demucs. TODO: endpoint + key (server side only).
 */
(function () {
  "use strict";
  const CONFIG = {
    // TODO(model): URL of htdemucs_fp16weights.onnx (~166 MB, MIT). Host it yourself (GitHub Releases / R2 / S3) or use the Hugging Face
    // URL listed in stems/README.md. Left empty on purpose: until set, the on-device backend is disabled and "demo" is used.
    modelUrl: "",
    ortBase: "stems/vendor/ort/",          // TODO(vendor): onnxruntime-web files go here (not checked in)
    // TODO(key): URL of YOUR serverless proxy, e.g. "/api/stems". The Replicate/other API key lives in that function's env, never here.
    remoteEndpoint: "",
    maxSecondsOnDevice: 480,               // TODO(calibrate on a real iPad): 4 stems x 2 ch x float32 ~ 8x the input size in RAM
    modelCache: "mm-stem-models-v1"
  };
  const $ = (id) => document.getElementById(id);
  const S = { worker: null, backend: null, stems: null, labels: {}, gains: {}, mute: {}, solo: null, busy: false, reqId: 0, cancelId: null };

  // ---------- capability probe ----------
  function capabilities() {
    return { worker: typeof Worker !== "undefined", webgpu: !!(navigator.gpu), isolated: !!self.crossOriginIsolated, memGB: navigator.deviceMemory || null,
      cores: navigator.hardwareConcurrency || null };
  }
  function backendChoices() {
    const c = capabilities(), list = [{ id: "demo", label: "Demo split (frequency bands, not AI)", ok: c.worker }];
    list.push({ id: "on-device", label: "On-device AI (Demucs) — private" + (c.webgpu ? " · WebGPU" : " · WASM (slow)"), ok: c.worker && !!CONFIG.modelUrl,
      why: !CONFIG.modelUrl ? "model file not configured yet" : "" });
    list.push({ id: "cloud", label: "Cloud AI (Demucs) — uploads audio", ok: !!CONFIG.remoteEndpoint, why: !CONFIG.remoteEndpoint ? "endpoint not configured yet" : "" });
    return list;
  }

  // ---------- helpers ----------
  function resampleTo(buffer, sr) {
    if (buffer.sampleRate === sr) return Promise.resolve(buffer);
    const off = new OfflineAudioContext(2, Math.ceil(buffer.duration * sr), sr), src = off.createBufferSource();
    src.buffer = buffer; src.connect(off.destination); src.start(0); return off.startRendering();
  }
  function toBuffer(chs, sr) { const b = new AudioBuffer({ length: chs[0].length, numberOfChannels: 2, sampleRate: sr }); b.copyToChannel(chs[0], 0); b.copyToChannel(chs[1], 1); return b }
  async function fetchModel(url, onFrac) { // streams with progress, caches in Cache Storage (cross-origin: not touched by sw.js)
    const cache = await caches.open(CONFIG.modelCache), hit = await cache.match(url);
    if (hit) { onFrac(1); return hit.arrayBuffer() }
    const res = await fetch(url); if (!res.ok) throw new Error("model download failed: HTTP " + res.status);
    const total = +res.headers.get("content-length") || 0, rd = res.body.getReader(), parts = []; let got = 0;
    for (;;) { const r = await rd.read(); if (r.done) break; parts.push(r.value); got += r.value.length; if (total) onFrac(got / total) }
    const blob = new Blob(parts); try { await cache.put(url, new Response(blob)) } catch (e) { /* quota: fine, just not cached */ }
    return blob.arrayBuffer();
  }
  function ensureWorker() { if (!S.worker) S.worker = new Worker("stems/stem-worker.js"); return S.worker }
  function workerCall(msg, transfer, onMsg) {
    return new Promise((resolve, reject) => {
      const w = ensureWorker();
      w.onmessage = (ev) => { const m = ev.data; if (m.type === "error") reject(new Error(m.message)); else if (m.type === "progress") onMsg && onMsg(m); else resolve(m) };
      w.onerror = (e) => reject(new Error(e.message || "worker error"));
      w.postMessage(msg, transfer || []);
    });
  }

  // ---------- backends ----------
  async function runLocal(backend, mix, sr, progress) {
    const w = ensureWorker(); let model = null, wb = backend;
    if (backend === "on-device") { progress(0, "Downloading model…"); model = await fetchModel(CONFIG.modelUrl, f => progress(f * 0.2, "Downloading model " + Math.round(f * 100) + "%")); wb = capabilities().webgpu ? "ort-webgpu" : "ort-wasm" }
    else wb = "demo";
    progress(0.2, "Starting engine…");
    const ready = await workerCall({ type: "init", backend: wb, model, ortBase: CONFIG.ortBase }, model ? [model] : []);
    const id = ++S.reqId; S.cancelId = id;
    const res = await workerCall({ type: "separate", id, channels: mix, sampleRate: sr }, mix.map(a => a.buffer), m => progress(0.2 + 0.8 * m.frac, "Separating " + Math.round(m.frac * 100) + "%"));
    return { stemIds: ready.stemIds, labels: ready.labels, stems: res.stems, sampleRate: res.sampleRate };
  }
  async function runCloud(buffer, progress) {
    // TODO(key/endpoint): unverified client for the proxy in stems/api/demucs-replicate.example.js.
    //   POST  <endpoint>            body: audio/wav           -> {id}
    //   GET   <endpoint>?id=<id>    -> {status:"starting|processing|succeeded|failed", stems?:{vocals:url,drums:url,bass:url,other:url}}
    progress(0.05, "Uploading…");
    const wav = bufferToWavBlob(buffer), r = await fetch(CONFIG.remoteEndpoint, { method: "POST", headers: { "Content-Type": "audio/wav" }, body: wav });
    if (!r.ok) throw new Error("cloud split failed: HTTP " + r.status); const { id } = await r.json();
    for (let i = 0; i < 180; i++) {
      await new Promise(rs => setTimeout(rs, 2000)); const j = await (await fetch(CONFIG.remoteEndpoint + "?id=" + encodeURIComponent(id))).json();
      progress(0.1 + 0.8 * Math.min(1, i / 60), "Cloud: " + j.status);
      if (j.status === "failed") throw new Error("cloud split failed");
      if (j.status === "succeeded") {
        const ctx = new (window.AudioContext || window.webkitAudioContext)(), out = {}, ids = Object.keys(j.stems);
        for (const k of ids) { const ab = await (await fetch(j.stems[k])).arrayBuffer(); const b = await ctx.decodeAudioData(ab); out[k] = [b.getChannelData(0).slice(), (b.numberOfChannels > 1 ? b.getChannelData(1) : b.getChannelData(0)).slice()]; S.cloudRate = b.sampleRate }
        ctx.close(); return { stemIds: ids, labels: ids.map(k => k[0].toUpperCase() + k.slice(1)), stems: out, sampleRate: S.cloudRate };
      }
    }
    throw new Error("cloud split timed out");
  }

  // ---------- routing into the mastering chain ----------
  function mixStems(ids) { // sum of non-muted stems with gains (solo wins)
    const first = S.stems[ids[0]], len = first.length, chs = [new Float32Array(len), new Float32Array(len)];
    ids.forEach(id => { if (S.solo ? S.solo !== id : S.mute[id]) return; const g = Math.pow(10, (S.gains[id] || 0) / 20), b = S.stems[id]; for (let c = 0; c < 2; c++) { const o = chs[c], s = b.getChannelData(c); for (let i = 0; i < len; i++) o[i] += s[i] * g } });
    return toBuffer(chs, first.sampleRate);
  }
  function sendToMaster(buffer, label) { // same state transitions as loadFile() in index.html, minus decoding
    if (typeof stopImmersivePreview === "function") stopImmersivePreview(false);
    player.pause(); playBtn.textContent = "Play"; audioBuffer = buffer; fileName.textContent = label; fileName.classList.add("has");
    masterBtn.disabled = false; autoBtn.disabled = false; if (typeof setSmartEnabled === "function") setSmartEnabled(true); actions.classList.add("hidden");
    setStatus("Ready · " + label + " · " + buffer.sampleRate + " Hz · " + buffer.duration.toFixed(1) + "s");
  }
  async function saveWav(buffer, name) {
    const blob = bufferToWavBlob(buffer), file = new File([blob], name, { type: "audio/wav" });
    try { if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: name }); return } } catch (e) { if (e && e.name === "AbortError") return }
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }

  // ---------- UI ----------
  function renderStems() {
    const box = $("stemRows"); box.innerHTML = "";
    Object.keys(S.stems).forEach(id => {
      const row = document.createElement("div"); row.className = "flag-row"; row.style.cssText = "flex-wrap:wrap;gap:8px";
      row.innerHTML = '<span style="min-width:120px">' + S.labels[id] + '</span>' +
        '<button type="button" class="toggle tool-toggle on" data-a="mute">On</button><button type="button" class="toggle tool-toggle" data-a="solo">Solo</button>' +
        '<input type="range" min="-24" max="6" step="0.5" value="0" style="flex:1;min-width:120px" aria-label="' + S.labels[id] + ' gain">' +
        '<button type="button" class="ghost small" data-a="use" style="width:auto;padding:9px 12px">Master this</button><button type="button" class="ghost small" data-a="dl" style="width:auto;padding:9px 12px">Save WAV</button>';
      row.querySelector("input").oninput = e => { S.gains[id] = +e.target.value };
      row.onclick = e => { const a = e.target.dataset && e.target.dataset.a; if (!a) return;
        if (a === "mute") { S.mute[id] = !S.mute[id]; e.target.classList.toggle("on", !S.mute[id]); e.target.textContent = S.mute[id] ? "Muted" : "On" }
        if (a === "solo") { S.solo = S.solo === id ? null : id; box.querySelectorAll('[data-a="solo"]').forEach(b => b.classList.remove("on")); if (S.solo) e.target.classList.add("on") }
        if (a === "use") sendToMaster(S.stems[id], S.labels[id] + " stem");
        if (a === "dl") saveWav(S.stems[id], "melitia_stem_" + id + ".wav") };
      box.appendChild(row);
    });
    $("stemMixBtn").classList.remove("hidden");
  }
  async function go() {
    if (S.busy) return; if (typeof audioBuffer === "undefined" || !audioBuffer) { setStatus("Upload a mix first.", "err"); return }
    const backend = $("stemBackend").value, ui = $("stemProg"), say = (f, t) => { ui.value = f; $("stemMsg").textContent = t };
    const secs = audioBuffer.duration; if (backend === "on-device" && secs > CONFIG.maxSecondsOnDevice) { say(0, "Track is " + Math.round(secs) + " s; on-device limit is " + CONFIG.maxSecondsOnDevice + " s (memory). Use Cloud or trim."); return }
    S.busy = true; $("stemGo").disabled = true; $("stemCancel").classList.remove("hidden");
    try {
      let r;
      if (backend === "cloud") r = await runCloud(audioBuffer, say);
      else { const b44 = await resampleTo(audioBuffer, 44100); const mix = [b44.getChannelData(0).slice(), (b44.numberOfChannels > 1 ? b44.getChannelData(1) : b44.getChannelData(0)).slice()]; r = await runLocal(backend, mix, 44100, say) }
      S.stems = {}; S.labels = {}; S.gains = {}; S.mute = {}; S.solo = null;
      r.stemIds.forEach((id, k) => { S.stems[id] = toBuffer(r.stems[id], r.sampleRate); S.labels[id] = r.labels[k]; r.stems[id] = null });
      renderStems(); say(1, "Done · " + r.stemIds.length + " stems" + (backend === "demo" ? " (demo bands — not AI)" : ""));
    } catch (e) { say(0, /cancelled/.test(e.message) ? "Cancelled" : "Failed: " + e.message) }
    S.busy = false; $("stemGo").disabled = false; $("stemCancel").classList.add("hidden");
  }
  function mount() {
    const card = document.createElement("div"); card.className = "card"; card.id = "stemCard";
    card.innerHTML = '<div class="imm-head"><label class="section">Stem Splitter</label><span class="imm-badge">beta · flag on</span></div>' +
      '<select id="stemBackend" style="width:100%;padding:12px;border-radius:12px;background:rgba(28,25,23,.85);color:inherit;border:1px solid var(--line);margin-bottom:10px"></select>' +
      '<p class="hint" id="stemHint"></p>' +
      '<div class="btn-row"><button class="primary" id="stemGo" type="button">Split stems</button><button class="ghost hidden" id="stemCancel" type="button">Cancel</button></div>' +
      '<progress id="stemProg" max="1" value="0" style="width:100%"></progress><p class="hint" id="stemMsg"></p><div id="stemRows"></div>' +
      '<button class="ghost small hidden" id="stemMixBtn" type="button">Use stem mix (mute / solo / gain) as master input</button>';
    const first = document.querySelector("body > .card"); first.parentNode.insertBefore(card, first.nextSibling);
    const sel = $("stemBackend"); backendChoices().forEach(b => { const o = document.createElement("option"); o.value = b.id; o.textContent = b.label + (b.ok ? "" : " — " + b.why); o.disabled = !b.ok; sel.appendChild(o) });
    sel.value = "demo"; const c = capabilities();
    $("stemHint").textContent = "WebGPU: " + (c.webgpu ? "yes" : "no") + " · cross-origin isolated (threads): " + (c.isolated ? "yes" : "no") + ". Splits at 44.1 kHz; stems stay in this tab.";
    $("stemGo").onclick = go;
    $("stemCancel").onclick = () => { if (S.worker && S.cancelId) S.worker.postMessage({ type: "cancel", id: S.cancelId }) };
    $("stemMixBtn").onclick = () => sendToMaster(mixStems(Object.keys(S.stems)), "Stem mix");
  }
  window.mmStems = { CONFIG, capabilities, backendChoices, sendToMaster, state: S };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", mount); else mount();
})();
