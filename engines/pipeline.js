// The accuracy layer shared by offline engines.
//  - A voice detector (Silero) cuts live audio into spoken phrases.
//  - While someone talks, the phrase is re-read every second or so and only words that stayed the same across two reads
//    are called "stable" (LocalAgreement). Steady mode shows only those, so text does not jump around.
//  - Whisper is given the last few finished lines as context, and the language is fixed.
//  - At each pause the whole phrase is read once more (the real result). Unfinished sentences are held back and joined to the next
//    phrase, so lines come out as whole sentences.
//  - Phantom phrases ("thanks for watching"), repeats and overlaps are removed.
// An engine only supplies decode(Float32Array 16 kHz, {prompt, final}) -> Promise<string>.
const path=require('path');
const SR=16000, VAD_MODEL=path.join(__dirname,'..','lib','silero_vad.onnx');
let lib=null; const sherpa=()=>lib||(lib=require('sherpa-onnx-node'));
const concat=(arr,n)=>{const o=new Float32Array(n); let p=0; for(const a of arr){o.set(a,p); p+=a.length;} return o;};
const rms=a=>{let s=0; for(let i=0;i<a.length;i+=4) s+=a[i]*a[i]; return Math.sqrt(s/Math.max(1,a.length/4));};

const words=t=>String(t||'').split(/\s+/).filter(Boolean);
const norm=w=>w.toLowerCase().replace(/[^\p{L}\p{N}']/gu,'');
const commonPrefix=(a,b)=>{let n=0; while(n<a.length&&n<b.length&&norm(a[n])===norm(b[n])) n++; return n;};
const ABBR=/^(mr|mrs|ms|dr|st|jr|sr|vs|etc|no|prof|rev|fr|gen|col|lt|capt|inc|ltd|co)\.$/i;
function splitSentences(text){
  const done=[]; let cur=[];
  for(const w of words(text)){
    cur.push(w);
    if(/[.!?]["')\]”’]*$/.test(w)&&!ABBR.test(w)&&!/^\d+\.$/.test(w)&&!/^[A-Z]\.$/.test(w)){ done.push(cur.join(' ')); cur=[]; }
  }
  return {done,tail:cur.join(' ')};
}
function dedupeOverlap(prev,next){
  const a=words(prev).slice(-10), b=words(next);
  for(let k=Math.min(a.length,b.length);k>=2;k--){
    let ok=true; for(let i=0;i<k;i++) if(norm(a[a.length-k+i])!==norm(b[i])){ok=false;break;}
    if(ok) return b.slice(k).join(' ');
  }
  return next;
}
function isPhantom(text,durSec){
  const raw=String(text||'').trim(); if(!raw) return true;
  const t=raw.toLowerCase().replace(/[.!?,\s]+$/g,'');
  if(!t) return true;
  if(/^[\[(*♪].*[\])*♪]$/.test(raw)||/^(♪|🎵)/.test(raw)) return true;             // [BLANK_AUDIO], (music), *music*
  if(/(thanks? for watching|thank you for watching|please subscribe|like and subscribe|subtitles? by|amara\.org|see you (in the )?next (video|time))/.test(t)) return true;
  if(durSec<2.5&&/^(thank you|thanks|you|bye|bye bye)$/.test(t)) return true;       // typical answers to near-silence
  const w=t.split(/\s+/); if(w.length>=6){ let run=1; for(let i=1;i<w.length;i++){ run=w[i]===w[i-1]?run+1:1; if(run>=5) return true; } } // stuck loops
  return false;
}
// Whisper loops on noise/music: "Thank you. Thank you. Thank you." or one sentence four times. Keep one copy of any block that repeats.
function collapseRepeats(text){
  const w=words(text); let hits=0;
  for(let n=1;n<=8;n++){
    const need=n===1?4:3;
    for(let i=0;i+need*n<=w.length;i++){
      let reps=1;
      while(i+(reps+1)*n<=w.length){ let same=true; for(let k=0;k<n;k++) if(norm(w[i+k])!==norm(w[i+reps*n+k])){same=false;break;} if(!same) break; reps++; }
      if(reps>=need){ w.splice(i+n,(reps-1)*n); hits++; }
    }
  }
  return {text:w.join(' '),hits};
}
// Whisper is much more accurate when the phrase is at a healthy volume. Gain is set from the average loudness (not the loudest point, so one bump or click
// cannot stop a quiet voice being lifted): target level 0.08, between 1x and 20x, never past full scale. A little silence is added each side.
function prepAudio(s){
  let sum=0; for(let i=0;i<s.length;i++) sum+=s[i]*s[i];
  const r=Math.sqrt(sum/Math.max(1,s.length)), gain=r>0.001?Math.max(1,Math.min(0.08/r,20)):1, pad=Math.round(SR*.2), o=new Float32Array(s.length+pad*2);
  for(let i=0;i<s.length;i++){ const v=s[i]*gain; o[pad+i]=v>.98?.98:v<-.98?-.98:v; }
  return o;
}
const LOGF=path.join(__dirname,'..','listen.log'); try{ require('fs').writeFileSync(LOGF,''); }catch(e){}
const log=(...a)=>{ console.log('  [listen]',...a); try{ require('fs').appendFileSync(LOGF,new Date().toISOString().slice(11,19)+' '+a.join(' ')+'\n'); }catch(e){} }; // listen.log: send this file if results are bad
const clean=t=>String(t||'').replace(/\s+/g,' ').trim();

function pipeline(decode0,opts,emit){
  let decode=decode0;
  const sh=sherpa();
  const sil=Math.max(.3,Math.min(3,(opts.endpointMs||800)/1000)), stepMs=opts.stepMs||1200, maxPartialSec=opts.maxPartialSec||14, holdMs=opts.holdMs||8000;
  const vad=new sh.Vad({sileroVad:{model:VAD_MODEL,threshold:.5,minSilenceDuration:sil,minSpeechDuration:.2,windowSize:512,maxSpeechDuration:15},sampleRate:SR,numThreads:1,provider:'cpu',debug:0},60);
  let pre=[],preLen=0,utt=[],uttLen=0,inSpeech=false,epoch=0,busy=false,lastPart=0,chain=Promise.resolve(),closed=false,pending=0;
  let slow=0,got=0,peak=0,segs=0,lastStat=Date.now(),errShown=0;
  const origDecode=decode; decode=async(s,o)=>{ const t0=Date.now(); try{ const t=await origDecode(s,o); if(!o.final) slow=Date.now()-t0; log((o.final?'final':'live ')+' '+(s.length/SR).toFixed(1)+'s audio -> '+(Date.now()-t0)+' ms -> "'+String(t).trim().slice(0,80)+'"'); return t; }catch(e){ log('DECODE ERROR: '+(e.message||e)); if(Date.now()-errShown>8000){ errShown=Date.now(); emit({type:'error',message:'Whisper could not read the audio: '+(e.message||e)}); } throw e; } };
  let recent=[],held='',heldTimer=0,confirmed=[],prevWords=[];
  const prompt=()=>{ const g=opts.glossary?String(opts.glossary).trim().slice(0,200)+'. ':''; const c=opts.context?recent.join(' '):''; return (g+(c.length>200?c.slice(-200):c)).trim(); };
  const showHeld=()=>emit({type:'partial',stable:held,tentative:''});
  const commitLine=s=>{ s=clean(s); if(!s) return; recent.push(s); if(recent.length>6) recent.shift(); emit({type:'final',text:s}); };
  function armHold(){
    clearTimeout(heldTimer); if(!held) return;
    heldTimer=setTimeout(function tick(){
      if(closed||!held) return;
      if(pending>0||inSpeech||accLen>0){ heldTimer=setTimeout(tick,1500); return; }
      commitLine(held); held=''; showHeld();
    },holdMs);
  }
  const resetLive=()=>{utt=[];uttLen=0;inSpeech=false;pre=[];preLen=0;confirmed=[];prevWords=[];epoch++;};
  async function onFinal(samples){
    const dur=samples.length/SR; let t='';
    if(rms(samples)>0.002) t=clean(await decode(prepAudio(samples),{prompt:prompt(),final:true}));
    if(t){ const c=collapseRepeats(t); t=c.text; if(c.hits){ log('repeat loop removed'); if(/^(thank you|thanks|you|bye)\W*$/i.test(t)) t=''; } }
    if(t&&isPhantom(t,dur)) t='';
    if(t){
      t=dedupeOverlap(held||recent[recent.length-1]||'',t);
      const {done,tail}=splitSentences((held?held+' ':'')+t);
      done.forEach(commitLine); held=tail;
      if(words(held).length>=30){ commitLine(held); held=''; }
    }
    confirmed=[]; prevWords=[]; armHold(); showHeld();
  }
  // Very short phrases are joined (up to ~12 s) before Whisper reads them: it is poor on 1-second clips and costs the same time for any length.
  let acc=[],accLen=0,accTimer=0; const MERGE_MIN=3*SR, MERGE_MAX=12*SR, MERGE_WAIT=+opts.mergeWaitMs||1200;
  function dispatch(){
    clearTimeout(accTimer); if(!accLen||closed) return;
    const gap=new Float32Array(Math.round(SR*.3)), parts=[]; acc.forEach((a,i)=>{ if(i) parts.push(gap); parts.push(a); });
    const samples=concat(parts,parts.reduce((n,a)=>n+a.length,0)); acc=[]; accLen=0; pending++;
    chain=chain.then(async()=>{ if(closed) return; try{ await onFinal(samples); }catch(e){ emit({type:'error',message:String(e.message||e)}); } }).finally(()=>{pending--;});
  }
  function drain(){
    let got=false;
    while(!vad.isEmpty()){
      const seg=vad.front(false); vad.pop(); const samples=seg.samples; segs++; got=true; log('phrase '+segs+' cut, '+(samples.length/SR).toFixed(1)+'s, level '+rms(samples).toFixed(4));
      resetLive(); acc.push(samples); accLen+=samples.length;
      if(accLen>=MERGE_MAX) dispatch();
    }
    if(got&&accLen){ clearTimeout(accTimer); if(accLen>=MERGE_MIN) dispatch(); else accTimer=setTimeout(dispatch,MERGE_WAIT); }
  }
  function live(cur){
    const n=prevWords.length?commonPrefix(prevWords,cur):0;
    if(n>confirmed.length) confirmed=cur.slice(0,n);
    const agree=commonPrefix(confirmed,cur)===confirmed.length;
    prevWords=cur;
    emit({type:'partial',stable:((held?held+' ':'')+confirmed.join(' ')).trim(),tentative:agree?cur.slice(confirmed.length).join(' '):''});
  }
  function partial(){
    if(!opts.live) return;
    if(opts.liveOk&&!opts.liveOk()) return;
    if(busy||!inSpeech||pending>0||uttLen<SR*.8||uttLen>SR*maxPartialSec||Date.now()-lastPart<Math.max(stepMs,slow*2)) return;
    busy=true; const my=epoch, s=concat(utt,uttLen), dur=uttLen/SR;
    chain=chain.then(async()=>{
      try{ if(rms(s)<=0.002) return; const t=clean(await decode(s,{prompt:prompt(),final:false})); if(my===epoch&&!closed&&t&&!isPhantom(t,dur)) live(words(t)); }
      catch(e){} finally{ busy=false; lastPart=Date.now(); }
    });
  }
  return {
    push(f32){
      if(closed) return; got+=f32.length; for(let i=0;i<f32.length;i+=16){ const v=Math.abs(f32[i]); if(v>peak) peak=v; }
      if(Date.now()-lastStat>5000){ log('audio in: '+(got/SR).toFixed(1)+'s total, loudest '+peak.toFixed(3)+', speech phrases found '+segs); lastStat=Date.now(); peak=0; }
      vad.acceptWaveform(f32);
      if(vad.isDetected()||inSpeech){
        if(!inSpeech){ inSpeech=true; utt=pre.slice(); uttLen=preLen; pre=[]; preLen=0; clearTimeout(heldTimer); }
        utt.push(f32); uttLen+=f32.length;
      }else{ pre.push(f32); preLen+=f32.length; while(preLen>SR*.4&&pre.length>1){ preLen-=pre.shift().length; } }
      drain(); partial();
    },
    async flush(){ if(closed) return; vad.flush(); drain(); dispatch(); await chain; if(held){ commitLine(held); held=''; } showHeld(); resetLive(); },
    close(){ closed=true; clearTimeout(heldTimer); clearTimeout(accTimer); }
  };
}
const available=()=>{try{sherpa(); return require('fs').existsSync(VAD_MODEL)}catch(e){return false}};
module.exports={pipeline,available,SR,splitSentences,dedupeOverlap,isPhantom,commonPrefix,words,collapseRepeats,prepAudio};
