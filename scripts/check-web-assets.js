#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const { build } = require('./build-legal-pages.js');

const REQUIRED_LEGAL_PAGES = ['privacy.html', 'terms.html'];

function check(dir) {
  const generated = build();
  for (const file of REQUIRED_LEGAL_PAGES) {
    const target = path.join(dir, file);
    if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
      throw new Error(`Missing required legal page: ${target}`);
    }
    if (fs.readFileSync(target, 'utf8') !== generated[file]) {
      throw new Error(`Stale legal page: ${target}; run node scripts/build-legal-pages.js`);
    }
  }
}

module.exports = { check, REQUIRED_LEGAL_PAGES };
if (require.main === module) {
  try { check(path.join(__dirname, '..', 'www')); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
