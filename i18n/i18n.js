'use strict';
// Localization engine. UI source strings are Russian; DICT (dict.js) maps them to EN/LV.
// Rendered DOM is translated automatically (text nodes + placeholder/aria-label/title), longest phrase first.
const LANGS={ru:'Русский',en:'English',lv:'Latviešu'};
const LANG=(()=>{try{const s=JSON.parse(localStorage.getItem('gym')||'null');if(s&&LANGS[s.lang])return s.lang}catch(e){}
 const n=(navigator.languages||[navigator.language||'']).map(x=>String(x).slice(0,2).toLowerCase()).find(x=>LANGS[x]);return n||'ru'})();
const LOC={ru:'ru-RU',en:'en-GB',lv:'lv-LV'}[LANG];
// LV workout-count noun: 1/21/31… → treniņš; 11–19 and *0 → treniņu; else treniņi.
function lvTreninWord(n){n=Math.abs(parseInt(n,10)||0);const r=n%100;if((r>=11&&r<=19)||n%10===0)return'treniņu';if(n%10===1)return'treniņš';return'treniņi'}
document.documentElement.lang=LANG;
const CYR=/[А-Яа-яЁё]/;
let TRM=null,TRE=null,TRX=null;
function trInit(){if(TRM||LANG==='ru')return;const i=LANG==='en'?1:2;TRM=new Map();TRE=new Map();
 DICT.concat(typeof DICT2!=='undefined'?DICT2:[],typeof DICT3!=='undefined'?DICT3:[]).forEach(r=>{if(r[i]!=null)TRM.set(r[0],r[i])});DICT_EXACT.forEach(r=>TRE.set(r[0],r[i]));
 const keys=[...TRM.keys()].sort((a,b)=>b.length-a.length).map(k=>k.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
 TRX=new RegExp('(?<![\\p{L}])(?:'+keys.join('|')+')(?![\\p{L}])','gu')}
function tr(s){if(LANG==='ru'||s==null)return s;s=String(s);if(!CYR.test(s))return s;trInit();const t=s.trim();
 if(LANG==='lv'){
  const interval=/^(\d+) сери[ияй]+ по (\d+) секунд\. После каждой серии (\d+) секунд восстановления\. Время блока включает паузы\.$/.exec(t);
  if(interval)return s.replace(t,`Veic ${interval[1]} sērijas pa ${interval[2]} sekundēm. Pēc katras sērijas atpūties ${interval[3]} sekundes. Pauzes ir iekļautas kopējā laikā.`);
  s=s.replace(/(\d+:\d{2}) ч(?=\s|$)/g,'$1 h');
 }
 if(TRE.has(t))return s.replace(t,TRE.get(t));if(TRM.has(t))return s.replace(t,TRM.get(t));return s.replace(TRX,m=>TRM.get(m))}
const SKIP=new Set(['SCRIPT','STYLE','TEXTAREA']);
function trText(n){const p=n.parentNode;if(!p||SKIP.has(p.nodeName)||(p.closest&&p.closest('[data-noi18n]')))return;if(!CYR.test(n.data))return;const v=tr(n.data);if(v!==n.data)n.data=v}
function trAttrs(el){if(el.closest('[data-noi18n]'))return;for(const a of ['placeholder','aria-label','title']){const v=el.getAttribute(a);if(v&&CYR.test(v)){const t=tr(v);if(t!==v)el.setAttribute(a,t)}}}
// D5 (v152 QA): a TEXTAREA added directly (e.g. #notes right under #app) keeps its typed text, but its placeholder is translated.
function trTree(root){if(LANG==='ru')return;if(root.nodeType===3)return trText(root);if(root.nodeType!==1)return;if(SKIP.has(root.nodeName)){if(root.nodeName==='TEXTAREA')trAttrs(root);return}
 trAttrs(root);root.querySelectorAll('[placeholder],[aria-label],[title]').forEach(trAttrs);
 const w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT);let n;const L=[];while((n=w.nextNode()))L.push(n);L.forEach(trText)}
if(LANG!=='ru'){
 new MutationObserver(ms=>{for(const m of ms){if(m.type==='characterData')trText(m.target);else m.addedNodes.forEach(trTree)}})
  .observe(document.documentElement,{childList:true,subtree:true,characterData:true});
 const oc=window.confirm.bind(window),oa=window.alert.bind(window);window.confirm=m=>oc(tr(m));window.alert=m=>oa(tr(m));
 document.addEventListener('DOMContentLoaded',()=>{trTree(document.body);document.title=tr(document.title)});
}
