'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const net=require('node:net');
const {createServer}=require('node:http');
const crypto=require('node:crypto');
const {fixture,until}=require('./stream-fixture');
const {api,withTransport}=require('../src/client-transport');
const {grantKey}=require('../src/client-grant');
const {main}=require('../src/cli');
const {Delegation}=require('../src/delegation');

test('platform grants through the real CLI, pinned TLS and TCP relay without altering legacy pairing',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wdb-grant-test-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 let approvals=0;
 // Never call the installed desktop helper on a host that runs WDB already.
 const helper=createServer((_req,res)=>{res.writeHead(401);res.end();});
 await new Promise(r=>helper.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise(r=>{helper.close(r);helper.closeAllConnections();}));
 const {bridge,device}=await fixture(t,{delegationDir:dir,helperPort:helper.address().port,approvePairing:async()=>{approvals++;return {decision:'approved',remember:true};}});
 const pin=device.fingerprint, cfg=path.join(dir,'config');
 const invoke=async(...a)=>{
  let out='',err='';
  const exit=await main([...a,'--config',cfg,'--json'],{stdout:{write:s=>{out+=s;}},stderr:{write:s=>{err+=s;}}});
  return {exit,response:JSON.parse(out),err};
 };
 const enroll=await invoke('grant-key');
 assert.equal(enroll.exit,0);
 const localKey=await grantKey(cfg);
 assert.equal(enroll.response.data.publicKey,localKey.publicKey);
 const issuer=crypto.generateKeyPairSync('ed25519');
 const trust={version:1,issuer:'test.platform',deviceId:device.deviceId,scope:'desktop.read',publicKey:issuer.publicKey.export({format:'der',type:'spki'}).toString('base64url')};
 const trustFile=path.join(dir,'platform-trust.json');
 const make=(overrides={})=>{
  const now=Math.floor(Date.now()/1000);
  const payload={v:1,iss:trust.issuer,sub:'operator@example.test',aud:device.deviceId,jti:crypto.randomBytes(16).toString('hex'),iat:now,exp:now+60,scope:trust.scope,cnf:localKey.publicKey,...overrides};
  const data=Buffer.from(JSON.stringify(payload)).toString('base64url');
  return data+'.'+crypto.sign(null,Buffer.from('wdb-delegation-v1:'+data),issuer.privateKey).toString('base64url');
 };
 const proof=grant=>({grant,proof:crypto.sign(null,Buffer.from('wdb-delegation-v1:proof:'+grant),localKey.privateKey).toString('base64url')});
 const apiCall=(dev,method,endpoint,data)=>withTransport(()=>api(dev,method,endpoint,data,2500,{reconnectMs:0}));
 const seed={url:device.url,fingerprint:pin};
 const redeem=grant=>apiCall(seed,'POST','/v1/platform-grant',proof(grant));
 await assert.rejects(redeem(make()),{code:'DELEGATION_DISABLED'});
 fs.writeFileSync(trustFile,JSON.stringify(trust),{mode:0o600});
 const now=Math.floor(Date.now()/1000);
 for(const claims of [{aud:'1234567890abcdef'},{sub:''},{scope:'shell.admin'},{exp:now-1},{exp:now+600},{iat:now+30},{cnf:trust.publicKey}]){
  await assert.rejects(redeem(make(claims)),{code:'INVALID_GRANT'});
 }
 const tampered=make().split('.');
 tampered[0]=Buffer.from(JSON.stringify({sub:'other@example.test'})).toString('base64url');
 await assert.rejects(redeem(tampered.join('.')),{code:'INVALID_GRANT'});
 const grantFile=path.join(dir,'one-use.txt'),directExp=Math.floor(Date.now()/1000)+5,direct=make({exp:directExp});
 fs.writeFileSync(grantFile,direct,{mode:0o600});
 assert.equal((await invoke('connect',seed.url,'--grant-file',grantFile)).response.error.code,'FINGERPRINT_REQUIRED');
 assert.equal((await invoke('connect',seed.url,'--grant-file',grantFile,'--fingerprint','0'.repeat(64))).response.error.code,'CERTIFICATE_MISMATCH');
 const connected=await invoke('connect',seed.url,'--grant-file',grantFile,'--fingerprint',pin);
 assert.equal(connected.exit,0,JSON.stringify(connected));
 assert.doesNotMatch(connected.err,/Waiting for approval/);
 assert.equal((await invoke('connect',seed.url,'--grant-file',grantFile,'--fingerprint',pin)).response.data.state,'already_connected');
 await assert.rejects(redeem(direct),{code:'GRANT_ALREADY_USED'});
 const raceGrant=make();
 const racers=await Promise.allSettled([redeem(raceGrant),redeem(raceGrant)]);
 assert.equal(racers.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(racers.find(x=>x.status==='rejected').reason.code,'GRANT_ALREADY_USED');
 assert.throws(()=>bridge.streams.authorize({headers:{authorization:'Bearer '+racers.find(x=>x.status==='fulfilled').value.data.token}}),{code:'SCOPE_DENIED'});
 const freshVerifier=new Delegation(dir,device.deviceId);
 assert.throws(()=>freshVerifier.redeem(proof(direct)),{code:'GRANT_ALREADY_USED'});
 const sockets=new Set();
 const relay=net.createServer(client=>{
  const target=net.connect(bridge.server.address().port,'127.0.0.1');
  for(const s of [client,target]){sockets.add(s);s.on('close',()=>sockets.delete(s));s.on('error',()=>{client.destroy();target.destroy();});}
  client.pipe(target).pipe(client);
 });
 await new Promise(r=>relay.listen(0,'127.0.0.1',r));
 t.after(()=>{for(const s of sockets)s.destroy();return new Promise(r=>relay.close(r));});
 const route='https://127.0.0.1:'+relay.address().port;
 fs.writeFileSync(grantFile,make(),{mode:0o600});
 assert.equal((await invoke('connect',route,'--grant-file',grantFile,'--fingerprint',pin)).exit,0);
 const stored=JSON.parse(fs.readFileSync(path.join(cfg,'devices.json'))).devices;
 const directDevice=stored.find(d=>d.url===seed.url),relayed=stored.find(d=>d.url===route);
 assert.equal((await apiCall(relayed,'GET','/v1/info')).data.scope,'desktop.read');
 for(const [method,endpoint,data] of [['POST','/v1/tasks',{op:'shell',args:{admin:true}}],['POST','/v1/tasks',{op:'screenshot'}],['GET','/v1/files?path=anything'],['GET','/v1/clients'],['POST','/v1/connection',{}],['POST','/v1/local/clients',{}]]){
  await assert.rejects(apiCall(relayed,method,endpoint,data),{code:endpoint.includes('/local/')?'UNAUTHORIZED':'SCOPE_DENIED'});
 }
 const accepted=await apiCall(relayed,'POST','/v1/tasks',{op:'desktop.status',args:{admin:true},timeoutMs:1000000});
 await assert.rejects(apiCall(directDevice,'GET','/v1/tasks/'+accepted.data.id),{code:'TASK_NOT_FOUND'});
 assert.equal(approvals,1);
 assert.ok(bridge.listClients().clients.some(c=>c.id===relayed.clientId&&c.scope==='desktop.read'));
 bridge.revokeClient(relayed.clientId);
 await assert.rejects(apiCall(relayed,'GET','/v1/health'),{code:'UNAUTHORIZED'});
 const hash=crypto.createHash('sha256').update(directDevice.token).digest('hex');
 const remaining=bridge.delegation.sessions.get(hash);
 const firstPulse=remaining.anchor.last;
 await until(()=>remaining.anchor.last>firstPulse,12000);
 assert.ok(Math.floor(Date.now()/1000)>directExp);
 assert.equal((await apiCall(directDevice,'GET','/v1/info')).data.sessionMode,'live-v1');
 remaining.anchor.req.socket.destroy();
 await until(()=>!bridge.delegation.sessions.has(hash));
 await assert.rejects(apiCall(directDevice,'GET','/v1/health'),{code:'UNAUTHORIZED'});
 assert.notEqual((await invoke('connect',seed.url)).exit,0);
 assert.equal(approvals,1);
 fs.writeFileSync(grantFile,make(),{mode:0o600});
 assert.equal((await invoke('connect',seed.url,'--grant-file',grantFile,'--fingerprint',pin)).response.data.state,'connected');
 const latest=()=>JSON.parse(fs.readFileSync(path.join(cfg,'devices.json'))).devices.find(d=>d.url===seed.url);
 const manual=latest();
 assert.equal((await invoke('disconnect',seed.url)).response.data.credentialsRetained,false);
 await assert.rejects(apiCall(manual,'GET','/v1/health'),{code:'UNAUTHORIZED'});
 fs.writeFileSync(grantFile,make(),{mode:0o600});
 assert.equal((await invoke('connect',seed.url,'--grant-file',grantFile,'--fingerprint',pin)).exit,0);
 const beforeRevoke=latest();
 fs.unlinkSync(trustFile);
 await assert.rejects(apiCall(beforeRevoke,'GET','/v1/health'),e=>['GRANT_EXPIRED','UNAUTHORIZED'].includes(e.code));
 assert.equal((await apiCall(device,'GET','/v1/health')).status,'succeeded');
});
