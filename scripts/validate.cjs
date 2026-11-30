'use strict';
// No package manager or build step required: node scripts/validate.cjs
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
function exists(file) {
  if (!file || path.isAbsolute(file) || file.split(/[\\/]/).includes('..')) throw new Error(`Unsafe reference: ${file}`);
  if (!fs.statSync(path.join(root, file)).isFile()) throw new Error(`Missing file: ${file}`);
}
const manifest = JSON.parse(read('manifest.json'));
if (manifest.manifest_version !== 3) throw new Error('Manifest V3 required');
if (!/^\d+(?:\.\d+){0,3}$/.test(manifest.version)) throw new Error('Invalid extension version');
const refs = [manifest.background.service_worker, manifest.action.default_popup,
  ...Object.values(manifest.icons || {}), ...Object.values(manifest.action.default_icon || {})];
for (const entry of manifest.content_scripts || []) refs.push(...(entry.js || []), ...(entry.css || []));
for (const match of read('popup.html').matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/g)) refs.push(match[1]);
refs.push('shared/schema.js'); // popup currently loads this extension-local dependency dynamically.
for (const file of new Set(refs)) exists(file);
function scripts(dir) {
  for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (['.git', 'node_modules', 'dist'].includes(entry.name)) continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) scripts(file);
    else if (/\.(js|cjs)$/.test(entry.name)) { new vm.Script(read(file), { filename: file }); console.log(`Syntax OK: ${file}`); }
  }
}
scripts('.');
const release = read('.github/workflows/release.yml');
if (!/\bshared\/\s*\\/.test(release)) throw new Error('Release package must include shared/');
console.log('Manifest, entry references, runtime dependency packaging and JavaScript syntax OK.');
