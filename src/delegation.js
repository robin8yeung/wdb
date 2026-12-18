'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {atomic,read,fail,sha}=require('./common');
const SCOPE='desktop.read';
const MAX_SECONDS=300;
const SESSION_MODE='live-v1';
const PULSE_TIMEOUT_MS=35000;
const tokenPart=/^[A-Za-z0-9_-]+$/;
const identifier=/^[A-Za-z0-9._:@-]{1,128}$/;
const domain='wdb-delegation-v1:';
function bytes(value,min,max){
 if(typeof value!=='string'||value.length>max*2||!tokenPart.test(value))throw new Error('Invalid encoding');
 const b=Buffer.from(value,'base64url');
 if(b.length<min||b.length>max||b.toString('base64url')!==value)throw new Error('Invalid encoding');
 return b;
}
function key(value){
 const k=crypto.createPublicKey({key:bytes(value,44,44),type:'spki',format:'der'});
 if(k.asymmetricKeyType!=='ed25519')throw new Error('Invalid key type');
 return k;
}
class Delegation {
 constructor(dir,deviceId){this.dir=dir;this.deviceId=deviceId;this.sessions=new Map();}
 trust(){
  try{
   const doc=read(path.join(this.dir,'platform-trust.json'),null);
   if(doc?.version===1&&doc.deviceId===this.deviceId&&doc.scope===SCOPE&&typeof doc.issuer==='string'&&identifier.test(doc.issuer)){
    return {issuer:doc.issuer,key:key(doc.publicKey),binding:sha(JSON.stringify([doc.issuer,doc.publicKey,doc.scope]))};
   }
  }catch{}
  return null;
 }
 trusted(c){return this.trust()?.binding===c.trustBinding;}
 approved(c,now=Math.floor(Date.now()/1000)){
  if(c.mode!==SESSION_MODE)return c.expiresAt>now&&this.trusted(c);
  return Boolean(c.anchor&&Date.now()-c.anchor.last<PULSE_TIMEOUT_MS&&this.trusted(c));
 }
 usable(c){
  if(c.mode===SESSION_MODE&&!c.anchor)return Date.now()<c.attachUntil&&this.trusted(c);
  return this.approved(c);
 }
 redeem(b){
  if(b?.sessionMode!==undefined&&b.sessionMode!==SESSION_MODE)throw fail('INVALID_SESSION_MODE','Unsupported platform session mode',400);
  const trust=this.trust();
  if(!trust)throw fail('DELEGATION_DISABLED','A local administrator must enroll this WDB device with a platform issuer',403);
  let claims;
  const now=Math.floor(Date.now()/1000);
  try{
   if(typeof b?.grant!=='string'||b.grant.length>4096)throw new Error();
   const parts=b.grant.split('.');
   if(parts.length!==2)throw new Error();
   const [encoded,sig]=parts;
   const payload=bytes(encoded,2,1500);
   if(!crypto.verify(null,Buffer.from(domain+encoded),trust.key,bytes(sig,64,64)))throw new Error();
   claims=JSON.parse(payload.toString('utf8'));
   const {v,iss,sub,aud,jti,iat,exp,scope,cnf}=claims;
   if(v!==1||iss!==trust.issuer||typeof sub!=='string'||!identifier.test(sub)||aud!==this.deviceId||
      typeof jti!=='string'||!(/^[a-f0-9]{32}$/).test(jti)||!Number.isSafeInteger(iat)||
      !Number.isSafeInteger(exp)||iat>now+10||iat>=exp||exp<=now||exp-iat>MAX_SECONDS||scope!==SCOPE)throw new Error();
   if(!crypto.verify(null,Buffer.from(domain+'proof:'+b.grant),key(cnf),bytes(b.proof,64,64)))throw new Error();
  }catch{throw fail('INVALID_GRANT','Grant, scope, device, expiry or client proof is invalid',403);}
  const ledger=path.join(this.dir,'platform-used-grants.json');
  let used;
  try{used=read(ledger,[]);}catch{throw fail('DELEGATION_STORAGE_INVALID','Platform replay protection is unavailable',503);}
  if(!Array.isArray(used)||!used.every(r=>typeof r?.key==='string'&&Number.isSafeInteger(r.exp)))throw fail('DELEGATION_STORAGE_INVALID','Platform replay protection is unavailable',503);
  const recent=used.filter(x=>x.exp>now);
  const replayKey=sha(JSON.stringify([claims.iss,claims.jti]));
  if(recent.some(x=>x.key===replayKey))throw fail('GRANT_ALREADY_USED','Request a fresh grant from the platform',409);
  if(recent.length>=1024||this.sessions.size>=128)throw fail('DELEGATION_CAPACITY','Delegated session capacity reached',429);
  // Commit the replay record before returning a credential. Credentials themselves
  // are never persisted on the server; a restart requires pulling a fresh grant.
  try{atomic(ledger,[...recent,{key:replayKey,exp:claims.exp}]);}catch{throw fail('DELEGATION_STORAGE_INVALID','Platform replay protection is unavailable',503);}
  const token=crypto.randomBytes(32).toString('base64url');
  const c={id:crypto.randomUUID(),name:claims.sub,tokenHash:sha(token),scope:SCOPE,expiresAt:claims.exp,trustBinding:trust.binding,delegated:true};
  if(b.sessionMode===SESSION_MODE){c.mode=SESSION_MODE;c.attachUntil=Math.min(claims.exp*1000,Date.now()+15000);}
  this.sessions.set(c.tokenHash,c);
  return {c,token};
 }
}
module.exports={Delegation,SCOPE,SESSION_MODE};
