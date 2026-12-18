'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const {CliError}=require('./client-transport');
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
  const response=await fetch(target,{method:'POST',redirect:'error',cache:'no-store',
   headers:{'content-type':'application/json'},signal:AbortSignal.timeout(8000),
   body:JSON.stringify({...body,publicKey,fingerprint})}).catch(()=>{
    throw new CliError('PLATFORM_UNREACHABLE','Cannot contact the platform over verified HTTPS; check the URL, CA and network.');
   });
  if(!response.ok){
   await response.body?.cancel();
   throw new CliError('PLATFORM_GRANT_DENIED',`The platform denied the grant (HTTP ${response.status}). Check per-device enrollment.`);
  }
  const chunks=[];
  let len=0;
  for await(const c of response.body??[]){
   len+=c.length;
   if(len>8192)throw new CliError('INVALID_PLATFORM_RESPONSE','Platform grant response exceeds the size limit.');
   chunks.push(c);
  }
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
module.exports={grantKey,grantRequest,platformGrantRequest};
