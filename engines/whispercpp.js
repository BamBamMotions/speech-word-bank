// Runs ggml Whisper models through whisper.cpp. The program (whisper-server) is not part of the zip:
// get-whisper.bat downloads it once into engines/whisper. Each model gets its own server, started on first use.
const fs=require('fs'),path=require('path'),net=require('net'),{spawn}=require('child_process'),{pipeline,available:pipeOk,SR}=require('./pipeline');
const DIR=path.join(__dirname,'whisper'), EXE=process.platform==='win32'?'whisper-server.exe':'whisper-server';
function findServer(d=DIR,depth=0){
  let ents; try{ents=fs.readdirSync(d,{withFileTypes:true})}catch(e){return null}
  for(const e of ents) if(e.isFile()&&e.name.toLowerCase()===EXE) return path.join(d,e.name);
  if(depth<3) for(const e of ents) if(e.isDirectory()){ const r=findServer(path.join(d,e.name),depth+1); if(r) return r; }
  return null;
}
const available=()=>pipeOk()&&!!findServer();
const note='The whisper.cpp program is missing. Double-click get-whisper.bat once (needs internet) and restart.';
const freePort=()=>new Promise((ok,no)=>{const s=net.createServer(); s.listen(0,'127.0.0.1',()=>{const p=s.address().port; s.close(()=>ok(p));}); s.on('error',no);});
const threads=()=>{ const n=+process.env.WHISPER_THREADS; if(n>0) return n; const c=require('os').cpus().length||4; return c<=4?c:Math.min(8,Math.floor(c*.75)); };
const procs=new Map(); // model path -> {child,port,ready:Promise,users,timer}
process.on('exit',()=>{ for(const p of procs.values()) try{p.child.kill()}catch(e){} });
async function waitUp(port,child){
  for(let i=0;i<240;i++){
    if(child.exitCode!==null) throw new Error('whisper.cpp stopped while loading the model (code '+child.exitCode+'). See engines\\whisper\\server.log');
    try{ await fetch('http://127.0.0.1:'+port+'/',{signal:AbortSignal.timeout(1500)}); return; }catch(e){ await new Promise(r=>setTimeout(r,500)); }
  }
  throw new Error('whisper.cpp took too long to load the model');
}
function server(m){
  let p=procs.get(m.abs);
  if(!p){
    const exe=findServer(), model=fs.statSync(m.abs).isFile()?'':fs.readdirSync(m.abs).find(f=>/^ggml-.*\.bin$/i.test(f));
    p={users:0,timer:0}; procs.set(m.abs,p);
    p.ready=(async()=>{
      p.port=await freePort();
      p.child=spawn(exe,['-m',model?path.join(m.abs,model):m.abs,'--host','127.0.0.1','--port',String(p.port),'-t',String(threads())],{cwd:path.dirname(exe),stdio:['ignore','pipe','pipe'],windowsHide:true});
      const lf=path.join(path.dirname(exe),'server.log'); try{fs.writeFileSync(lf,'')}catch(e){} const tail=[]; const keep=d=>{ const s=d.toString(); try{fs.appendFileSync(lf,s)}catch(e){} tail.push(s); if(tail.length>40) tail.shift(); }; p.child.stdout.on('data',keep); p.child.stderr.on('data',keep); p.tail=()=>tail.join('').slice(-600);
      {const os=require('os'); console.log('  [pc] '+(os.cpus()[0]||{}).model+' | '+os.cpus().length+' threads | '+Math.round(os.totalmem()/1073741824)+' GB RAM | using '+threads()+' threads');}
      console.log('  [whisper] starting '+path.basename(exe)+' with '+path.basename(model?path.join(m.abs,model):m.abs)+' on port '+p.port);
      p.child.on('exit',c=>{ console.log('  [whisper] server stopped (code '+c+')'); procs.delete(m.abs); }); p.child.on('error',()=>procs.delete(m.abs));
      await waitUp(p.port,p.child); console.log('  [whisper] server ready, warming up...');
      (async()=>{ try{ const t0=Date.now(), z=new Float32Array(16000*2); for(let i=0;i<z.length;i++) z[i]=(Math.random()-.5)*.02; const fd=new FormData(); fd.append('file',new Blob([wav(z)],{type:'audio/wav'}),'w.wav'); fd.append('response_format','json'); fd.append('language','en'); await fetch('http://127.0.0.1:'+p.port+'/inference',{method:'POST',body:fd}); p.warmMs=Date.now()-t0; console.log('  [whisper] warm-up (2 s of audio) took '+p.warmMs+' ms'+(p.warmMs>5000?'  -> slow PC: live preview is off, text appears after each pause':'')); }catch(e){ console.log('  [whisper] warm-up failed: '+e.message); } })();
    })();
    p.ready.catch(()=>{ try{p.child&&p.child.kill()}catch(e){} procs.delete(m.abs); });
  }
  return p;
}
function wav(f32){
  const n=f32.length, b=Buffer.alloc(44+n*2);
  b.write('RIFF',0); b.writeUInt32LE(36+n*2,4); b.write('WAVEfmt ',8); b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22); b.writeUInt32LE(SR,24); b.writeUInt32LE(SR*2,28); b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36); b.writeUInt32LE(n*2,40);
  for(let i=0;i<n;i++) b.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(f32[i]*32767))),44+i*2);
  return b;
}
async function create(m,opts,emit){
  const p=server(m); p.users++; clearTimeout(p.timer);
  try{ await p.ready; }catch(e){ p.users--; throw e; }
  const lang=!opts.language||/^(multi|auto)$/i.test(opts.language)?'auto':String(opts.language).split('-')[0].toLowerCase();
  const beam=Math.max(1,Math.min(5,+opts.beam||+process.env.WHISPER_BEAM||1)); // greedy by default: beam search is 2-3x slower
  let warned=false;
  const decode=async(s,o)=>{
    const t0=Date.now(); try{ return await decode0(s,o); } finally{ const ms=Date.now()-t0; if(!warned&&ms>12000){ warned=true; emit({type:'error',message:'This computer is too slow for the '+path.basename(m.abs).replace(/^ggml-|\.bin$/g,'')+' model (one read took '+Math.round(ms/1000)+' s). Choose a smaller Whisper model (tiny or base), or use Cloud.'}); } }
  };
  const decode0=async(s,o)=>{
    const fd=new FormData();
    const wb=wav(s); fd.append('file',new Blob([wb],{type:'audio/wav'}),'a.wav');
    if(o.final&&process.env.WHISPER_DEBUG_WAV!=='0'){ try{ const dd=path.join(DIR,'debug'); fs.mkdirSync(dd,{recursive:true}); fs.writeFileSync(path.join(dd,Date.now()+'.wav'),wb); const old=fs.readdirSync(dd).filter(f=>/\.wav$/.test(f)).sort(); while(old.length>20) fs.unlinkSync(path.join(dd,old.shift())); }catch(e){} } // last 20 phrases kept so test-last.bat can re-read the newest one fd.append('response_format','json'); fd.append('language',lang);
    fd.append('temperature','0.0'); fd.append('temperature_inc','0.0'); // no random retries: they slow things down and add wrong words fd.append('suppress_nst','true');
    if(o.final&&beam>1) fd.append('beam_size',String(beam));
    if(o.prompt) fd.append('prompt',o.prompt);
    const r=await fetch('http://127.0.0.1:'+p.port+'/inference',{method:'POST',body:fd}); if(!r.ok) throw new Error('whisper.cpp answered '+r.status);
    return String((await r.json()).text||'');
  };
  const s=pipeline(decode,Object.assign({},opts,{live:process.env.WHISPER_LIVE==='1',context:process.env.WHISPER_CONTEXT==='1',liveOk:()=>p.warmMs!==undefined&&p.warmMs<=5000}),emit);
  return {push:s.push,flush:s.flush,close(){ s.close(); if(--p.users<=0){ p.timer=setTimeout(()=>{ if(p.users<=0){ try{p.child.kill()}catch(e){} procs.delete(m.abs); } },300000); } }};
}
module.exports={create,available,note};
