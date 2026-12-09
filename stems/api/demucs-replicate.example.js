/* EXAMPLE serverless proxy for the "cloud" stem backend. NOT deployed, NOT wired to anything, NOT tested.
 * Copy to your host's functions dir (Vercel: api/stems.js, Netlify: netlify/functions/stems.js) and adapt.
 * The Replicate token is read from the environment on the SERVER. Never put it in index.html or stems/*.js.
 *
 * TODO(key): set REPLICATE_API_TOKEN in the host's env vars (paid usage — user decision).
 * TODO(version): pin a Demucs model version id from replicate.com (cjwbw/demucs or ryan5453/demucs); inputs differ per model.
 * TODO(storage): Replicate wants a URL (data URLs are limited to ~256 KB). A POSTed WAV must first be put in temp storage
 *                (Vercel Blob / S3 / R2 with a short expiry) and that URL passed as `audio`. Delete it after the job.
 * TODO(limits): body-size / duration limits on your host, auth (so strangers can't spend your credits), rate limiting.
 */
module.exports = async (req, res) => {
  const token = process.env.REPLICATE_API_TOKEN;
  if (!token) return res.status(501).json({ error: "REPLICATE_API_TOKEN not configured" });
  const H = { Authorization: "Bearer " + token, "Content-Type": "application/json" };
  if (req.method === "POST") {
    const audioUrl = await uploadToTempStorage(req); // TODO(storage)
    const r = await fetch("https://api.replicate.com/v1/predictions", { method: "POST", headers: H,
      body: JSON.stringify({ version: "TODO_MODEL_VERSION_ID", input: { audio: audioUrl, model_name: "htdemucs", output_format: "wav" } }) });
    const j = await r.json(); return res.status(r.ok ? 200 : 502).json({ id: j.id });
  }
  const r = await fetch("https://api.replicate.com/v1/predictions/" + encodeURIComponent(req.query.id), { headers: H }), j = await r.json();
  // Map the model's output object to {vocals,drums,bass,other: url}; check the chosen model's output schema (TODO).
  res.json({ status: j.status, stems: j.status === "succeeded" ? j.output : undefined });
};
async function uploadToTempStorage(req) { throw new Error("TODO: implement temp storage upload"); }
