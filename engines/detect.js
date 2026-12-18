// Works out what kind of model a folder holds, from the files inside it. (Whisper ggml files are found one by one in server.js.)
const fs=require('fs'),path=require('path');
const ls=d=>{try{return fs.readdirSync(d)}catch(e){return[]}};
function detect(d){
  const f=ls(d), has=re=>f.find(x=>re.test(x));
  try{ if(fs.existsSync(path.join(d,'am','final.mdl'))) return {kind:'vosk',label:'Vosk'}; }catch(e){}
  if(has(/^model\.bin$/)&&has(/^config\.json$/)&&(has(/^vocabulary\./)||has(/^tokenizer\.json$/))) return {kind:'ctranslate2',label:'faster-whisper format'};
  return null;
}
module.exports={detect};
