'use strict';
// Imported only by the opt-in private cluster harness. No URL, existing DB,
// real users or externally supplied keys. SDK HTTP goes to a private socket.
const {spawn}=require('node:child_process'),http=require('node:http');
const {randomBytes,createHmac}=require('node:crypto'),assert=require('node:assert/strict');
const {setTimeout:sleep}=require('node:timers/promises');
const fs=require('node:fs');
module.exports=async function start(root,env){
 if(process.platform!=='linux'||process.getuid()===0||!/^\/tmp\/gc-workout-pg-[\w-]+$/.test(root)||
    env.PGHOST!==root||fs.realpathSync(root)!==root||fs.statSync(root).mode&0o077||
    process.argv[2]!=='--isolated'||process.argv[3]!=='--postgrest')throw Error('private cluster required');
 const socketPath=root+'/api-'+randomBytes(4).toString('hex')+'.sock',secret=randomBytes(48).toString('hex');
 const token=uid=>{
   const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
   const body=enc({alg:'HS256',typ:'JWT'})+'.'+enc({sub:uid,role:'authenticated',exp:Math.floor(Date.now()/1000)+180});
   return body+'.'+createHmac('sha256',secret).update(body).digest('base64url');
 };

 const proc=spawn('postgrest',[],{cwd:root,env:{...env,PGUSER:'gc_gateway',
   PGRST_DB_URI:'postgresql://gc_gateway@/postgres?host='+encodeURIComponent(root),
   PGRST_DB_SCHEMAS:'public',PGRST_DB_ANON_ROLE:'anon',PGRST_DB_CHANNEL_ENABLED:'false',
   PGRST_SERVER_HOST:'127.0.0.1',PGRST_SERVER_UNIX_SOCKET:socketPath,PGRST_JWT_SECRET:secret,
   PGRST_LOG_LEVEL:'crit'},stdio:'ignore'});
 const end=new Promise(r=>{proc.once('error',r);proc.once('exit',r)});
 const close=async()=>{
   if(proc.pid&&proc.exitCode===null&&proc.signalCode===null)proc.kill('SIGTERM');
   await Promise.race([end,sleep(4000,null,{ref:false}).then(()=>{throw Error('test gateway did not exit')})]);
 };
 const send=(url,init={})=>new Promise((resolve,reject)=>{
   const u=new URL(url);
   if(u.origin!=='https://synthetic.invalid'||!u.pathname.startsWith('/rest/v1/'))return reject(Error('unexpected route'));
   const headers=Object.fromEntries(new Headers(init.headers));
   delete headers.apikey;
   const req=http.request({socketPath,path:u.pathname.slice(8)+u.search,method:init.method,headers,agent:false},res=>{
     const buffers=[];res.on('data',x=>buffers.push(x));res.on('error',reject);
     res.on('end',()=>resolve(new Response(res.statusCode===204?null:Buffer.concat(buffers),{status:res.statusCode,headers:res.headers})));
   });
   req.on('error',reject);req.setTimeout(5000,()=>req.destroy(Error('test gateway timeout')));req.end(init.body);
 });
 try{
   global.self=global;
   const {createClient}=require('../vendor/supabase.js');
   const connect=uid=>{
     if(typeof uid!=='string'||!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(uid))
       throw Error('valid synthetic owner required');
     const key=token(uid);
     const fetchForOwner=(url,init)=>{
       const authorization=new Headers(init?.headers).get('authorization');
       if(authorization!=='Bearer '+key)throw Error('test gateway owner mismatch');
       const {sub}=JSON.parse(Buffer.from(key.split('.')[1],'base64url'));
       if(sub!==uid)throw Error('test gateway owner mismatch');
       return send(url,init);
     };
     return createClient('https://synthetic.invalid',key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:fetchForOwner}});
   };
   const users=()=>connect('11111111-1111-4111-8111-111111111111').from('user_state');
   const until=Date.now()+10000;
   while(true){
     if(proc.exitCode!==null||Date.now()>until)throw Error('test gateway unavailable');
     if(fs.existsSync(socketPath)&&(await users().select('user_id')).status===200)break;
     await sleep(100);
   }
   return {connect,close};
 }catch(e){await close();throw e}
};
