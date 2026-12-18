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
 if(!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(grant)||grant.length>4096)throw new CliError('INVALID_GRANT','Invalid platform grant file.');
 return {grant,proof:crypto.sign(null,Buffer.from('wdb-delegation-v1:proof:'+grant),privateKey).toString('base64url')};
}
module.exports={grantKey,grantRequest};
