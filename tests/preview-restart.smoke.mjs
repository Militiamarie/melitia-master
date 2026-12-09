// Headless-Chrome smoke test: simulates dragging a control during live preview and checks the output for silent gaps.
// Usage: python3 -m http.server 8811 & ; node tests/preview-restart.smoke.mjs http://localhost:8811/index.html  (needs puppeteer-core + google-chrome)
import puppeteer from 'puppeteer-core';
const url=process.argv[2];
const b=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--autoplay-policy=no-user-gesture-required','--disable-gpu']});
const p=await b.newPage();const errs=[];p.on('pageerror',e=>errs.push(String(e)));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto(url,{waitUntil:'load'});
const res=await p.evaluate(async()=>{
  const sr=48000,N=sr*20,buf=new AudioBuffer({length:N,numberOfChannels:2,sampleRate:sr});
  for(let c=0;c<2;c++){const d=buf.getChannelData(c);for(let i=0;i<N;i++)d[i]=0.25*Math.sin(2*Math.PI*440*i/sr)+0.1*Math.sin(2*Math.PI*1000*i/sr)}
  audioBuffer=buf;
  tools.eq.on=true;tools.sat.on=true;immersive.enabled=false;
  const t0=performance.now();
  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  await startImmersivePreview();
  const ctx=pv.ctx;
  // recorder on the final output
  const rec=ctx.createScriptProcessor(4096,2,2),chunks=[];const sink=ctx.createGain();sink.gain.value=0;
  rec.onaudioprocess=e=>{chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)))};
  pv.tail.me.connect(rec);rec.connect(sink);sink.connect(ctx.destination);
  await sleep(1500);
  const info={rate:ctx.sampleRate,bufRate:buf.sampleRate,baseLatency:ctx.baseLatency,outputLatency:ctx.outputLatency,mode:pv.tail.mode};
  // simulate dragging controls: 6 restarts, 700 ms apart
  for(let k=0;k<6;k++){tools.sat.drive=20+k*10;restartPreviewSoon();await sleep(700)}
  await sleep(500);
  const all=new Float32Array(chunks.reduce((a,c)=>a+c.length,0));let o=0;chunks.forEach(c=>{all.set(c,o);o+=c.length});
  // analysis: skip first 0.5 s (limiter/latency warm-up); find silent gaps (|x|<1e-4 for > 2 ms) and max sample jump
  let gaps=[],run=0,maxJump=0;const a0=Math.floor(sr*1.0);
  for(let i=a0;i<all.length;i++){const v=Math.abs(all[i]);if(v<1e-4){run++}else{if(run>sr*0.002)gaps.push(+(run/sr*1000).toFixed(1));run=0}
    if(i>a0){const j=Math.abs(all[i]-all[i-1]);if(j>maxJump)maxJump=j}}
  let peak=0;for(let i=a0;i<all.length;i++)peak=Math.max(peak,Math.abs(all[i]));
  const res={info,recordedSec:+(all.length/sr).toFixed(2),gapsMs:gaps,maxSampleJump:+maxJump.toFixed(4),peak:+peak.toFixed(3),playing:!!pv.src,fading:(pv.fading||[]).length,posSec:+(typeof previewPos==="function"?previewPos():0).toFixed(2),wall:+((performance.now()-t0)/1000).toFixed(2),ctxTime:+ctx.currentTime.toFixed(2)};
  stopImmersivePreview(false);
  return res;
});
console.log(JSON.stringify(res));console.log('page errors:',JSON.stringify(errs));
await b.close();
