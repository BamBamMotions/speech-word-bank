// Speech Word Bank: tiny local server, zero dependencies, works offline. Run: node server.js
const http=require('http'),fs=require('fs'),path=require('path'),zlib=require('zlib'),{once}=require('events'),{spawn,exec}=require('child_process');
const PORT=+process.env.PORT||8090, ROOT=__dirname;
const SESS=path.join(ROOT,'sessions'), DEFAULT_MODELS=path.join(ROOT,'models'), CACHE=path.join(ROOT,'model-cache'), CFG=path.join(ROOT,'settings.json');
[SESS,DEFAULT_MODELS,CACHE].forEach(d=>fs.mkdirSync(d,{recursive:true}));
let cfg={}; try{cfg=JSON.parse(fs.readFileSync(CFG,'utf8'))}catch(e){}
// the models folder: the one you chose in the app (settings.json "modelsDir"), otherwise the "models" folder next to this program
const isDir=d=>{try{return fs.statSync(d).isDirectory()}catch(e){return false}};
const resolveModels=()=>cfg.modelsDir&&isDir(cfg.modelsDir)?path.resolve(cfg.modelsDir):DEFAULT_MODELS;
let MODELS=resolveModels();
const maxMB=()=>process.env.MAXMB!==undefined?+process.env.MAXMB:(+cfg.maxMB||450);
const saveCfg=()=>fs.writeFileSync(CFG,JSON.stringify(cfg,null,1));
const {detect}=require('./engines/detect');
let ENG={}, WS=null, hubNote='';
try{ WS=require('ws'); }catch(e){ hubNote='The engine package is not installed yet. Close this window, connect to the internet and run start.bat again (or run: npm install).'; }
if(WS){ try{ ENG=require('./engines'); }catch(e){ hubNote='The engine package could not load: '+e.message; } }
const engineState=kind=>{
  if(kind==='vosk') return {ready:true,note:''};
  const e=ENG[kind]; if(!e) return {ready:false,note:hubNote||'This model type is not supported by this version yet.'};
  if(!e.available()) return {ready:false,note:hubNote||e.note||'The engine package for this model could not start.'};
  return {ready:true,note:''};
};
const json=(res,o,code=200)=>res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}).end(JSON.stringify(o));
const body=req=>new Promise(ok=>{let b='';req.on('data',d=>{b+=d;if(b.length>30e6)req.destroy()});req.on('end',()=>{try{ok(JSON.parse(b))}catch(e){ok(null)}})});
const safeId=s=>/^[\w.-]{1,80}$/.test(s||'')&&!String(s).includes('..');

// ---- offline models: every folder under /models that contains am/final.mdl is a model you can pick in the app
function dirStats(dir){
  let size=0,mt=0; const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const a=path.join(d,e.name); if(e.isDirectory()) walk(a); else if(e.isFile()){const st=fs.statSync(a); size+=st.size; mt=Math.max(mt,st.mtimeMs);}}};
  walk(dir); return {size,mt};
}
// ---- one entry per Whisper file (ggml-*.bin) and per Vosk folder
const WHISPER_HINT=[[/large|turbo/,'Most accurate. Needs a fast computer'],[/medium/,'Very accurate. Slower'],[/small/,'Balanced. Good starting point'],[/base/,'Fast. Fair accuracy'],[/tiny/,'Fastest. Lower accuracy']];
function whisperInfo(file){
  const n=file.replace(/^ggml-/i,'').replace(/\.bin$/i,''), hint=(WHISPER_HINT.find(([re])=>re.test(n.toLowerCase()))||[0,''])[1];
  return {name:n,hint,english:/\.en(\b|-|$)/.test(n)};
}
function scanModels(){
  const found=[], zips=[];
  const walk=(d,depth)=>{
    let ents; try{ents=fs.readdirSync(d,{withFileTypes:true})}catch(e){return}
    for(const e of ents){
      if(e.name.startsWith('.')) continue;
      const a=path.join(d,e.name);
      if(e.isFile()){
        if(/\.zip$/i.test(e.name)) zips.push(path.relative(MODELS,a));
        else if(/^ggml-.*\.bin$/i.test(e.name)&&!/silero|vad/i.test(e.name)) found.push({abs:a,kind:'whispercpp',label:'Whisper',file:true});
        continue;
      }
      if(!e.isDirectory()) continue;
      const k=detect(a);
      if(k) found.push({abs:a,kind:k.kind,label:k.label}); else if(depth<4) walk(a,depth+1);
    }
  };
  const root=detect(MODELS); if(root) found.push({abs:MODELS,kind:root.kind,label:root.label}); else walk(MODELS,0);
  const models=found.map(f=>{
    const a=f.abs, rel=path.relative(MODELS,a)||'.', st=f.file?(()=>{const x=fs.statSync(a); return {size:x.size,mt:x.mtimeMs}})():dirStats(a), mb=Math.round(st.size/1048576), es=engineState(f.kind);
    const wi=f.kind==='whispercpp'?whisperInfo(path.basename(a)):null;
    const unsupported=f.kind==='ctranslate2'?'This is the faster-whisper format. Use Whisper ggml files (ggml-*.bin) instead.':'';
    return {kind:f.kind,label:f.label,ready:!unsupported&&es.ready,note:unsupported||es.note,abs:a,
      id:rel.replace(/[^\w.-]+/g,'_').replace(/^_+|_+$/g,'')||'models',
      name:wi?wi.name:(path.basename(a)||'models'),hint:wi?wi.hint:'',english:wi?wi.english:false,
      rel,mb,ver:st.size+'-'+Math.floor(st.mt)+'-'+require('crypto').createHash('md5').update(a).digest('hex').slice(0,6),ok:f.kind!=='vosk'||mb<=maxMB()};
  });
  let other=[]; try{ other=fs.readdirSync(MODELS,{withFileTypes:true}).filter(e=>e.isDirectory()&&!e.name.startsWith('.')&&!found.some(f=>f.abs===path.join(MODELS,e.name)||f.abs.startsWith(path.join(MODELS,e.name)+path.sep))).map(e=>e.name); }catch(e){}
  return {dir:MODELS,models,zips,other};
}
function tarHeader(name,size,type){
  if(Buffer.byteLength(name)>100) throw new Error('A file path inside the model is too long: '+name);
  const b=Buffer.alloc(512);
  b.write(name,0,100); b.write(type==='5'?'0000755\0':'0000644\0',100); b.write('0000000\0',108); b.write('0000000\0',116);
  b.write(size.toString(8).padStart(11,'0')+'\0',124); b.write(Math.floor(Date.now()/1000).toString(8).padStart(11,'0')+'\0',136);
  b.write('        ',148); b.write(type,156); b.write('ustar\0',257); b.write('00',263);
  let sum=0; for(const x of b) sum+=x; b.write(sum.toString(8).padStart(6,'0')+'\0 ',148);
  return b;
}
// builds the model.tar.gz that vosk-browser downloads. Streams file by file, so memory stays small. One cache file per model and version.
const packing=new Map();
async function ensurePacked(m){
  const out=path.join(CACHE,`${m.id}-${m.ver}.tar.gz`);
  if(fs.existsSync(out)) return out;
  if(packing.has(out)) return packing.get(out);
  const job=(async()=>{
    for(const f of fs.readdirSync(CACHE)) if(f.startsWith(m.id+'-')&&path.join(CACHE,f)!==out) try{fs.unlinkSync(path.join(CACHE,f))}catch(e){}
    const tmp=out+'.tmp', ws=fs.createWriteStream(tmp), gz=zlib.createGzip({level:5}); gz.pipe(ws);
    const put=async b=>{ if(!gz.write(b)) await once(gz,'drain'); };
    await put(tarHeader('model/',0,'5'));
    const walk=async(abs,rel)=>{ for(const e of fs.readdirSync(abs,{withFileTypes:true})){
      const a=path.join(abs,e.name), r=rel+'/'+e.name;
      if(e.isDirectory()){ await put(tarHeader(r+'/',0,'5')); await walk(a,r); }
      else if(e.isFile()){ const size=fs.statSync(a).size; await put(tarHeader(r,size,'0')); for await(const ch of fs.createReadStream(a)) await put(ch); const pad=(512-size%512)%512; if(pad) await put(Buffer.alloc(pad)); }
    }};
    await walk(m.abs,'model'); await put(Buffer.alloc(1024)); gz.end(); await once(ws,'finish'); fs.renameSync(tmp,out); return out;
  })();
  packing.set(out,job); try{ return await job; } finally{ packing.delete(out); }
}

const FILES={'/':'index.html','/lib/vosk.js':'lib/vosk.js','/icon.svg':'icon.svg','/icon-192.png':'icon-192.png','/icon-512.png':'icon-512.png','/favicon.ico':'icon.ico','/icon.ico':'icon.ico','/manifest.webmanifest':'manifest.webmanifest'};
const TYPES={'.js':'text/javascript; charset=utf-8','.html':'text/html; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};

// only this computer's own page may talk to the API (stops other websites from reading your settings or API key)
const hostOk=h=>/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h||'');
const server=http.createServer(async(req,res)=>{
  if(!hostOk(req.headers.host)){res.writeHead(403).end('Forbidden');return}
  if(req.headers.origin&&req.method!=='GET'){ let ok=false; try{ok=hostOk(new URL(req.headers.origin).host)}catch(e){} if(!ok){res.writeHead(403).end('Forbidden');return} }
  const u=new URL(req.url,'http://x'), p=u.pathname;
  if(p==='/api/settings'){
    if(req.method==='POST'){const b=await body(req); if(b&&typeof b==='object'){const keep=cfg.modelsDir; cfg={...cfg,...b}; if(keep!==undefined&&b.modelsDir===undefined) cfg.modelsDir=keep; saveCfg(); MODELS=resolveModels();} res.writeHead(204).end(); return;}
    return json(res,cfg);
  }
  if(p==='/api/models') return json(res,(s=>({...s,isDefault:s.dir===DEFAULT_MODELS,defaultDir:DEFAULT_MODELS,models:s.models.map(({abs,...m})=>m)}))(scanModels()));
  if(p==='/api/models-dir'&&req.method==='POST'){
    const b=await body(req), d=b&&typeof b.path==='string'?b.path.trim().replace(/^"|"$/g,''):null;
    if(d===null) return json(res,{error:'No folder given'},400);
    if(d===''){ delete cfg.modelsDir; }
    else{ if(!path.isAbsolute(d)) return json(res,{error:'Give the full path, for example D:\\Models'},400); if(!isDir(d)) return json(res,{error:'That folder does not exist: '+d},400); cfg.modelsDir=path.resolve(d); }
    saveCfg(); MODELS=resolveModels(); return json(res,{dir:MODELS});
  }
  if(p==='/api/pick-folder'&&req.method==='POST'){
    // opens the computer's own "choose folder" window
    const run=(cmd,args)=>new Promise(ok=>require('child_process').execFile(cmd,args,{timeout:300000,windowsHide:false},(err,out)=>ok({err,out:String(out||'').trim()})));
    let r;
    if(process.platform==='win32') r=await run('powershell',['-NoProfile','-STA','-Command',"Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.FolderBrowserDialog; $f.Description='Choose the folder that holds your offline models'; $f.ShowNewFolderButton=$true; $o=New-Object System.Windows.Forms.Form; $o.TopMost=$true; if($f.ShowDialog($o) -eq 'OK'){[Console]::Out.Write($f.SelectedPath)}"]);
    else if(process.platform==='darwin') r=await run('osascript',['-e','POSIX path of (choose folder with prompt "Choose the folder that holds your offline models")']);
    else r=await run('zenity',['--file-selection','--directory','--title=Choose the folder that holds your offline models']);
    if(r.err&&!r.out&&!(r.err.code===1)) return json(res,{path:null,error:'The folder window could not open here. Paste the folder path instead.'});
    return json(res,{path:r.out||null});
  }
  if(p==='/api/open-models'&&req.method==='POST'){
    const cmd=process.platform==='win32'?'explorer':process.platform==='darwin'?'open':'xdg-open';
    try{ spawn(cmd,[MODELS],{detached:true,stdio:'ignore'}).on('error',()=>{}).unref(); }catch(e){}
    res.writeHead(204).end(); return;
  }
  const mm=/^\/model\/([\w.-]+)\.tar\.gz$/.exec(p);
  if(mm){
    const m=scanModels().models.find(x=>x.id===mm[1]);
    if(!m){res.writeHead(404).end('Model not found'); return}
    if(m.kind!=='vosk'){res.writeHead(404).end('Not a Vosk model'); return}
    if(!m.ok){res.writeHead(413).end(`${m.name} is ${m.mb} MB, too big for the browser version`); return}
    try{ const f=await ensurePacked(m); res.writeHead(200,{'Content-Type':'application/gzip','Content-Length':fs.statSync(f).size}); fs.createReadStream(f).pipe(res); }
    catch(e){ res.writeHead(500).end('Could not prepare the model: '+e.message); }
    return;
  }
  if(p==='/api/sessions'){
    const out=fs.readdirSync(SESS).filter(f=>f.endsWith('.xml')).map(f=>{
      const st=fs.statSync(path.join(SESS,f)), fd=fs.openSync(path.join(SESS,f),'r'), buf=Buffer.alloc(900); fs.readSync(fd,buf,0,900,0); fs.closeSync(fd);
      const m=/title="([^"]*)"/.exec(buf.toString('utf8'));
      return {id:f.slice(0,-4),title:m?m[1].replace(/&quot;/g,'"').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'):'',mtime:st.mtimeMs,size:st.size};
    }).sort((a,b)=>b.mtime-a.mtime);
    return json(res,out);
  }
  if(p==='/api/session'){
    const id=u.searchParams.get('id'), file=id&&safeId(id)?path.join(SESS,id+'.xml'):null;
    if(req.method==='POST'){
      const b=await body(req); if(!b||!safeId(b.id)||typeof b.xml!=='string'){res.writeHead(400).end();return}
      fs.writeFileSync(path.join(SESS,b.id+'.xml'),b.xml,'utf8'); res.writeHead(204).end(); return;
    }
    if(!file){res.writeHead(400).end();return}
    if(req.method==='DELETE'){fs.unlink(file,()=>{}); res.writeHead(204).end(); return}
    if(!fs.existsSync(file)){res.writeHead(404).end();return}
    res.writeHead(200,{'Content-Type':'application/xml; charset=utf-8','Cache-Control':'no-store'}).end(fs.readFileSync(file)); return;
  }
  const f=FILES[p];
  if(!f){res.writeHead(404).end('Not found');return}
  fs.readFile(path.join(ROOT,f),(err,data)=>{
    if(err){res.writeHead(404).end('Not found');return}
    res.writeHead(200,{'Content-Type':TYPES[path.extname(f)]||'application/octet-stream','Cache-Control':f==='lib/vosk.js'?'max-age=86400':'no-cache'}).end(data);
  });
});

// ---- engine hub: the page streams 16 kHz audio here, models that cannot run in a browser transcribe it
function hubConnection(ws){
  let sess=null, starting=false; const early=[];
  const send=o=>{ if(ws.readyState===1) ws.send(JSON.stringify(o)); };
  const feed=b=>{ const ab=b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength-(b.byteLength%4)); sess.push(new Float32Array(ab)); };
  ws.on('message',async(data,isBin)=>{
    try{
      if(isBin){ if(sess) feed(data); else if(starting&&early.length<400) early.push(data); return; }
      const m=JSON.parse(data.toString());
      if(m.type==='start'){
        starting=true; const info=scanModels().models.find(x=>x.id===m.model);
        if(!info) return send({type:'error',message:'That model was not found in the models folder.'});
        const eng=ENG[info.kind]; if(!eng||!info.ready) return send({type:'error',message:info.note||'No engine for this model.'});
        send({type:'loading'}); sess=await eng.create(info,{endpointMs:+m.endpointMs||800,language:m.language||cfg.language||'en',glossary:String(m.glossary||cfg.glossary||'').slice(0,400)},send); send({type:'ready'});
        early.splice(0).forEach(feed);
      }else if(m.type==='flush'){ if(sess) await sess.flush(); send({type:'flushed'}); }
      else if(m.type==='stop'){ if(sess) await sess.flush(); send({type:'done'}); }
    }catch(e){ send({type:'error',message:String(e&&e.message||e)}); }
  });
  ws.on('close',()=>{ if(sess) sess.close(); });
}
if(WS){
  const wss=new WS.WebSocketServer({noServer:true,maxPayload:8e6});
  server.on('upgrade',(req,sock,head)=>{
    let ok=false; try{ ok=hostOk(req.headers.host)&&new URL(req.url,'http://x').pathname==='/ws/asr'&&(!req.headers.origin||hostOk(new URL(req.headers.origin).host)); }catch(e){}
    if(!ok){ sock.destroy(); return; }
    wss.handleUpgrade(req,sock,head,ws=>hubConnection(ws));
  });
}

// opens the app as a narrow side-panel window (no tabs or address bar). Set NOOPEN=1 to stop this.
function openPanel(){
  const url='http://localhost:'+PORT;
  if(process.env.NOOPEN==='1') return;
  if(process.platform!=='win32') return console.log('  Open '+url+' in Chrome.');
  const bases=[process.env['ProgramFiles'],process.env['ProgramFiles(x86)'],process.env['LocalAppData']].filter(Boolean);
  const list=[...bases.map(b=>path.join(b,'Google','Chrome','Application','chrome.exe')),...bases.map(b=>path.join(b,'Microsoft','Edge','Application','msedge.exe'))];
  const exe=list.find(f=>fs.existsSync(f));
  if(exe) spawn(exe,['--app='+url,'--window-size=440,900','--window-position=20,20'],{detached:true,stdio:'ignore'}).unref();
  else exec('start "" '+url);
}
server.on('error',e=>{console.log(e.code==='EADDRINUSE'?`Port ${PORT} is already in use. Close the other copy or run with PORT=8091.`:e.message);process.exit(1)});
// localhost only: the page holds your API key, and the microphone only works on localhost anyway
server.listen(PORT,'127.0.0.1',()=>{
  const s=scanModels();
  console.log('\nSpeech Word Bank is running\n\n  Open in Chrome:  http://localhost:'+PORT+'\n  Sessions are saved in:  '+SESS);
  console.log('\n  Offline models folder (put Whisper ggml-*.bin files here, one or many):\n  '+MODELS);
  console.log(s.models.length?s.models.map(m=>`    found: ${m.name} [${m.label}] (${m.mb} MB)${m.ok?'':'  TOO BIG for the browser version'}${m.ready?'':'  (engine not ready: '+m.note+')'}`).join('\n'):'    no model found yet');
  s.zips.forEach(z=>console.log('    zip file (unzip it first): '+z));
  console.log('\nKeep this window open while you work.\n'); openPanel();
});
