#!/usr/bin/env node
/**
 * check-consistency.mjs — 项目一致性检查（零依赖，Node ESM）
 *
 * 检查项：
 *   1. manifest.json 声明的文件（service_worker / content_scripts / icons / popup）均存在
 *   2. README.md 中的版本号（徽章、最新 changelog）与 manifest.json 版本一致
 *   3. popup.html 无重复 id
 *   4. popup.js 中 getElementById('x') / querySelector('#x') 的字面量 id 均可解析
 *      （排除模板拼接的动态值与 JS 内动态生成的 id）
 *
 * 退出码：发现错误 → 1；仅警告/全部通过 → 0
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const errors = [];
const warnings = [];
const err = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);

const read = (rel) => readFileSync(join(ROOT, rel), 'utf8');
const mustRead = (rel) => {
  try { return read(rel); } catch { err(`文件不存在: ${rel}`); return null; }
};

/* ---------- 1. manifest 文件引用检查 ---------- */

const manifestRaw = mustRead('manifest.json');
let manifest = null;
if (manifestRaw !== null) {
  try { manifest = JSON.parse(manifestRaw); }
  catch (e) { err(`manifest.json 解析失败: ${e.message}`); }
}

if (manifest) {
  const refs = [];
  if (manifest.background?.service_worker) refs.push(manifest.background.service_worker);
  for (const cs of manifest.content_scripts ?? []) {
    refs.push(...(cs.js ?? []), ...(cs.css ?? []));
  }
  for (const group of [manifest.icons, manifest.action?.default_icon]) {
    for (const v of Object.values(group ?? {})) refs.push(v);
  }
  if (manifest.action?.default_popup) refs.push(manifest.action.default_popup);

  for (const ref of refs) {
    if (!existsSync(join(ROOT, ref))) err(`manifest.json 引用的文件不存在: ${ref}`);
  }
  if (!manifest.version) err('manifest.json 缺少 version 字段');
}

/* ---------- 2. README 版本一致性 ---------- */

const readme = mustRead('README.md');
if (readme !== null && manifest?.version) {
  const ver = manifest.version;

  // 2a. 徽章版本（shields.io 行内的 x.y.z）必须与 manifest 一致
  const badgeLines = readme.split('\n').filter((l) => l.includes('shields.io'));
  const badgeVers = new Set();
  for (const line of badgeLines) {
    for (const m of line.matchAll(/\d+\.\d+\.\d+/g)) badgeVers.add(m[0]);
  }
  for (const v of badgeVers) {
    if (v !== ver) err(`README 徽章版本 ${v} 与 manifest.json 版本 ${ver} 不一致`);
  }
  if (badgeVers.size === 0) warn('README 未找到版本徽章，无法校验版本号');

  // 2b. 最新 changelog 段落版本应为当前版本（历史条目为低版本属正常）
  const changelogVers = [...readme.matchAll(/^###\s+v(\d+\.\d+\.\d+)/gm)].map((m) => m[1]);
  if (changelogVers.length === 0) {
    warn('README 未找到 changelog 版本标题（### vX.Y.Z）');
  } else if (changelogVers[0] !== ver) {
    warn(`README 最新 changelog 为 v${changelogVers[0]}，manifest.json 版本为 ${ver}`);
  }
  if (!readme.includes(ver)) err(`manifest.json 版本 ${ver} 未在 README 中出现`);
}

/* ---------- 3. popup.html 重复 id ---------- */

const popupHtml = mustRead('popup.html');
const htmlIds = new Map(); // id -> 出现次数
if (popupHtml !== null) {
  for (const m of popupHtml.matchAll(/\bid="([^"]+)"/g)) {
    htmlIds.set(m[1], (htmlIds.get(m[1]) ?? 0) + 1);
  }
  for (const [id, n] of htmlIds) {
    if (n > 1) err(`popup.html 存在重复 id "${id}"（出现 ${n} 次）`);
  }
}

/* ---------- 4. popup.js id 引用可解析 ---------- */

const popupJs = mustRead('popup.js');
if (popupJs !== null && popupHtml !== null) {
  // JS 模板字符串中动态生成的 id（id="..." / id='...'）视为有效，
  // 以排除"先动态创建、后 getElementById"的场景（如 chip-new-btn、af-*）
  const jsDefinedIds = new Set();
  for (const m of popupJs.matchAll(/\bid=["']([^"']+)["']/g)) jsDefinedIds.add(m[1]);

  const validIds = new Set([...htmlIds.keys(), ...jsDefinedIds]);
  const refs = new Map(); // id -> 首次出现的行号

  const lines = popupJs.split('\n');
  lines.forEach((line, i) => {
    // getElementById('x') —— 仅字面量；反引号模板拼接（如 pd-${pid}）自动跳过
    for (const m of line.matchAll(/\bgetElementById\(\s*['"]([^'"]+)['"]\s*\)/g)) {
      if (!refs.has(m[1])) refs.set(m[1], i + 1);
    }
    // querySelector('#x ...') / querySelectorAll('#x ...') —— 取选择器首段 id
    for (const m of line.matchAll(/\bquerySelector(?:All)?\(\s*['"]#([A-Za-z][\w-]*)[^'"]*['"]\s*\)/g)) {
      if (!refs.has(m[1])) refs.set(m[1], i + 1);
    }
  });

  for (const [id, lineNo] of refs) {
    if (!validIds.has(id)) {
      err(`popup.js:${lineNo} 引用的 id "#${id}" 在 popup.html 及 popup.js 动态模板中均不存在`);
    }
  }
}

/* ---------- 报告输出 ---------- */

const check = (ok, label) => console.log(`${ok ? '✔' : '✘'} ${label}`);

console.log('=== 字段填充 · 一致性检查 ===\n');

check(errors.length === 0 || !errors.some((e) => e.includes('manifest.json 引用')), '[1] manifest.json 文件引用');
console.log(`    manifest version: ${manifest?.version ?? '(解析失败)'}`);

check(!(readme !== null && manifest?.version && errors.some((e) => e.includes('README'))),
  `[2] README.md 版本一致性（manifest=${manifest?.version ?? '?'}）`);

check(!(errors.some((e) => e.includes('重复 id'))), `[3] popup.html id 唯一性（共 ${htmlIds.size} 个 id）`);

check(!(errors.some((e) => e.includes('popup.js:'))), '[4] popup.js id 引用可解析');

if (warnings.length) {
  console.log('\n--- 警告 ---');
  for (const w of warnings) console.log(`⚠ ${w}`);
}
if (errors.length) {
  console.log('\n--- 错误 ---');
  for (const e of errors) console.log(`✘ ${e}`);
}

console.log(`\n结果：${errors.length} 个错误，${warnings.length} 个警告`);
process.exit(errors.length > 0 ? 1 : 0);
