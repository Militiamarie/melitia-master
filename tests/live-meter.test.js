// Live (histogram) meter vs exact meter. Run: node tests/live-meter.test.js
const fs=require('fs');const L=fs.readFileSync(require('path').join(__dirname,'..','index.html'),'utf8').split('\n');
const a=L.findIndex(l=>l.startsWith('function MM_DSP_SOURCE')),b=L.findIndex(l=>l.startsWith('const MMDSP=MM_DSP_SOURCE'));
const g={};new Function(L.slice(a,b).join('\n')+';this.D=MM_DSP_SOURCE();').call(g);const D=g.D;
const sr=48000,secs=240,N=sr*secs;
// music-like: loud/quiet sections, noise + tones
const chunk=65536;let seed=1;const rnd=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296*2-1};
const ex=new D.LoudnessMeterDSP(sr,2),lv=new D.LoudnessMeterDSP(sr,2,{live:true});
let t=0;const bufs=[new Float32Array(chunk),new Float32Array(chunk)];
for(let o=0;o<N;o+=chunk){for(let i=0;i<chunk;i++){const tt=(o+i)/sr;const env=(tt%40<28?0.3:0.05)*(1+0.5*Math.sin(tt*0.7));const v=env*(0.6*Math.sin(2*Math.PI*220*tt)+0.4*rnd());bufs[0][i]=v;bufs[1][i]=v*0.9}
 ex.process(bufs,chunk);lv.process(bufs,chunk)}
const e=ex.snapshot(),l=lv.snapshotLive();
console.log('exact ',e.I.toFixed(3),e.LRA.toFixed(3),e.TP.toFixed(2),e.M.toFixed(2),e.S.toFixed(2));
console.log('live  ',l.I.toFixed(3),l.LRA.toFixed(3),l.TP.toFixed(2),l.M.toFixed(2),l.S.toFixed(2));
console.log('dI',Math.abs(e.I-l.I).toFixed(3),'dLRA',Math.abs(e.LRA-l.LRA).toFixed(3));
let t0=process.hrtime.bigint();for(let k=0;k<200;k++)lv.snapshotLive();console.log('live snapshot ms',(Number(process.hrtime.bigint()-t0)/1e6/200).toFixed(4), 'blocks arrays kept:',lv.blocks.length,lv.st.length);
// AutoMaster still works
const am=new D.AutoMasterDSP(sr,2);am.target=-14;const inp=[new Float32Array(128),new Float32Array(128)],out=[new Float32Array(128),new Float32Array(128)];
for(let k=0;k<sr*30/128;k++){for(let i=0;i<128;i++){const v=0.05*Math.sin((k*128+i)*0.03);inp[0][i]=inp[1][i]=v}am.process(inp,out,128)}
console.log('automaster stats',JSON.stringify(am.stats()));

if(Math.abs(e.I-l.I)>0.1||Math.abs(e.LRA-l.LRA)>0.2||Math.abs(e.TP-l.TP)>1e-9){console.error('FAIL: live meter drifted from exact');process.exit(1)}console.log('PASS');
