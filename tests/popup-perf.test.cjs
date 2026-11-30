'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../popup.js'), 'utf8');
// Extract declarations by their explicit neighboring declaration markers, not line numbers.
function between(start, end) {
  const begin = source.indexOf(start);
  assert.notEqual(begin, -1, `Missing source marker: ${start}`);
  const finish = source.indexOf(end, begin + start.length);
  assert.notEqual(finish, -1, `Missing source marker: ${end}`);
  return source.slice(begin, finish);
}
const context = {
  window: {},
  getSharedRef(value) {
    if (typeof value !== 'string') return null;
    return value.match(/^\{\{shared:([^}]+)\}\}$/)?.[1] || null;
  },
  // Lazy rendering must never invoke the auto-fill form builder on initial detail render.
  buildAutoFillHTML() { throw new Error('Auto-fill form built before its tab was opened'); }
};
vm.createContext(context);
vm.runInContext(between('function esc(s) {', 'function escRe('), context);
assert.equal(context.esc(0), '0');
assert.equal(context.esc(false), 'false');
assert.equal(context.esc(null), '');
assert.equal(context.esc(undefined), '');
assert.equal(context.esc('"\'&<>'), '&quot;&#39;&amp;&lt;&gt;');
assert.equal(context.esc('input[name="subject"]'), 'input[name=&quot;subject&quot;]');

const detailStart = source.lastIndexOf('window.buildDetailHTML = function(');
assert.notEqual(detailStart, -1, 'Missing final detail builder');
const detailEnd = source.indexOf('\n};', detailStart);
assert.notEqual(detailEnd, -1, 'Missing detail builder terminator');
vm.runInContext(source.slice(detailStart, detailEnd + '\n};'.length), context);
const profile = { fields: [{ id: 'f', name: 'Title', type: 'text' }], sharedValues: {} };
const preset = {
  id: 'v', name: 'Preset "quoted"', tags: [], data: { f: 'draft' },
  autoFill: { enabled: true, rules: [{ active: true, url: 'example.com' }] }
};
const before = JSON.stringify(preset);
const html = context.window.buildDetailHTML(preset, profile);
assert.match(html, /data-dtabp="af"\s*>\s*<\/div>/, 'Auto-fill tab must initially be an empty container');
assert.doesNotMatch(html, /class="afc-container"|id="af-preset-en"|id="af-rules-list"/, 'Hidden auto-fill controls must not be built eagerly');
assert.match(html, /data-dtab="af"/, 'Config navigation must remain available');
assert.match(html, /af-btn-indicator">1</, 'Enabled rule badge must remain visible without the form');
assert.match(html, /data-act="save"/, 'Save action must remain available');
assert.match(html, /Preset &quot;quoted&quot;/, 'Detail attributes must escape quotes');
assert.match(html, /value="draft"/, 'Selected field draft must be rendered');
assert.equal(JSON.stringify(preset), before, 'Rendering must not mutate preset data/config');
console.log('Popup performance regression tests OK: safe escaping and lazy auto-fill detail construction.');
