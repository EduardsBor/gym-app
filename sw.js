importScripts('./cache-ver.js');
// Keep the featured programmes available after a worker upgrade, before the old cache is cleared.
const FEATURED_BLOCK_FILES=[
  'data/blocks/shelf/fit_nov_3_g_b36_s3.json',
  'data/blocks/shelf/mass_nov_3_g_b36_s3.json',
  'data/blocks/shelf/str_nov_3_g_b36_s3.json',
  'data/blocks/shelf/loss_nov_3_g_b36_s3.json',
  'data/blocks/shelf/fit_nov_2_g_b32_s3.json',
  'data/blocks/shelf/mass_mid_4_g_b36_s3.json',
  'data/blocks/shelf/fit_nov_3_b_nobar_b36_s3.json',
  'data/blocks/shelf/mass_nov_3_b_nobar_b36_s3.json',
  'data/blocks/shelf/str_nov_3_b_nobar_b36_s3.json',
  'data/blocks/shelf/loss_nov_3_b_nobar_b36_s3.json',
  'data/blocks/shelf/fit_nov_2_b_nobar_b32_s3.json',
  'data/blocks/shelf/mass_mid_4_b_nobar_b36_s3.json',
  'data/blocks/fit_nov_3_g_b36.json',
  'data/blocks/mass_nov_3_g_b36.json',
  'data/blocks/str_nov_3_g_b36.json',
  'data/blocks/loss_nov_3_g_b36.json',
  'data/blocks/fit_nov_2_g_b32.json',
  'data/blocks/mass_mid_4_g_b36.json',
  'data/blocks/fit_nov_3_b_nobar_b36.json',
  'data/blocks/mass_nov_3_b_nobar_b36.json',
  'data/blocks/str_nov_3_b_nobar_b36.json',
  'data/blocks/loss_nov_3_b_nobar_b36.json',
  'data/blocks/fit_nov_2_b_nobar_b32.json',
  'data/blocks/mass_mid_4_b_nobar_b36.json',
  'data/blocks/shelf/mass_mid_4_b_nobar_b36_s2.json',
  'data/blocks/shelf/mass_mid_4_g_b36_s2.json',
  'data/blocks/shelf/mass_nov_3_b_nobar_b36_s2.json',
  'data/blocks/shelf/mass_nov_3_g_b36_s2.json',
  'data/blocks/shelf/fit_nov_3_b_nobar_b36_s2.json',
  'data/blocks/shelf/str_nov_3_b_nobar_b36_s2.json',
  'data/blocks/shelf/loss_nov_3_b_nobar_b36_s2.json',
  'data/blocks/shelf/fit_nov_2_b_nobar_b32_s2.json',
];
const COACH_MASS_FILES=['n','m','a'].flatMap(l=>['h','g'].flatMap(p=>[2,3,4].map(n=>'data/blocks/coachmass/mass_coach_'+l+'_'+p+n+'_v1.json')));
const COACH_LOSS_FILES=['n','m','a'].flatMap(l=>['h','g'].flatMap(p=>[2,3,4].map(n=>'data/blocks/coachloss/loss_coach_'+l+'_'+p+n+'_v1.json')));
const C=SW_CACHE,F=['./','index.html','cache-ver.js','style.css','theme.js','alt.js','stats.js','app.js','health.js','tech.js','lib.js','nutrition.js','cards.js','premium.js','features.js','csv.js','legal.js','i18n/i18n.js','i18n/dict.js','i18n/dict2.js','i18n/dict3.js','i18n/apply.js','warm.js','cd.js','place.js','prog.js','plan.js','data/blocks-index.js','blocks.js','supabase-config.js','movekit.js','progress.js','autow.js','exscreen.js','limguard.js','vendor/supabase.js','sync.js','notify.js','profile.js','i18n/lib.en.js','i18n/lib.lv.js','i18n/tech.en.js','i18n/tech.lv.js','manifest.json','icon.svg','icon-192.png','icon-512.png','icon-512-maskable.png'];
const BLOCK_FILE=/^data\/blocks\/(?:(?:variants|r2|shelf|coach30i|coachstrength|coachmass|coachloss)\/)?[a-z0-9_]+\.json$/;
const RELEASE_CACHE=/^moyzal-v(\d+)(?:-[a-z0-9]+)*$/;
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll([...new Set([...F,...FEATURED_BLOCK_FILES,...COACH_MASS_FILES,...COACH_LOSS_FILES])].map(u=>new Request(u,{cache:'reload'})))))});
async function activateRelease(){
  const previous=(await caches.keys()).filter(name=>name!==C&&name!=='moyzal-movekit-v1'&&RELEASE_CACHE.test(name))
    .sort((a,b)=>Number(RELEASE_CACHE.exec(b)[1])-Number(RELEASE_CACHE.exec(a)[1]));
  if(previous.length){
    const current=await caches.open(C);
    const scope=self.registration.scope;
    // Saved programmes outside the featured set were cached on demand. Keep only
    // canonical static programme JSON, without overwriting this release's precache.
    for(const name of previous){
      const old=await caches.open(name);
      for(const request of await old.keys()){
        if(!request.url.startsWith(scope)||!BLOCK_FILE.test(request.url.slice(scope.length)))continue;
        if(await current.match(request))continue;
        const response=await old.match(request);
        if(response&&response.ok&&/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')||'')){
          await current.put(request,response);
        }
      }
    }
    await Promise.all(previous.map(name=>caches.delete(name)));
  }
  await self.clients.claim();
}
self.addEventListener('activate',e=>e.waitUntil(activateRelease()));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);if(u.hostname==='supabase.co'||u.hostname.endsWith('.supabase.co'))return;if(/\/(privacy|terms|auth-callback|delete-account)\.html$/.test(u.pathname))return;e.respondWith(fetch(e.request,{cache:'no-store'}).then(r=>{if(r.ok){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(m=>m||caches.match('index.html'))))});

self.addEventListener('message',e=>{
  const d=e.data||{};
  if(d.type!=='cache-block')return;
  const url=String(d.url||'');
  if(!BLOCK_FILE.test(url))return;
  const p=caches.open(C).then(c=>fetch(new Request(url,{cache:'reload'})).then(r=>{if(r.ok)return c.put(url,r)}));
  if(e.waitUntil)e.waitUntil(p);
});
