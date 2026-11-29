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
const mustRead = (rel, no) => {
  try { return read(rel); } catch { err(`[${no}] 文件不存在: ${rel}`); return null; }
};

/* ---------- 1. manifest 文件引用检查 ---------- */

const manifestRaw = mustRead('manifest.json', 1);
let manifest = null;
if (manifestRaw !== null) {
  try { manifest = JSON.parse(manifestRaw); }
  catch (e) { err(`[1] manifest.json 解析失败: ${e.message}`); }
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
    if (!existsSync(join(ROOT, ref))) err(`[1] manifest.json 引用的文件不存在: ${ref}`);
  }
  if (!manifest.version) err('[1] manifest.json 缺少 version 字段');
}

/* ---------- 2. README 版本一致性 ---------- */

const readme = mustRead('README.md', 2);
if (readme !== null && manifest?.version) {
  const ver = manifest.version;

  // 2a. 徽章版本校验：
  // - 「Chrome MV3」徽章代表本次发布版本，必须与 manifest 完全一致；
  // - 商店（Edge Add-ons 等）徽章是商店已发布版本，落后于 manifest 属正常；
  //   仅当商店版本高于 manifest 时告警（不报错）。
  const badgeLines = readme.split('\n').filter((l) => l.includes('shields.io'));
  const badgeVersion = (line) => {
    const m = line.match(/(\d+\.\d+\.\d+)/);
    return m ? m[1] : null;
  };
  const versionParts = (v) => v.split('.').map(Number);
  const compareVersion = (a, b) => {
    const pa = versionParts(a), pb = versionParts(b);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const diff = (pa[i] || 0) - (pb[i] || 0);
      if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
  };
  let chromeBadgeFound = false;
  for (const line of badgeLines) {
    const v = badgeVersion(line);
    if (!v) continue;
    if (/chrome/i.test(line)) {
      // Chromium 发布徽章：必须与 manifest 一致
      chromeBadgeFound = true;
      if (v !== ver) err(`[2] README Chrome MV3 徽章版本 ${v} 与 manifest.json 版本 ${ver} 不一致`);
    } else if (compareVersion(v, ver) > 0) {
      // 商店已发布版本允许落后，仅当高于 manifest 时提示
      warn(`README 商店徽章版本 ${v} 高于 manifest.json 版本 ${ver}`);
    }
  }
  if (!chromeBadgeFound) warn('README 未找到 Chrome MV3 版本徽章，无法校验版本号');

  // 2b. 最新 changelog 段落版本应为当前版本（历史条目为低版本属正常）
  const changelogVers = [...readme.matchAll(/^###\s+v(\d+\.\d+\.\d+)/gm)].map((m) => m[1]);
  if (changelogVers.length === 0) {
    warn('README 未找到 changelog 版本标题（### vX.Y.Z）');
  } else if (changelogVers[0] !== ver) {
    warn(`README 最新 changelog 为 v${changelogVers[0]}，manifest.json 版本为 ${ver}`);
  }
  if (!readme.includes(ver)) err(`[2] manifest.json 版本 ${ver} 未在 README 中出现`);
}

/* ---------- 3. popup.html 重复 id ---------- */

const popupHtml = mustRead('popup.html', 3);
const htmlIds = new Map(); // id -> 出现次数
if (popupHtml !== null) {
  for (const m of popupHtml.matchAll(/\bid="([^"]+)"/g)) {
    htmlIds.set(m[1], (htmlIds.get(m[1]) ?? 0) + 1);
  }
  for (const [id, n] of htmlIds) {
    if (n > 1) err(`[3] popup.html 存在重复 id "${id}"（出现 ${n} 次）`);
  }
}

/* ---------- 4. popup.js id 引用可解析 ---------- */

const popupJs = mustRead('popup.js', 4);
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
      err(`[4] popup.js:${lineNo} 引用的 id "#${id}" 在 popup.html 及 popup.js 动态模板中均不存在`);
    }
  }
}

/* ---------- 报告输出 ---------- */

const check = (ok, label) => console.log(`${ok ? '✔' : '✘'} ${label}`);

console.log('=== 字段填充 · 一致性检查 ===\n');

check(!errors.some((e) => e.startsWith('[1]')), '[1] manifest.json 文件引用');
console.log(`    manifest version: ${manifest?.version ?? '(解析失败)'}`);

check(!errors.some((e) => e.startsWith('[2]')),
  `[2] README.md 版本一致性（manifest=${manifest?.version ?? '?'}）`);

check(!errors.some((e) => e.startsWith('[3]')), `[3] popup.html id 唯一性（共 ${htmlIds.size} 个 id）`);

check(!errors.some((e) => e.startsWith('[4]')), '[4] popup.js id 引用可解析');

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
