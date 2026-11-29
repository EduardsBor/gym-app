importScripts('./cache-ver.js');
// Keep the featured programmes available after a worker upgrade, before the old cache is cleared.
const FEATURED_BLOCK_FILES=[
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
const C=SW_CACHE,F=['./','index.html','cache-ver.js','style.css','theme.js','alt.js','stats.js','app.js','health.js','tech.js','lib.js','nutrition.js','cards.js','premium.js','features.js','csv.js','legal.js','i18n/i18n.js','i18n/dict.js','i18n/dict2.js','i18n/dict3.js','i18n/apply.js','warm.js','cd.js','place.js','prog.js','plan.js','data/blocks-index.js','blocks.js','data/blocks/mass_nov_3_g_b36.json','supabase-config.js','movekit.js','progress.js','autow.js','exscreen.js','limguard.js','vendor/supabase.js','sync.js','notify.js','profile.js','i18n/lib.en.js','i18n/lib.lv.js','i18n/tech.en.js','i18n/tech.lv.js','manifest.json','icon.svg','icon-192.png','icon-512.png','icon-512-maskable.png'];
self.addEventListener('install',e=>{self.skipWaiting();e.waitUntil(caches.open(C).then(c=>c.addAll([...F,...FEATURED_BLOCK_FILES].map(u=>new Request(u,{cache:'reload'})))))});
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(k=>Promise.all(k.filter(x=>x!==C&&x!=='moyzal-movekit-v1').map(x=>caches.delete(x)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{if(e.request.method!=='GET')return;const u=new URL(e.request.url);if(u.hostname==='supabase.co'||u.hostname.endsWith('.supabase.co'))return;if(/\/(privacy|terms|auth-callback|delete-account)\.html$/.test(u.pathname))return;e.respondWith(fetch(e.request,{cache:'no-store'}).then(r=>{if(r.ok){const c=r.clone();caches.open(C).then(x=>x.put(e.request,c))}return r}).catch(()=>caches.match(e.request,{ignoreSearch:true}).then(m=>m||caches.match('index.html'))))});

self.addEventListener('message',e=>{
  const d=e.data||{};
  if(d.type!=='cache-block')return;
  const url=String(d.url||'');
  if(!/^data\/blocks\/[a-z0-9_]+\.json$/.test(url)&&!/^data\/blocks\/(variants|r2|shelf)\/[a-z0-9_]+\.json$/.test(url))return;  // tech-fix-1: pilot variants; v158: r2 revisions
  const p=caches.open(C).then(c=>fetch(new Request(url,{cache:'reload'})).then(r=>{if(r.ok)return c.put(url,r)}));
  if(e.waitUntil)e.waitUntil(p);
});
