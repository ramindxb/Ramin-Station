const $ = id => document.getElementById(id);
const bridge = window.webkit?.messageHandlers?.raminStation;
const pending = new Map();
let sequence = 0, source, referenceStats, busy = false;
const message = text => $('status').textContent = text;
function request(action,payload={}) {
  if (!bridge) return Promise.reject(Error('Open the desktop app for FFmpeg frame sampling and video export.'));
  return new Promise((resolve,reject)=>{
    const id = ++sequence;
    pending.set(id,{resolve,reject});
    bridge.postMessage({id,action,payload});
  });
}
window.raminNativeResolve = (id,result)=>{
  const job = pending.get(id);
  if (!job) return;
  pending.delete(id);
  if (result.error) job.reject(Error(result.error)); else job.resolve(result);
};
window.raminNativeEvent = e=>{if(Number.isFinite(e.progress)) message('Encoding SDR • '+Math.round(e.progress)+'%');};
document.querySelectorAll('[data-window]').forEach(b=>b.onclick=()=>request('windowControl',{control:b.dataset.window}));
let copying=false, cancelled=false;
$('cancel').onclick=()=>{if(copying) cancelled=true; else request('cancel');};
async function run(task) {
  if(busy) return;
  busy=true;
  const back = document.querySelector('header a');
  back.inert=true;
  document.querySelectorAll('section, #cube, #video').forEach(n=>n.inert=true);
  try { await task(); }
  catch(e){message(e.message);}
  finally {
    busy=false;
    back.inert=false;
    $('cancel').hidden=true;
    document.querySelectorAll('section, #cube, #video').forEach(n=>n.inert=false);
  }
}
function draw(canvas,img){
  canvas.width=img.width;
  canvas.height=img.height;
  const ctx=canvas.getContext('2d');
  ctx.drawImage(img,0,0);
  return ctx.getImageData(0,0,img.width,img.height);
}
function pixel(data,i){return [data[i]/255,data[i+1]/255,data[i+2]/255];}
function stats(data,fn){
  const sum=[0,0,0], squares=[0,0,0];
  let n=0;
  for(let i=0;i<data.length;i+=28){
    if (!data[i+3]) continue;
    const rgb=fn(pixel(data,i));
    if(Math.max(...rgb)<.025) continue;
    rgb.forEach((v,j)=>{sum[j]+=v;squares[j]+=v*v;});
    n++;
  }
  if(!n) return null;
  const mean=sum.map(v=>v/n);
  return {mean,sd:squares.map((v,i)=>Math.sqrt(Math.max(0,v/n-mean[i]**2)))};
}
function transform(){
  const args=[$('profile').value,+$('temp').value,+$('tint').value];
  const from=referenceStats && source && stats(source.frame.data,grade(...args));
  return grade(...args,from && [from,referenceStats],+$('mix').value/100);
}
function paint(){
  for(const id of ['temp','tint','mix']) $(id).nextElementSibling.value=$(id).value+(id==='mix'?'%':'');
  if(!source) return;
  const {data,width,height}=source.frame;
  const ctx=$('after').getContext('2d');
  const result=ctx.createImageData(width,height);
  const fn=transform(), bins=new Map();
  for(let i=0;i<data.length;i+=4){
    const rgb=fn(pixel(data,i));
    for(let j=0;j<3;j++) result.data[i+j]=rgb[j]*255;
    result.data[i+3]=data[i+3];
    if(i%28===0 && data[i+3]){
      const key=rgb.map(x=>Math.floor(x*7)).join(',');
      if(!bins.has(key)) bins.set(key,{rgb,n:0});
      bins.get(key).n++;
    }
  }
  ctx.putImageData(result,0,0);
  $('palette').replaceChildren();
  for(const {rgb} of [...bins.values()].sort((a,b)=>b.n-a.n).slice(0,6)){
    const hex='#'+rgb.map(x=>Math.round(x*255).toString(16).padStart(2,'0')).join('').toUpperCase();
    const button=document.createElement('button');
    button.style.background=button.title=hex;
    button.setAttribute('aria-label','Copy '+hex);
    button.onclick=async()=>{
      try{await navigator.clipboard.writeText(hex);message('Copied '+hex);}
      catch{message('HEX • '+hex);}
    };
    $('palette').append(button);
  }
}
function reset(){
  referenceStats=null;
  $('reference').width=98;
  $('reference').height=54;
  $('refname').textContent='Reference: SDR clip, HEIC, JPG, PNG or supported camera RAW.';
  $('mix').disabled=true;
  $('mix').value=60;
  $('temp').value=$('tint').value=0;
}
function hint(){
  if(isPhotoProfile($('profile').value)) return message(source?.photo
    ? 'Photo • sRGB • Export a new full-size PNG to Downloads.'
    : 'Choose a source photo • HEIC, JPG, PNG or supported camera RAW.');
  const p=$('profile').value;
  message(p==='hlg'?'HLG base layer → SDR • No dynamic Dolby Vision metadata.':
    p==='709'?'Rec.709 SDR • No input transform.': 'Log → SDR • Apply once, without a second camera LUT.');
}
async function sample(path,time,isRef=false,requestedProfile,drop){
  message('Reading frame…');
  const {png,duration,info,photo=false}=await request('colorFrame',{source:path,time});
  if(info.includes('smpte2084')) throw Error('PQ is not HLG. Choose an HLG or SDR clip instead.');
  const hlg=info.includes('arib-std-b67');
  if(isRef && hlg) throw Error('Choose an SDR reference.');
  const img=new Image();
  img.src='data:image/png;base64,'+png;
  await img.decode();
  if(isRef){
    const canvas=document.createElement('canvas');
    const ref=stats(draw(canvas,img).data,x=>x);
    if(!ref) throw Error('Black reference frame. Choose a still instead.');
    referenceStats=ref;
    draw($('reference'),img);
    $('mix').disabled=false;
    $('refname').textContent=drop?.name || path.split(/[\\/]/).pop();
    message('Approximate color match • Adjust Mix to taste.');
  }else{
    if(source?.path!==path || requestedProfile){
      reset();
      if(hlg) $('profile').value='hlg';
      else if(photo) $('profile').value=photoProfile(path);
      else if(requestedProfile && !isPhotoProfile(requestedProfile)) $('profile').value=requestedProfile;
      else if(source?.hlg || isPhotoProfile($('profile').value)) $('profile').value='709';
    }
    const previous=source;
    if(previous?.path===path) drop=previous.drop;
    source={path,frame:draw($('before'),img),hlg,photo,drop};
    if(previous?.drop && previous.path!==path) releaseDrop(previous.drop);
    document.body.classList.add('has-source');
    source.profile=$('profile').value;
    $('scrub').hidden=photo;
    $('output').textContent=photo?'OUTPUT / sRGB':'OUTPUT / REC.709';
    $('after').width=img.width;
    $('after').height=img.height;
    $('original').textContent=drop?.name || path.split(/[\\/]/).pop();
    $('time').max=Math.max(0,duration-.12);
    $('time').value=time;
    $('seconds').value=time.toFixed(2)+'s';
    $('video').disabled=false;
    $('video').textContent=photo?'EXPORT PNG':'MAKE SDR MP4';
    hint();
  }
  paint();
}
function releaseDrop(drop){
  if(drop) request('colorDropRelease',{token:drop.token}).catch(()=>{});
}
window.addEventListener('pagehide',event=>{if(!event.persisted) releaseDrop(source?.drop);});

async function importDrop(file,isRef){
  if(isRef&&!source) throw Error('Drop your source on the left first.');
  const ext=file.name.split('.').pop().toLowerCase();
  if(!file.size || !/^(mp4|mov|mkv|avi|m4v|webm|jpg|jpeg|png|heic|heif|raw|arw|cr2|cr3|nef|nrw|raf|orf|rw2|dng|pef|srw)$/.test(ext))
    throw Error('Drop one supported photo or video.');
  const drop=await request('colorDropStart',{ext});
  drop.name=file.name;
  try{
    copying=true;
    cancelled=false;
    $('cancel').hidden=false;
    const step=1024*1024;
    for(let offset=0;offset<file.size;offset+=step){
      if(cancelled) throw Error('Import cancelled.');
      const chunk=file.slice(offset,offset+step);
      const data=await new Promise((resolve,reject)=>{
        const reader=new FileReader();
        reader.onload=()=>resolve(reader.result.split(',')[1]);
        reader.onerror=()=>reject(reader.error);
        reader.readAsDataURL(chunk);
      });
      await request('colorDropChunk',{token:drop.token,data});
      message('Importing '+file.name+' • '+Math.round(100*(offset+chunk.size)/file.size)+'%');
    }
    if(cancelled) throw Error('Import cancelled.');
    $('cancel').hidden=true;
    await sample(drop.path,0,isRef,undefined,drop);
  }finally{
    copying=false;
    if(source?.drop!==drop) releaseDrop(drop);
  }
}
function clearDrag(){
  document.body.classList.remove('dragging');
  document.querySelectorAll('[data-drop].over').forEach(zone=>zone.classList.remove('over'));
}
document.addEventListener('dragover',event=>{
  event.preventDefault();
  const zone=event.target.closest('[data-drop]');
  if(busy || !event.dataTransfer.types.includes('Files')) return;
  document.body.classList.add('dragging');
  document.querySelectorAll('[data-drop]').forEach(el=>el.classList.toggle('over',el===zone));
  event.dataTransfer.dropEffect=zone?'copy':'none';
});
document.addEventListener('dragleave',event=>{if(!event.relatedTarget) clearDrag();});
document.addEventListener('drop',event=>{
  event.preventDefault();
  clearDrag();
  const zone=event.target.closest('[data-drop]');
  if(!zone||busy) return;
  const files=event.dataTransfer.files;
  if(files.length!==1) return message('Drop one file at a time.');
  run(()=>importDrop(files[0],zone.dataset.drop==='reference'));
});
for(const id of ['open','ref']) $(id).onclick=()=>run(async()=>{
  if(id==='ref'&&!source) throw Error('Choose a source photo or video first.');
  const profile=$('profile').value;
  const kind=id==='open' && ['heic','raw'].includes(profile) ? profile : 'color';
  const {path}=await request('chooseFile',{kind});
  if(path) await sample(path,0,id==='ref');
});
$('time').onchange=()=>source&&run(()=>sample(source.path,+$('time').value));
$('profile').onchange=()=>{
  const next=$('profile').value;
  // Switching file families requires a new source. Cancellation keeps the old grade.
  if(source && (source.photo || source.hlg || isPhotoProfile(next))){
    $('profile').value=source.profile;
    return run(async()=>{
      const kind=['heic','raw'].includes(next)?next:next==='photo'?'color':'video';
      const {path}=await request('chooseFile',{kind});
      if(!path) return;
      await sample(path,0,false,next);
    });
  }
  if(source) source.profile=next;
  reset();hint();paint();
};
$('reset').onclick=()=>{reset();paint();hint();};
function balance(rgb){
  if(!rgb || Math.min(...rgb)<.04 || Math.max(...rgb)>.98) return message('Pick a midtone gray, away from clipping.');
  const [r,g,b]=rgb;
  const value=(id,n)=>$(id).value=Math.round(Math.min(100,Math.max(-100,n)));
  value('temp',200*(b-r)/(b+r));
  const mid=2*r*b/(r+b);
  value('tint',400*(g-mid)/(mid+2*g));
  paint();
  message('Estimated balance • Warmth '+$('temp').value+' / Tint '+$('tint').value);
}
$('auto').onclick=()=>{
  if(!source) return message('Choose a source photo or video first.');
  balance(stats(source.frame.data,grade($('profile').value,0,0))?.mean);
};
$('before').onclick=e=>{
  if(!source) return;
  const {width,height,data}=source.frame;
  const rect=e.target.getBoundingClientRect();
  const x=Math.floor((e.clientX-rect.left)*width/rect.width);
  const y=Math.floor((e.clientY-rect.top)*height/rect.height);
  balance(normalize(pixel(data,4*(y*width+x)),$('profile').value));
};
let raf;
for(const id of ['temp','tint','mix']) $(id).oninput=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(paint);};
for(const id of ['cube','video']) $(id).onclick=()=>run(async()=>{
  const cube=makeCube(transform(),$('profile').value);
  if(!bridge && id==='cube'){
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([cube],{type:'text/plain'}));
    a.download='Color-DNA.cube';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),5000);
    return;
  }
  $('cancel').hidden=id!=='video';
  message('Saving to Downloads…');
  const result=await request(id==='cube'?'colorCube':source?.photo?'colorPhoto':'colorVideo',{cube,source:source?.path});
  message('Saved • '+result.path);
});
