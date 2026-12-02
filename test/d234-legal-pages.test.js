'use strict';
// D-234: public privacy.html / terms.html from legal.js (RU/EN/LV), no app scripts / SW / sign-in gate; links on the sign-in screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const { build } = require('../scripts/build-legal-pages.js');
const { check, REQUIRED_LEGAL_PAGES } = require('../scripts/check-web-assets.js');

test('Android web assets require both current generated legal pages', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gc-legal-assets-'));
  try {
    const generated = build();
    for (const file of REQUIRED_LEGAL_PAGES) fs.writeFileSync(path.join(dir, file), generated[file]);
    assert.doesNotThrow(() => check(dir));
    fs.unlinkSync(path.join(dir, 'terms.html'));
    assert.throws(() => check(dir), /Missing required legal page:.*terms\.html/);
    fs.writeFileSync(path.join(dir, 'terms.html'), 'outdated');
    assert.throws(() => check(dir), /Stale legal page:.*terms\.html/);
  } finally {
    for (const file of REQUIRED_LEGAL_PAGES) {
      const target = path.join(dir, file);
      if (fs.existsSync(target)) fs.unlinkSync(target);
    }
    fs.rmdirSync(dir);
  }
});

test('D-234: privacy.html and terms.html are up to date with legal.js', () => {
  const out = build();
  for (const f of ['privacy.html', 'terms.html']) assert.equal(read(f), out[f], f + ' is stale: run node scripts/build-legal-pages.js');
});

test('D-234: pages have all three languages, no scripts, no service worker, no sign-in', () => {
  for (const f of ['privacy.html', 'terms.html']) {
    const h = read(f);
    for (const l of ['ru', 'en', 'lv']) assert.match(h, new RegExp(`<section id="${l}" lang="${l}">`));
    assert.doesNotMatch(h, /<script|serviceWorker|sw\.js|supabase-config|vendor\/supabase/i);
  }
  assert.match(read('privacy.html'), /Политика конфиденциальности[\s\S]*Privacy Policy[\s\S]*Privātuma politika/);
  assert.match(read('terms.html'), /Условия использования[\s\S]*Terms of Use[\s\S]*Lietošanas noteikumi/);
  assert.match(read('sw.js'), /\(privacy\|terms\|auth-callback\|delete-account\)\\\.html\$\/\.test\(u\.pathname\)\)return;/);
});

test('local legal pages link to each other in RU, EN and LV and return to app root', () => {
  for (const [file, other] of [['privacy.html', 'terms.html'], ['terms.html', 'privacy.html']]) {
    const html = read(file);
    for (const lang of ['ru', 'en', 'lv']) {
      assert.match(html, new RegExp(`<section id="${lang}" lang="${lang}">[\\s\\S]*?href="${other}#${lang}"`));
    }
    assert.match(html, /href="\.\/">GymCaptain<\/a>/);
  }
});

test('privacy pages state explicit calorie sync consent and use clean Sentry URLs in every language', () => {
  const html = read('privacy.html');
  for (const phrase of [
    'Мы синхронизируем с облаком оценку и сведения о том, как она получена, только с вашего явного согласия.',
    'We sync the estimate and information about how it was obtained to the cloud only with your explicit consent.',
    'Aprēķinu un informāciju par to, kā tas iegūts, sinhronizējam ar mākoni tikai ar jūsu nepārprotamu piekrišanu.'
  ]) assert.ok(html.includes(phrase), phrase);
  for (const link of ['https://sentry.io/privacy/', 'https://docs.sentry.io/organization/data-storage-location/']) {
    assert.equal(html.split(`href="${link}"`).length - 1, 3, link);
  }
  assert.doesNotMatch(html, /href="https:\/\/(?:sentry\.io|docs\.sentry\.io)[^"]*(?:\)\.|\.)"/);
});

test('D-234: Google sign-in clause (name, email, profile photo) in all three languages', () => {
  const h = read('privacy.html');
  assert.match(h, /войти через Google: тогда Google передаёт нам только имя, адрес электронной почты и фото профиля/);
  assert.match(h, /sign in with Google: in that case Google shares with us only your name, email address and profile photo/);
  assert.match(h, /pieteikties arī ar Google: tad Google mums nodod tikai vārdu, e-pasta adresi un profila foto/);
  assert.match(read('legal.js'), /фото профиля/);
});

test('D-234: sign-in screen has small «Конфиденциальность · Условия» links; LV per D-216', () => {
  const s = read('sync.js');
  assert.match(s, /id="mzlegal"[^`]*href="privacy\.html"[^`]*>Конфиденциальность<\/a> · <a href="terms\.html"[^`]*>Условия<\/a>/);
  const d3 = read('i18n/dict3.js');
  assert.ok(d3.includes("['Конфиденциальность','Privacy','Privātums']"));
  assert.ok(d3.includes("['Условия','Terms','Noteikumi']"));
  const lv = read('docs/LV-NEW-LEGAL-PAGES.md');
  assert.doesNotMatch(lv, /sērij/i);
  assert.doesNotMatch(lv.replace(/atspiedien|asinsspiedien/gi, ''), /spiedien/i);
});

test('D-235: owner and email filled in, no placeholders or draft marks, account sentence is current', () => {
  const legal = read('legal.js');
  for (const f of ['legal.js', 'privacy.html', 'terms.html']) {
    const h = read(f);
    assert.doesNotMatch(h, /\[\.\.\]|\[email\]|\[e-mail\]|\[e-pasts\]|\[Владелец\]|\[Owner\]|\[Īpašnieks\]|ПРОВЕРИТЬ|ЧЕРНОВИК|MELNRAKSTS|\bDRAFT\b/, f);
    assert.ok(h.includes('support@gymcaptain.app'), f); // D-250
    assert.ok(!h.includes('gymcaptain.app@gmail.com'), f);
  }
  assert.ok(legal.includes('Eduards Boroda (частное лицо, Латвия)'));
  assert.ok(legal.includes('Eduards Boroda (private individual, Latvia)'));
  assert.ok(legal.includes('Eduards Boroda (privātpersona, Latvija)'));
  assert.doesNotMatch(legal, /Аккаунт не обязателен|An account is not required|Konts nav obligāts/);
  assert.match(legal, /Для использования Приложения нужен аккаунт \(вход по почте или через Google\)/);
  assert.match(read('privacy.html'), /https:\/\/eduardsbor\.github\.io\/gym-app\/privacy\.html/);
  assert.doesNotMatch(read('privacy.html'), /class="note"/);
  assert.ok(fs.existsSync(path.join(root, 'docs/LEGAL-TODO.md')));
});
