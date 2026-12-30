'use strict';
const fs=require('node:fs'), cp=require('node:child_process'), path=require('node:path');
const assert=require('node:assert/strict');
const hash=(b,alg='sha256')=>require('node:crypto').createHash(alg).update(b).digest('hex');
const app='4e224d6e2d524638b00d9b6deab678b70d19eeae', ci='414fb3089cef290db107ac33dcc82e0ce1859383';
const input=dir=>(...args)=>{const cwd=path.resolve(__dirname,'..',dir);
  return cp.execFileSync('git',['-c','safe.directory='+cwd.replaceAll('\\','/'),...args],{cwd,maxBuffer:10e6});};
function check(){
 const base=input('V199-demo-date-tests'), repo=input('V199-006-ci-local/overlay');
 assert.equal(base('rev-parse',app+'^{tree}').toString().trim(),'34f70fba4a3e9b4544351065d47a811c38a07f85');
 const get=file=>repo('show',ci+':.github/p0-qa/'+file), pairs=file=>get(file).toString().trim().split(/\r?\n/).map(x=>x.split(/\s+/));
 const shas=new Map(pairs('pins.sha256').map(([sha,name])=>[name,sha]));
 const files={},proof=[];
 for(const [blob,name] of pairs('pins.txt')){
  const own=/^sql\/00[56]_/.test(name);
  const bytes=own?get(name):repo('show',ci+':'+name);
  assert.equal(hash(bytes),shas.get(name));
  assert.equal(hash(Buffer.concat([Buffer.from('blob '+bytes.length+'\0'),bytes]),'sha1'),blob);
  const sql=name.endsWith('.sql'), candidate=sql||name==='vendor/supabase.js';
  if(candidate) assert.deepEqual(base('show',app+':'+name),bytes);
  proof.push({name,blob,sha256:hash(bytes),candidate});
  if(sql) files[name.split('/')[1]]=bytes;
 }
 assert.equal(proof.length,12);assert.equal(shas.size,12);assert.equal(Object.keys(files).length,6);
 assert.equal(proof.filter(x=>x.candidate).length,7);
 return {files,proof:{app,ci,inputs:proof}};
}
function sql(){
 const pins=JSON.parse(fs.readFileSync(path.join(__dirname,'inputs.json'),'utf8'));
 assert.equal(pins.app,app);assert.equal(pins.ci,ci);
 const dir=path.join(__dirname,'inputs');
 const local=fs.existsSync(dir)?null:check();
 if(local) assert.deepEqual(local.proof,pins);
 const out={};
 for(const item of pins.inputs.filter(x=>x.name.endsWith('.sql'))){
  const n=path.basename(item.name);
  const bytes=local?local.files[n]:fs.readFileSync(path.join(dir,n));
  assert.equal(hash(bytes),item.sha256);out[n.slice(0,3)+(n.includes('rollback')?'R':'')]=bytes.toString();
 }
 assert.deepEqual(Object.keys(out).sort(),['001','004','005','005R','006','006R']);
 return out;
}
module.exports={hash,sql};
if(require.main===module){
 const {files,proof}=check();
 if(process.argv[2]==='--stage'){
  assert.deepEqual(proof,JSON.parse(fs.readFileSync(path.join(__dirname,'inputs.json'),'utf8')));
  const dir=path.join(__dirname,'inputs');fs.mkdirSync(dir,{mode:0o700});
  for(const [name,bytes] of Object.entries(files)) fs.writeFileSync(path.join(dir,name),bytes,{flag:'wx',mode:0o600});
  for(const name of ['sql/006_catalog_gateway.cjs','vendor/supabase.js']){
   const b=input('V199-006-ci-local/overlay')('show',ci+':'+(name.startsWith('sql/')?'.github/p0-qa/':'')+name);
   assert.equal(hash(b),proof.inputs.find(x=>x.name===name).sha256);
   fs.mkdirSync(path.join(dir,path.dirname(name)),{mode:0o700});
   fs.writeFileSync(path.join(dir,name),b,{flag:'wx',mode:0o600});
  }
 }else console.log(JSON.stringify(proof,null,2));
}
