'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const https=require('node:https');
const path=require('node:path');
const {fork}=require('node:child_process');
const {CliError,openRequest,receiveResponse,withTransport}=require('./client-transport');
const SESSION_MODE='live-v1';
async function grantKey(dir,create=false){
 const file=path.join(dir,'platform-client-key.pem');
 if(create){
  await fs.mkdir(dir,{mode:0o700,recursive:true});
  try{
   const {privateKey}=crypto.generateKeyPairSync('ed25519');
   await fs.writeFile(file,privateKey.export({type:'pkcs8',format:'pem'}),{flag:'wx',mode:0o600});
  }catch(e){if(e.code!=='EEXIST')throw e;}
 }
 try{
  const s=await fs.lstat(file);
  if(!s.isFile()||(process.platform!=='win32'&&(s.mode&0o077)!==0))throw new Error();
  const privateKey=crypto.createPrivateKey(await fs.readFile(file));
  if(privateKey.asymmetricKeyType!=='ed25519')throw new Error();
  return {privateKey,publicKey:crypto.createPublicKey(privateKey).export({type:'spki',format:'der'}).toString('base64url')};
 }catch{throw new CliError('GRANT_KEY_UNAVAILABLE','Use wdb grant-key in this protected config profile before requesting a platform grant.');}
}
async function grantRequest(dir,file){
 const {privateKey}=await grantKey(dir);
 const input=await fs.open(file,'r');
 let grant;
 try{
  const s=await input.stat();
  if(!s.isFile()||s.size>4096)throw new CliError('INVALID_GRANT','Expected a small regular grant file.');
  const buffer=Buffer.alloc(4097);
  const {bytesRead}=await input.read(buffer);
  grant=buffer.subarray(0,bytesRead).toString('utf8').trim();
 }finally{await input.close();}
 return grantProof(grant,privateKey);
}
function grantProof(grant,privateKey){
 if(typeof grant!=='string'||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(grant)||grant.length>4096)throw new CliError('INVALID_GRANT','Invalid platform grant.');
 return {grant,proof:crypto.sign(null,Buffer.from('wdb-delegation-v1:proof:'+grant),privateKey).toString('base64url')};
}
async function platformGrantRequest(dir,endpoint,fingerprint){
 let target;
 try{target=new URL(endpoint);}catch{}
 if(!target||target.protocol!=='https:'||target.username||target.password||target.search||target.hash||
    !/^\/api\/devices\/[A-Za-z0-9-]{1,80}\/ops-wdb-grant$/.test(target.pathname)){
  throw new CliError('INVALID_GRANT_URL','Use the exact HTTPS WDB grant URL supplied by your platform.');
 }
 const {privateKey,publicKey}=await grantKey(dir);
 async function post(body){
  const data=JSON.stringify({...body,publicKey,fingerprint});
  const chunks=await new Promise((resolve,reject)=>{
   const request=https.request(target,{method:'POST',rejectUnauthorized:true,minVersion:'TLSv1.2',agent:false,
    signal:AbortSignal.timeout(8000),headers:{'content-type':'application/json','content-length':Buffer.byteLength(data),'cache-control':'no-store'}},response=>{
    if(response.statusCode!==200){
     response.destroy();
     reject(new CliError('PLATFORM_GRANT_DENIED',`The platform denied the grant (HTTP ${response.statusCode}). Check per-device enrollment.`));
     return;
    }
    let len=0;
    const chunks=[];
    response.on('data',c=>{
     len+=c.length;
     if(len>8192){
      reject(new CliError('INVALID_PLATFORM_RESPONSE','Platform grant response exceeds the size limit.'));
      response.destroy();
     }else chunks.push(c);
    });
    response.once('end',()=>resolve(chunks));
    response.once('error',()=>reject(new CliError('PLATFORM_UNREACHABLE','Platform connection closed during authorization.')));
   });
   request.once('error',()=>reject(new CliError('PLATFORM_UNREACHABLE','Cannot contact the platform over verified HTTPS; check the URL, CA and network.')));
   request.end(data);
  });
  try{
   const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
   if(result.success!==true||!result.data)throw new Error();
   return result.data;
  }catch{throw new CliError('INVALID_PLATFORM_RESPONSE','Platform grant response is invalid.');}
 }
 const {nonce}=await post({action:'challenge'});
 if(typeof nonce!=='string'||!(/^[A-Za-z0-9_-]{43}$/).test(nonce))throw new CliError('INVALID_PLATFORM_RESPONSE','Platform challenge is invalid.');
 const proof=crypto.sign(null,Buffer.from('cloud-wdb-operator-v1:'+target.origin+target.pathname+':'+nonce),privateKey).toString('base64url');
 const {grant}=await post({action:'issue',nonce,proof});
 return grantProof(grant,privateKey);
}
function startPlatformSession(device,dir){
 return new Promise((resolve,reject)=>{
  // Credentials travel exclusively over inherited IPC, never argv or environment.
  const child=fork(path.join(__dirname,'cli.js'),['__platform-session-worker'],{detached:true,windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
  const fail=()=>{
   clearTimeout(deadline);child.kill();
   reject(new CliError('PLATFORM_SESSION_FAILED','Could not open a persistent platform connection. Request a fresh grant.'));
  };
  const deadline=setTimeout(fail,12000);
  child.once('error',fail);child.once('exit',fail);
  child.once('message',message=>{
   if(message!=='ready'){fail();return;}
   clearTimeout(deadline);
   child.removeListener('exit',fail);
   resolve({
    activate(){child.send({committed:true},error=>{if(error){child.kill();return;}if(child.connected)child.disconnect();child.unref();});},
    stop(){child.kill();},
   });
  });
  child.send({device:{url:device.url,fingerprint:device.fingerprint,token:device.token,deviceId:device.deviceId,clientId:device.clientId},dir},error=>{if(error)fail();});
 });
}
function platformSessionWorker(){
 if(!process.send)return;
 let request,active=false,ended=false,timer,stopped;
 const stop=()=>{
  if(ended)return;
  ended=true;clearInterval(timer);request?.destroy();if(process.connected)process.disconnect();stopped?.();
 };
 process.on('disconnect',()=>{if(!active)stop();});
 process.on('message',message=>{if(message?.committed===true)active=true;});
 process.once('message',({device,dir}={})=>{
  if(!device||!path.isAbsolute(dir||'')){stop();return;}
  withTransport(async()=>{
   const finished=new Promise(resolve=>{stopped=resolve;});
   request=await openRequest(device,'POST','/v1/platform-session',{'transfer-encoding':'chunked'},35000);
   if(ended){request.destroy();return;}
   const responsePending=receiveResponse(request);
   request.write('1');
   const response=await responsePending;
   if(response.statusCode!==200||response.headers['x-wdb-session']!==SESSION_MODE||response.headers['x-content-device-id']!==device.deviceId){response.destroy();stop();return;}
   let last=Date.now();let ready=false;
   response.on('data',chunk=>{
    if(chunk.length>16||chunk.some(byte=>byte!==49)){stop();return;}
    last=Date.now();
    if(!ready){ready=true;if(!process.connected){stop();return;}process.send('ready',error=>{if(error)stop();});}
   });
   response.once('end',stop);response.once('error',stop);response.once('close',stop);request.once('error',stop);
   let polling=false;
   timer=setInterval(async()=>{
    if(ended||polling)return;
    polling=true;
    try{
     if(Date.now()-last>=30000){stop();return;}
     if(!active){if(!request.write('1'))stop();return;}
     const cfg=JSON.parse(await fs.readFile(path.join(dir,'devices.json'),'utf8'));
     if(ended)return;
     if(!cfg.devices?.some(d=>d.url===device.url&&d.clientId===device.clientId&&d.connected!==false&&d.token===device.token)||!request.write('1'))stop();
    }catch{stop();}finally{polling=false;}
   },8000);
   await finished;
  }).catch(stop);
 });
}
module.exports={grantKey,grantRequest,platformGrantRequest,startPlatformSession,platformSessionWorker,SESSION_MODE};
