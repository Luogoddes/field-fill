/**
 * popup.js — 字段填充 · Universal Field Filler v1.4.9
 * 洛 - 愿执一生笔，画汝眉上柳...
 *
 * ★ v1.4.9 修复：
 *   1. 预设填充显示所有 Profile 的预设（不再只显示 activeProfile）
 *   2. 详情「复制」→「文本预览」按钮，展示 "字段名：值" 格式文本
 *   3. 拾取器：popup 保持打开，通过 storage 轮询实时更新选择器输入框
 *   4. 字段配置顺序：Profile 管理 → 添加字段 → 已配置字段
 *   5. 右键菜单修复说明在 IO 页面
 */
'use strict';

// Shared schema loader (keeps popup HTML changes unnecessary).
const schemaReady = new Promise(resolve => {
  if (window.UFFSchema) return resolve(window.UFFSchema);
  const script = document.createElement('script');
  script.src = chrome.runtime.getURL('shared/schema.js');
  script.onload = () => resolve(window.UFFSchema || null);
  script.onerror = () => { console.warn('[UFF] schema module unavailable'); resolve(null); };
  (document.head || document.documentElement).appendChild(script);
});

// ════════════════════════════════════════════
//  State
// ════════════════════════════════════════════
let profiles        = [];
let activeProfileId = null;   // which profile is shown in fields tab
let currentPanel    = 'presets';
let currentParsed   = null;
let batchMode       = false;
let ctxChipId       = null;
let ctxPresetId     = null;
let ctxPresetProfileId = null;

// Picker state
let pickerActive    = false;
let pickerTabId     = null;
let pickerChangeListener = null; // storage 变化监听器
let pickerTarget    = null;      // { inputEl, onPick? } 通用拾取目标

// ════════════════════════════════════════════
//  Helpers
// ════════════════════════════════════════════
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

function esc(s) {
  // WIP：用字符替换代替 DOM 临时节点，提升列表渲染性能；同时覆盖五个 HTML 特殊字符
  if (s === null || s === undefined) return '';
  return String(s).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}
// ★ FX-01：属性值转义 —— esc 已覆盖引号，此处保留独立接口兜底裸引号，供 data-* / value / title 使用
function escAttr(s) {
  return esc(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function getActiveProfile() {
  return profiles.find(p => p.id === activeProfileId)
      || profiles.find(p => p.isActive)
      || profiles[0];
}

// ════════════════════════════════════════════
//  Shared Fields Helpers
// ════════════════════════════════════════════
function resolveSharedValue(val, sharedValues) {
  if (typeof val !== 'string' || !val.includes('{{shared:')) return val;
  return val.replace(/\{\{shared:([^}]+)\}\}/g, (_, fid) => {
    if (!sharedValues) return '';
    return sharedValues[fid] !== undefined ? sharedValues[fid] : '';
  });
}

function getSharedRef(val) {
  if (typeof val !== 'string') return null;
  const m = val.match(/^\{\{shared:([^}]+)\}\}$/);
  return m ? m[1] : null;
}

function buildSharedRef(fieldId) {
  return `{{shared:${fieldId}}}`;
}

function resolvePresetData(preset, profile) {
  const data = { ...(preset?.data || {}) };
  const resolved = {};
  for (const [fid, val] of Object.entries(data)) {
    resolved[fid] = resolveSharedValue(val, profile?.sharedValues);
  }
  return resolved;
}

// 确保目标页面 content.js 已注入，避免首次 sendMessage 连接失败
async function ensureContentScript(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { action: 'ping' });
  } catch (_) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    await new Promise(r => setTimeout(r, 80));
  }
}

// 解析真正要操作的目标标签页。
// 工具栏弹窗里 currentWindow 就是普通窗口，行为不变；
// 但 background 用 chrome.windows.create 打开的独立窗口里 currentWindow 是扩展自己，
// 直接取 currentWindow 会把填充/拾取/扫描发到 popup.html 自身而失败。
// 因此非普通窗口时回退到最近聚焦的普通窗口的当前标签页。
async function getTargetTab() {
  try {
    const win = await chrome.windows.getCurrent();
    if (win?.type === 'normal' && win.id != null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab?.id) return tab;
    }
  } catch (_) {}
  try {
    const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
    if (win?.id != null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab?.id) return tab;
    }
  } catch (_) {}
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  return tab || null;
}

// 将旧 sharedFields 数组迁移为新的 sharedValues 对象（每个 profile 一次）
function migrateSharedFields() {
  let changed = false;
  profiles.forEach(profile => {
    const arr = profile.sharedFields;
    if (Array.isArray(arr) && arr.length) {
      const obj = profile.sharedValues || {};
      arr.forEach(sf => {
        if (sf && sf.id && sf.value !== undefined && obj[sf.id] === undefined) {
          obj[sf.id] = sf.value;
        }
      });
      profile.sharedValues = obj;
      delete profile.sharedFields;
      changed = true;
    }
  });
  return changed;
}

// 为 runFlow 消息预解析 fill 步骤中的预设数据（含共享字段）
function enrichFlowSteps(steps) {
  return (steps || []).map(step => {
    if (step.type !== 'fill' || !step.presetId) return step;
    const profile = profiles.find(p => p.id === step.profileId) || profiles.find(p => p.isActive) || profiles[0];
    const preset = profile?.presets.find(p => p.id === step.presetId);
    if (!profile || !preset) return step;
    const fieldMap = {};
    (profile.fields || []).forEach(f => { fieldMap[f.id] = { selector: f.selector, type: f.type }; });
    return { ...step, config: resolvePresetData(preset, profile), fieldMap };
  });
}

// ════════════════════════════════════════════
//  Storage
// ════════════════════════════════════════════
const loadAll = () => new Promise(r => chrome.storage.local.get(['profiles', 'theme'], r));

// 检查存储容量并清理过期数据
async function checkAndCleanStorage() {
  try {
    // getBytesInUse 只返回容量，避免常规保存时序列化全部 storage。
    const bytes = await new Promise((resolve, reject) => {
      if (typeof chrome.storage.local.getBytesInUse !== 'function') {
        chrome.storage.local.get(null, data => {
          if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
          else resolve(new Blob([JSON.stringify(data)]).size);
        });
        return;
      }
      chrome.storage.local.getBytesInUse(null, value => {
        if (chrome.runtime.lastError) reject(chrome.runtime.lastError);
        else resolve(Number(value) || 0);
      });
    });
    const maxBytes = chrome.storage.local.QUOTA_BYTES || 10 * 1024 * 1024;
    const usagePercent = (bytes / maxBytes * 100).toFixed(1);

    // 只有超过 80% 才读取具体数据并执行清理。
    if (bytes > maxBytes * 0.8) {
      console.warn(`[UFF] 存储空间使用 ${usagePercent}%，开始清理...`);
      const data = await chrome.storage.local.get(null);
      const now = Date.now();
      if (data.__pickerHover && (now - data.__pickerHover.ts > 5 * 60 * 1000)) {
        await chrome.storage.local.remove('__pickerHover');
      }
      const keysToRemove = Object.keys(data).filter(key => key.startsWith('__temp_'));
      if (keysToRemove.length > 0) await chrome.storage.local.remove(keysToRemove);
      showToast(`⚠️ 存储空间清理完成`, 'warning');
    }

    return { bytes, usagePercent };
  } catch (e) {
    console.error('[UFF] 存储检查失败:', e);
    return { bytes: 0, usagePercent: 0 };
  }
}

// 带容量检查的保存函数
// 节流：最多每60s做一次存储清理检查（Bug C修复）
let _lastCleanCheck = 0;
async function saveProfiles() {
  const now = Date.now();
  if (now - _lastCleanCheck > 60_000) {
    _lastCleanCheck = now;
    await checkAndCleanStorage();
  }
  return new Promise((resolve, reject) => {
    chrome.storage.local.set({ profiles }, () => {
      if (chrome.runtime.lastError) {
        showToast('❌ 保存失败：' + chrome.runtime.lastError.message, 'error');
        reject(chrome.runtime.lastError);
      } else {
        resolve();
      }
    });
  });
}

const saveTheme = t => new Promise(r => chrome.storage.local.set({ theme: t }, r));

// ════════════════════════════════════════════
//  Toast
// ════════════════════════════════════════════
let _tt;
function showToast(msg, type = 'info', ms = 2600) {
  const el = document.getElementById('toast');
  el.textContent = msg; el.className = `toast ${type} show`;
  clearTimeout(_tt); _tt = setTimeout(() => el.classList.remove('show'), ms);
}

// ════════════════════════════════════════════
//  Theme
// ════════════════════════════════════════════
function applyTheme(theme) {
  const dark = theme === 'dark' || (theme === 'auto' && matchMedia('(prefers-color-scheme:dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
  document.getElementById('theme-btn').textContent = dark ? '☀️' : '🌙';
}

// ════════════════════════════════════════════
//  Dialog
// ════════════════════════════════════════════
let _dlgOk = null;
let _dlgMultiline = false;
function openDialog({ title, hint = '', placeholder = '', defaultValue = '', multiline = false }) {
  return new Promise(resolve => {
    _dlgOk = resolve;
    _dlgMultiline = multiline;
    document.getElementById('dlg-title').textContent = title;
    document.getElementById('dlg-hint').textContent  = hint;
    const box = document.getElementById('dlg-box');
    const inp = document.getElementById('dlg-inp');
    box.classList.toggle('dlg-wide', multiline);
    inp.classList.toggle('multiline', multiline);
    inp.placeholder = placeholder; inp.value = defaultValue;
    document.getElementById('dlg-ov').classList.add('show');
    setTimeout(() => { inp.focus(); inp.select(); }, 40);
  });
}
function closeDialog(val) {
  document.getElementById('dlg-ov').classList.remove('show');
  const inp = document.getElementById('dlg-inp');
  inp.classList.remove('multiline');
  document.getElementById('dlg-box').classList.remove('dlg-wide');
  if (_dlgOk) { _dlgOk(val); _dlgOk = null; }
}

// ════════════════════════════════════════════
//  Tab Navigation
// ════════════════════════════════════════════
function switchPanel(id) {
  currentPanel = id;
  document.querySelectorAll('.tab').forEach(t => {
    const selected = t.dataset.panel === id;
    t.classList.toggle('active', selected);
    t.setAttribute('aria-selected', String(selected));
    t.tabIndex = selected ? 0 : -1;
  });
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === `panel-${id}`));
  if (id === 'presets') renderPresets();
  if (id === 'fields')  { renderProfileChips(); renderFields(); renderCandidates(); }
  if (id === 'flows')   renderFlows();
}

// ════════════════════════════════════════════
//  Fill — primary path (popup sends data directly)
// ════════════════════════════════════════════
async function fillWithData(profile, data) {
  // 0 / false 是合法值（复选框、数值），不能用真值判断当作「空」
  if (!data || !Object.values(data).some(v => v !== undefined && v !== null && String(v).trim() !== '')) {
    showToast('⚠️ 预设数据为空，请先在详情中填写字段值', 'warning'); return;
  }
  const tab = await getTargetTab();
  if (!tab?.id) { showToast('无法获取当前页面', 'error'); return; }
  const fieldMap = {};
  (profile.fields || []).forEach(f => { fieldMap[f.id] = { selector: f.selector, type: f.type }; });
  // Resolve shared field references before sending to content script
  const config = {};
  for (const [fid, val] of Object.entries(data)) {
    config[fid] = resolveSharedValue(val, profile?.sharedValues);
  }
  try {
    const message = { action: 'fillDirect', config, fieldMap };
    let resp;
    try {
      resp = await chrome.tabs.sendMessage(tab.id, message);
    } catch (error) {
      // 只重试确定尚未到达接收端的连接错误；端口关闭/业务报错不可重试。
      if (!/Receiving end does not exist|Could not establish connection/i.test(error?.message || '')) throw error;
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      resp = await chrome.tabs.sendMessage(tab.id, message);
    }
    if (resp?.result?.success > 0)
      showToast(`✅ 填充成功 ${resp.result.success} 个字段`, 'success');
    else if (resp?.result?.success === 0)
      showToast('⚠️ 未匹配到字段，请检查选择器', 'warning');
    else
      showToast('⚠️ ' + (resp?.error || '填充失败'), 'error');
  } catch (e) {
    showToast('⚠️ 页面通信失败，请刷新目标页面后重试', 'error');
  }
}

async function fillWithPreset(profile, presetId) {
  const preset = (profile.presets || []).find(p => p.id === presetId);
  if (!preset) { showToast('预设不存在', 'error'); return; }
  // 与各处填充路径一致：先解析共享字段引用再下发，避免把 {{shared:...}} 原样填进页面
  await fillWithData(profile, resolvePresetData(preset, profile));
}

// ════════════════════════════════════════════
//  Preset context menu (right-click on preset card)
// ════════════════════════════════════════════
function showPresetContextMenu(e, pid, profileId) {
  ctxPresetId = pid;
  ctxPresetProfileId = profileId;
  const menu = document.getElementById('preset-ctx-menu');
  const defItem = menu.querySelector('[data-act="def"]');

  const profile = profiles.find(p => p.id === profileId);
  const preset = profile?.presets.find(p => p.id === pid);
  const isDef = preset?.isDefault || false;
  defItem.textContent = isDef ? '⭐ 取消默认填充' : '⭐ 设为默认填充';

  // Position within viewport
  const x = Math.min(e.clientX, window.innerWidth - 160);
  const y = Math.min(e.clientY, window.innerHeight - 80);
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  menu.classList.add('show');
}

function hidePresetContextMenu() {
  document.getElementById('preset-ctx-menu')?.classList.remove('show');
  ctxPresetId = null;
  ctxPresetProfileId = null;
}

// ════════════════════════════════════════════
//  Presets Panel — show ALL profiles' presets
//  Global single default: only one preset across all profiles can be "default"
// ════════════════════════════════════════════
function getGlobalDefault() {
  // Find the one global default preset (first isDefault=true found across all profiles)
  for (const profile of profiles) {
    const def = (profile.presets || []).find(p => p.isDefault);
    if (def) return { preset: def, profile };
  }
  return null;
}

function setGlobalDefault(profileId, presetId) {
  // Clear ALL isDefault across all profiles, then set the one
  profiles.forEach(profile => {
    (profile.presets || []).forEach(p => { p.isDefault = false; });
  });
  const profile = profiles.find(p => p.id === profileId);
  const preset  = profile?.presets.find(p => p.id === presetId);
  if (preset) preset.isDefault = true;
}

// 取消某个预设的全局默认。清除全部标记后补一个默认，保证「全局恰好一个默认」
// 的约束（与 shared/schema.js 一致）；否则重开 popup 时 schema 会自动把第一个
// 预设补成默认，造成用户看到的取消结果被“复活”。
function clearGlobalDefault(profileId, presetId) {
  profiles.forEach(profile => {
    (profile.presets || []).forEach(p => { p.isDefault = false; });
  });
  const candidates = [];
  const owner = profiles.find(p => p.id === profileId);
  if (owner) (owner.presets || []).forEach(p => { if (p.id !== presetId) candidates.push(p); });
  const active = getActiveProfile() || profiles[0];
  if (active && active.id !== profileId) (active.presets || []).forEach(p => candidates.push(p));
  profiles.forEach(p => { if (p !== owner && p !== active) (p.presets || []).forEach(x => candidates.push(x)); });
  if (candidates.length) candidates[0].isDefault = true;
}

function renderPresets() {
  const container = document.getElementById('preset-list');
  const search    = (document.getElementById('preset-search').value || '').toLowerCase().trim();

  const globalDef = getGlobalDefault();

  // Collect presets from ALL profiles
  let allPresets = [];
  profiles.forEach(profile => {
    (profile.presets || []).forEach(p => {
      allPresets.push({ preset: p, profile });
    });
  });

  // Filter by search
  if (search) {
    allPresets = allPresets.filter(({ preset, profile }) =>
      preset.name.toLowerCase().includes(search) ||
      profile.name.toLowerCase().includes(search) ||
      (preset.tags || []).some(t => t.toLowerCase().includes(search))
    );
  }

  if (!allPresets.length) {
    const msg = profiles.length === 0 ? '请先创建 Profile 并添加预设' : (search ? '无匹配预设' : '暂无预设，点击右上角 ＋ 添加');
    container.innerHTML = `<div class="empty"><div class="empty-i">📭</div><div class="empty-t">${msg}</div></div>`;
    return;
  }

  container.innerHTML = allPresets.map(({ preset: p, profile }) => {
    const isGlobalDef = globalDef?.preset.id === p.id;
    // Tags: profile name first, then user-defined tags
    const displayTags = [profile.name, ...(p.tags || [])];
    const tagsHtml = displayTags.map((t, i) =>
      `<span class="ptag${i === 0 ? ' profile-tag' : ''}">${esc(t)}</span>`
    ).join('');

    // 检查是否启用跳转填充
  const jumpFillEnabled = p.autoFill?.jumpFill?.enabled && p.autoFill?.jumpFill?.url;

  return `
      <div class="pcard ${isGlobalDef ? 'is-def' : ''}"
           data-pid="${escAttr(p.id)}" data-profileid="${escAttr(profile.id)}">
        <div class="pcard-hd">
          <div class="pcard-info">
            <div class="pcard-ico">${isGlobalDef ? '⭐' : '📋'}</div>
            <div style="min-width:0;">
              <div class="pcard-name">${esc(p.name)}</div>
              <div class="pcard-tags">${tagsHtml}</div>
            </div>
            ${isGlobalDef ? '<span class="pcard-badge">全局默认</span>' : ''}
          </div>
          <div class="pcard-acts">
            ${jumpFillEnabled ? `<button class="pact jump" data-pid="${escAttr(p.id)}" data-profileid="${escAttr(profile.id)}" title="跳转并填充">🔗 跳转</button>` : ''}
            <button class="pact fill" data-pid="${escAttr(p.id)}" data-profileid="${escAttr(profile.id)}">✨ 填充</button>
            <button class="pact toggle" data-pid="${escAttr(p.id)}" data-profileid="${escAttr(profile.id)}">▼</button>
          </div>
        </div>
        <div class="pdetail" id="pd-${escAttr(p.id)}"></div>
      </div>`;
  }).join('');

  // Fill buttons — find correct profile for each
  container.querySelectorAll('.pact.fill').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      e.stopImmediatePropagation();
      const profile = profiles.find(p => p.id === btn.dataset.profileid);
      if (profile) await fillWithPreset(profile, btn.dataset.pid);
    });
  });

  // Jump buttons — open URL in new tab and then fill
  container.querySelectorAll('.pact.jump').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      e.stopImmediatePropagation();
      const profile = profiles.find(p => p.id === btn.dataset.profileid);
      const preset  = profile?.presets.find(p => p.id === btn.dataset.pid);
      if (!profile || !preset || !preset.autoFill?.jumpFill?.url) {
        showToast('跳转配置不完整', 'error');
        return;
      }
      try {
        const fieldMap = {};
        (profile.fields || []).forEach(f => { fieldMap[f.id] = { selector: f.selector, type: f.type }; });
        const newTab = await chrome.tabs.create({ url: preset.autoFill.jumpFill.url });
        if (!newTab?.id) { showToast('无法创建标签页', 'error'); return; }
        chrome.runtime.sendMessage({ action: 'jumpFill', tabId: newTab.id, config: resolvePresetData(preset, profile), fieldMap });
        showToast('正在跳转并填充「' + preset.name + '」...', 'info');
      } catch (err) {
        showToast('跳转失败：' + err.message, 'error');
      }
    });
  });

  // Toggle detail — 展开时只显示当前预设，隐藏其他
  container.querySelectorAll('.pact.toggle').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const pid       = btn.dataset.pid;
      const profileId = btn.dataset.profileid;
      const panel     = document.getElementById(`pd-${pid}`);
      const open      = panel.classList.contains('open');

      // Close all open details first
      document.querySelectorAll('.pdetail.open').forEach(p => { p.classList.remove('open'); p.innerHTML = ''; });
      document.querySelectorAll('.pact.toggle').forEach(b => b.textContent = '▼');
      // Restore all hidden cards
      container.querySelectorAll('.pcard').forEach(c => c.style.display = '');

      if (!open) {
        const profile = profiles.find(p => p.id === profileId);
        const preset  = profile?.presets.find(p => p.id === pid);
        if (preset && profile) {
          const _bDH = window.buildDetailHTML;
          const _bDE = window.bindDetailEvents;
          panel.innerHTML = _bDH(preset, profile);
          panel.classList.add('open');
          btn.textContent = '▲';
          _bDE(panel, preset, profile);
          // Hide all OTHER cards
          container.querySelectorAll('.pcard').forEach(c => {
            if (c.dataset.pid !== pid) c.style.display = 'none';
          });
        }
      }
    });
  });

  // Click on card header → expand detail (like clicking the toggle button)
  container.querySelectorAll('.pcard-hd').forEach(hd => {
    hd.addEventListener('click', e => {
      if (e.target.closest('.pact')) return; // buttons handle themselves
      const card = hd.closest('.pcard');
      const btn = card?.querySelector('.pact.toggle');
      if (btn) btn.click();
    });
  });

  // Right-click on preset card → context menu
  container.querySelectorAll('.pcard').forEach(card => {
    card.addEventListener('contextmenu', e => {
      e.preventDefault();
      const pid = card.dataset.pid;
      const profileId = card.dataset.profileid;
      if (!pid || !profileId) return;
      showPresetContextMenu(e, pid, profileId);
    });
  });
}

// ════════════════════════════════════════════
//  Preset Detail
// ════════════════════════════════════════════
// 重新渲染 preset detail；调用前请先把当前输入框的值收集到 preset.data
function _rerenderDetail(panel, preset, profile) {
  // 增删字段只重建视图，不应丢失名称、标签和已编辑的配置草稿。
  const name = panel.querySelector(`#dn-${preset.id}`)?.value;
  const tags = panel.querySelector(`#dt-${preset.id}`)?.value;
  if (panel._collectAutoFill) preset.autoFill = panel._collectAutoFill();
  panel.innerHTML = window.buildDetailHTML(preset, profile);
  window.bindDetailEvents(panel, preset, profile);
  if (name !== undefined) panel.querySelector(`#dn-${preset.id}`).value = name;
  if (tags !== undefined) panel.querySelector(`#dt-${preset.id}`).value = tags;
}

// ════════════════════════════════════════════
//  Parse / Collect helpers (also used by detail)
// ════════════════════════════════════════════

// Parse "字段名：值" text into {fieldId: value}
function _parseTextToData(text, profile) {
  const data = {};
  const fields = profile.fields || [];
  // Build a name→id map (case-insensitive)
  const nameMap = {};
  fields.forEach(f => { nameMap[f.name.toLowerCase()] = f.id; });

  const lines = text.split('\n');
  let curFieldId = null;

  lines.forEach(line => {
    // Try to match "字段名：值" pattern
    const m = line.match(/^([^：:]+)[:：]\s*(.*)/);
    if (m) {
      const name = m[1].trim();
      const fid  = nameMap[name.toLowerCase()];
      if (fid !== undefined) {
        // Known field → start new field
        curFieldId = fid;
        data[fid]  = m[2];
      } else {
        // Contains ":" but not a known field name
        // → treat entire line as continuation of current field
        if (curFieldId !== undefined && data[curFieldId] !== undefined) {
          data[curFieldId] += '\n' + line;
        }
        // Do NOT reset curFieldId — stay in current field context
      }
    } else {
      // No ":" at all → always continuation
      if (curFieldId !== undefined && data[curFieldId] !== undefined) {
        data[curFieldId] += '\n' + line;
      }
    }
  });
  // Trim trailing newlines/whitespace per field
  Object.keys(data).forEach(k => {
    if (typeof data[k] === 'string') data[k] = data[k].replace(/\n+$/, '').trimEnd();
  });
  return data;
}

// Sync text content back into edit inputs
function _parseTextIntoInputs(text, panel, profile) {
  const data = _parseTextToData(text, profile);
  const sharedValues = profile.sharedValues || {};
  (profile.fields || []).forEach(f => {
    const inp = panel.querySelector(`.dfi[data-fid="${f.id}"]`);
    const cb  = panel.querySelector(`.sf-use-shared[data-fid="${f.id}"]`);
    if (!inp) return;
    // 文本视图中已删除的字段 → 清空输入框及共享状态，避免切回编辑视图后保存时复活
    if (data[f.id] === undefined) {
      inp.value = '';
      if (cb?.checked) {
        cb.checked = false;
        inp.classList.remove('dfi-shared');
        inp.removeAttribute('readonly');
        inp.closest('.dfield')?.classList.remove('dfield-shared');
      }
      return;
    }
    const isSharedRef = getSharedRef(data[f.id]);
    if (cb) {
      cb.checked = !!isSharedRef;
      if (isSharedRef) {
        inp.classList.add('dfi-shared');
        inp.setAttribute('readonly', '');
        inp.closest('.dfield')?.classList.add('dfield-shared');
      } else {
        inp.classList.remove('dfi-shared');
        inp.removeAttribute('readonly');
        inp.closest('.dfield')?.classList.remove('dfield-shared');
      }
    }
    // Resolve shared refs so the edit input shows the actual value
    inp.value = resolveSharedValue(data[f.id], sharedValues);
  });
}

// 新建预设时选择要包含的字段（点击行选中/取消，可搜索、全选/取消全选）
function openPresetFieldPicker(profile) {
  return new Promise(resolve => {
    const ov = document.getElementById('preset-picker-ov');
    const list = document.getElementById('ppicker-list');
    const search = document.getElementById('ppicker-search');
    const toggleBtn = document.getElementById('ppicker-toggle-all');
    const cancel = document.getElementById('ppicker-cancel');
    const confirm = document.getElementById('ppicker-confirm');
    const fields = (profile.fields || []).slice();

    if (!fields.length) {
      showToast('当前 Profile 没有字段，无法选择', 'warning');
      return resolve([]);
    }

    // 默认全部不选中
    const checkedSet = new Set();
    let visibleFields = fields.slice();

    function syncToggleLabel() {
      const anyVisible = visibleFields.length > 0;
      const visibleChecked = anyVisible && visibleFields.every(f => checkedSet.has(f.id));
      toggleBtn.textContent = visibleChecked ? '取消全选' : '全选';
    }

    function isSelected(f) {
      return checkedSet.has(f.id);
    }

    function render(items) {
      visibleFields = items;
      if (!items.length) {
        list.innerHTML = '<div class="ppicker-empty">无匹配字段</div>';
        syncToggleLabel();
        return;
      }
      list.innerHTML = items.map(f => {
        const selected = isSelected(f);
        return `
        <div class="ppicker-item ${selected ? 'selected' : ''}" data-fid="${escAttr(f.id)}">
          <div class="ppicker-check">${selected ? '✓' : ''}</div>
          <span class="ftype ${escAttr(f.type)}">${f.type === 'textarea' ? 'ta' : f.type}</span>
          <span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(f.name)}</span>
          <small style="color:var(--t2);font-size:10px;max-width:110px;overflow:hidden;text-overflow:ellipsis;">${esc(f.selector)}</small>
        </div>
      `;
      }).join('');
      syncToggleLabel();
    }

    function setSelected(f, selected) {
      if (selected) checkedSet.add(f.id);
      else checkedSet.delete(f.id);
      const row = list.querySelector(`.ppicker-item[data-fid="${f.id}"]`);
      if (row) {
        row.classList.toggle('selected', selected);
        row.querySelector('.ppicker-check').textContent = selected ? '✓' : '';
      }
      syncToggleLabel();
    }

    function cleanup() {
      ov.classList.remove('show');
      search.value = '';
      search.oninput = null;
      toggleBtn.onclick = null;
      cancel.onclick = null;
      confirm.onclick = null;
      list.onclick = null;
    }

    render(fields);
    setTimeout(() => search.focus(), 30);

    search.oninput = () => {
      const q = search.value.trim().toLowerCase();
      render(fields.filter(f =>
        f.name.toLowerCase().includes(q) ||
        f.selector.toLowerCase().includes(q)
      ));
    };

    list.onclick = e => {
      const row = e.target.closest('.ppicker-item');
      if (!row) return;
      const fid = row.dataset.fid;
      const f = fields.find(x => x.id === fid);
      if (!f) return;
      setSelected(f, !checkedSet.has(fid));
    };

    toggleBtn.onclick = () => {
      const wantChecked = !visibleFields.every(f => checkedSet.has(f.id));
      visibleFields.forEach(f => setSelected(f, wantChecked));
    };

    cancel.onclick = () => { cleanup(); resolve(null); };
    confirm.onclick = () => {
      cleanup();
      resolve([...checkedSet]);
    };

    ov.classList.add('show');
  });
}

async function addPreset() {
  let targetProfile = getActiveProfile();
  if (!targetProfile) { showToast('请先创建 Profile', 'error'); return; }
  const name = await openDialog({ title:'新建预设', placeholder:'如：LUO R#2 版本配置', hint:`将添加到 Profile：${targetProfile.name}` });
  if (!name?.trim()) return;

  const selectedIds = await openPresetFieldPicker(targetProfile);
  if (selectedIds === null) return; // 用户取消字段选择

  const data = {};
  selectedIds.forEach(fid => data[fid] = '');
  // 全局只有一个默认预设；只有当前全局都没有默认时才把新预设设为默认
  const np = { id:'preset-'+uid(), name:name.trim(), data, tags:[], isDefault:!getGlobalDefault(), createdAt:Date.now() };
  targetProfile.presets.push(np);
  await saveProfiles(); renderPresets();
  showToast(`✅ 预设「${np.name}」已创建（含 ${selectedIds.length} 个字段）`, 'success');
}

// ════════════════════════════════════════════
//  Profile Chips
// ════════════════════════════════════════════
function renderProfileChips() {
  const chips = document.getElementById('profile-chips');
  if (!chips) return;

  chips.innerHTML = profiles.map(p => `
    <div class="chip ${p.id === activeProfileId ? 'active' : ''}" data-pid="${escAttr(p.id)}">
      <span class="chip-label">${esc(p.name)}</span>
      ${p.isActive ? '<span style="font-size:9px;opacity:.75;margin-left:2px;">●</span>' : ''}
      <button class="chip-m" data-pid="${escAttr(p.id)}" title="更多操作">⋮</button>
    </div>
  `).join('') + `<button class="chip-new" id="chip-new-btn">＋ 新建</button>`;

  chips.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', e => {
      if (e.target.classList.contains('chip-m')) return;
      activeProfileId = chip.dataset.pid;
      renderProfileChips(); renderFields();
    });
  });

  chips.querySelectorAll('.chip-m').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      ctxChipId = btn.dataset.pid;
      const r = btn.getBoundingClientRect();
      const menu = document.getElementById('ctx-menu');
      menu.classList.add('show');
      const vw = window.innerWidth, vh = window.innerHeight;
      menu.style.left = Math.min(r.right, vw - 145) + 'px';
      menu.style.top  = Math.min(r.bottom + 4, vh - 115) + 'px';
    });
  });

  document.getElementById('chip-new-btn')?.addEventListener('click', createProfile);

  // Update active profile badge in field list header
  const badge = document.getElementById('active-profile-badge');
  const p = getActiveProfile();
  if (p && badge) { badge.textContent = p.name; badge.style.display = 'inline-flex'; }
  else if (badge) badge.style.display = 'none';
}

async function createProfile() {
  const name = await openDialog({ title:'新建 Profile', placeholder:'如：GitHub Issues、内网 OA...', hint:'每个 Profile 独立管理字段配置和预设' });
  if (!name?.trim()) return;
  const np = { id:'profile-'+uid(), name:name.trim(), isActive:profiles.length===0, tags:[], fields:[], presets:[] };
  profiles.push(np);
  activeProfileId = np.id;
  await saveProfiles();
  renderProfileChips(); renderFields();
  showToast(`✅ Profile「${np.name}」已创建`, 'success');
}

async function activateProfile(id) {
  profiles.forEach(p => { p.isActive = p.id === id; });
  activeProfileId = id;
  await saveProfiles();
  // 字段面板跟随新激活的 Profile，否则徽标/列表仍显示上一个 Profile 的字段
  renderProfileChips(); renderFields(); renderPresets();
  showToast('✅ 已设为激活 Profile（快捷键和右键菜单将使用此 Profile）', 'success');
}

async function renameProfile(id) {
  const profile = profiles.find(p => p.id === id);
  if (!profile) return;
  const name = await openDialog({ title:'重命名 Profile', defaultValue:profile.name, placeholder:'新名称' });
  if (!name?.trim() || name.trim() === profile.name) return;
  profile.name = name.trim();
  await saveProfiles(); renderProfileChips(); renderPresets();
  showToast('✅ 已重命名', 'success');
}

async function deleteProfile(id) {
  if (profiles.length <= 1) { showToast('⚠️ 至少保留一个 Profile', 'error'); return; }
  const p = profiles.find(x => x.id === id);
  if (!confirm(`确定删除 Profile「${p?.name}」及其所有预设？此操作不可恢复。`)) return;
  profiles = profiles.filter(x => x.id !== id);
  if (activeProfileId === id) activeProfileId = profiles[0]?.id;
  if (!profiles.some(x => x.isActive)) profiles[0].isActive = true;
  await saveProfiles();
  renderProfileChips(); renderFields(); renderPresets();
  showToast('🗑️ Profile 已删除', 'info');
}

// ════════════════════════════════════════════
// ════════════════════════════════════════════
//  Fields Panel (shared values live inside each field row)
// ════════════════════════════════════════════
function renderFields() {
  const profile = getActiveProfile();
  const list    = document.getElementById('field-list');
  const countEl = document.getElementById('field-count');
  const badge   = document.getElementById('active-profile-badge');

  if (profile && badge) { badge.textContent = profile.name; badge.style.display = 'inline-flex'; }
  else if (badge) badge.style.display = 'none';

  if (!profile) { if(list) list.innerHTML = ''; return; }
  const fields = profile.fields || [];
  if (countEl) countEl.textContent = `(${fields.length})`;

  if (!fields.length) {
    list.innerHTML = '<div class="empty" style="padding:14px 0;"><div class="empty-i">📋</div><div class="empty-t">暂无字段</div><div class="empty-d">上方扫描页面或手动添加</div></div>';
    return;
  }

  const sharedValues = profile.sharedValues || {};
  list.innerHTML = fields.map((f, i) => {
    const sv = sharedValues[f.id] || '';
    return `
    <div class="fitem" draggable="true" data-idx="${i}" data-fid="${escAttr(f.id)}">
      <input type="checkbox" class="batch-cb" data-fid="${escAttr(f.id)}">
      <span class="drag-h" title="拖拽排序">⠿</span>
      <span class="ftype ${escAttr(f.type)}">${f.type === 'textarea' ? 'ta' : f.type}</span>
      <div class="finfo">
        <input class="fname-e" value="${escAttr(f.name)}" data-fid="${escAttr(f.id)}" title="点击修改字段名">
        <div class="fsel" title="${escAttr(f.selector)}">${esc(f.selector)}</div>
      </div>
      <input class="fshared" value="${escAttr(sv)}" data-fid="${escAttr(f.id)}" data-has-value="${sv ? 'true' : 'false'}" title="统一值（空表示不共享）" placeholder="统一值">
      <label class="fw-toggle" title="独占一行">
        <input type="checkbox" data-fid="${escAttr(f.id)}" ${f.fullWidth ? 'checked' : ''}> 独行
      </label>
      <button class="bico d" data-fid="${escAttr(f.id)}" title="删除">✕</button>
    </div>
  `}).join('');

  if (batchMode) list.querySelectorAll('.fitem').forEach(el => el.classList.add('batch-mode'));

  // Inline rename
  list.querySelectorAll('.fname-e').forEach(inp => {
    inp.addEventListener('change', async () => {
      const f = profile.fields.find(x => x.id === inp.dataset.fid);
      if (f && inp.value.trim()) { f.name = inp.value.trim(); await saveProfiles(); showToast('✅ 已更新字段名', 'success', 1400); }
    });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
  });

  // fullWidth
  list.querySelectorAll('.fw-toggle input').forEach(cb => {
    cb.addEventListener('change', async () => {
      const f = profile.fields.find(x => x.id === cb.dataset.fid);
      if (f) { f.fullWidth = cb.checked ? 1 : 0; await saveProfiles(); showToast('✅ 显示模式已更新', 'success', 1400); }
    });
  });

  // Delete single
  list.querySelectorAll('.bico.d').forEach(btn => {
    btn.addEventListener('click', async () => {
      const fid = btn.dataset.fid;
      profile.fields = profile.fields.filter(f => f.id !== fid);
      if (profile.sharedValues) delete profile.sharedValues[fid];
      await saveProfiles(); renderFields();
      showToast('🗑️ 字段已删除', 'info');
    });
  });

  // Shared value (unified value) inline edit
  list.querySelectorAll('.fshared').forEach(inp => {
    inp.addEventListener('change', async () => {
      const fid = inp.dataset.fid;
      if (!profile.sharedValues) profile.sharedValues = {};
      profile.sharedValues[fid] = inp.value;
      inp.dataset.hasValue = inp.value ? 'true' : 'false';
      await saveProfiles();
      showToast('✅ 统一值已更新，引用预设将同步', 'success', 1400);
    });
    inp.addEventListener('keydown', e => { if (e.key === 'Enter') inp.blur(); });
  });

  // Batch checkboxes
  list.querySelectorAll('.batch-cb').forEach(cb => {
    cb.addEventListener('change', () => {
      const n = list.querySelectorAll('.batch-cb:checked').length;
      const sc = document.getElementById('sel-count');
      if (sc) sc.textContent = n > 0 ? `已选 ${n} 个` : '';
    });
  });

  initDragSort(list, profile);
}

// 渲染「页面预选」面板：从 storage 读取候选字段，可编辑后再批量加入配置
async function renderCandidates() {
  const sec       = document.getElementById('page-candidates-sec');
  const list      = document.getElementById('candidate-list');
  const countEl   = document.getElementById('candidate-count');
  const addBtn    = document.getElementById('add-candidates-btn');
  const clearBtn  = document.getElementById('clear-candidates-btn');
  const stored    = await chrome.storage.local.get('__pagePickedCandidates');
  const candidates = stored.__pagePickedCandidates || [];

  if (countEl) countEl.textContent = `(${candidates.length})`;
  if (!sec) return;

  if (!candidates.length) {
    sec.style.display = 'none';
    if (list) list.innerHTML = '';
    return;
  }

  sec.style.display = 'block';

  const typeOptions = (selected) => `
    <option value="text" ${selected === 'text' ? 'selected' : ''}>文本</option>
    <option value="select" ${selected === 'select' ? 'selected' : ''}>下拉</option>
    <option value="textarea" ${selected === 'textarea' ? 'selected' : ''}>多行</option>
    <option value="time" ${selected === 'time' ? 'selected' : ''}>时间</option>
    <option value="date" ${selected === 'date' ? 'selected' : ''}>日期</option>
  `;

  list.innerHTML = candidates.map(c => `
    <div class="fitem" data-cid="${escAttr(c.candidateId)}">
      <span class="ftype ${escAttr(c.type || 'text')}">${(c.type || 'text') === 'textarea' ? 'ta' : (c.type || 'text')}</span>
      <div class="finfo" style="flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;">
        <input class="cname-e inp" value="${escAttr(c.name || c.label || '')}" data-cid="${escAttr(c.candidateId)}" placeholder="字段名称" style="font-weight:600;">
        <input class="csel-e inp" value="${escAttr(c.selector)}" data-cid="${escAttr(c.candidateId)}" placeholder="CSS 或 xpath:..." style="color:var(--t1);font-size:11px;padding:4px 6px;">
      </div>
      <select class="ctype-e inp" data-cid="${escAttr(c.candidateId)}" style="width:70px;flex-shrink:0;">${typeOptions(c.type || 'text')}</select>
      <button class="bico d" data-cid="${escAttr(c.candidateId)}" title="删除">✕</button>
    </div>
  `).join('');

  // 名称编辑
  list.querySelectorAll('.cname-e').forEach(inp => {
    inp.addEventListener('change', async () => {
      const cid = inp.dataset.cid;
      const data = await chrome.storage.local.get('__pagePickedCandidates');
      const arr = data.__pagePickedCandidates || [];
      const c = arr.find(x => x.candidateId === cid);
      if (c) { c.name = inp.value.trim(); await chrome.storage.local.set({ __pagePickedCandidates: arr }); }
    });
  });

  // 选择器编辑
  list.querySelectorAll('.csel-e').forEach(inp => {
    inp.addEventListener('change', async () => {
      const cid = inp.dataset.cid;
      const data = await chrome.storage.local.get('__pagePickedCandidates');
      const arr = data.__pagePickedCandidates || [];
      const c = arr.find(x => x.candidateId === cid);
      if (c) { c.selector = inp.value.trim(); await chrome.storage.local.set({ __pagePickedCandidates: arr }); }
    });
  });

  // 类型编辑
  list.querySelectorAll('.ctype-e').forEach(sel => {
    sel.addEventListener('change', async () => {
      const cid = sel.dataset.cid;
      const data = await chrome.storage.local.get('__pagePickedCandidates');
      const arr = data.__pagePickedCandidates || [];
      const c = arr.find(x => x.candidateId === cid);
      if (c) { c.type = sel.value; await chrome.storage.local.set({ __pagePickedCandidates: arr }); renderCandidates(); }
    });
  });

  // 删除单个候选
  list.querySelectorAll('.bico.d').forEach(btn => {
    btn.addEventListener('click', async () => {
      const cid = btn.dataset.cid;
      const data = await chrome.storage.local.get('__pagePickedCandidates');
      const arr = (data.__pagePickedCandidates || []).filter(x => x.candidateId !== cid);
      await chrome.storage.local.set({ __pagePickedCandidates: arr });
      renderCandidates();
    });
  });

  // 添加到配置
  if (addBtn) {
    addBtn.onclick = async () => {
      const profile = getActiveProfile();
      if (!profile) { showToast('请先选择或创建 Profile', 'warning'); return; }
      const data = await chrome.storage.local.get('__pagePickedCandidates');
      const arr = data.__pagePickedCandidates || [];
      if (!arr.length) return;
      let added = 0;
      // 批次内同样去重（按选择器与字段名），避免同批多个候选生成重复字段
      const batchSelectors = new Set((profile.fields || []).map(f => f.selector));
      const batchNames = new Set((profile.fields || []).map(f => f.name));
      arr.forEach(c => {
        const selector = (c.selector || '').trim();
        if (!selector || batchSelectors.has(selector)) return;
        let name = (c.name || c.label || '').trim();
        // 字段名重复会让后续「文本预览/解析」按名字映射时命中错误字段，加序号区分
        if (!name || batchNames.has(name)) {
          let n = (profile.fields || []).length + added + 1;
          while (batchNames.has(`字段 ${n}`)) n++;
          name = `字段 ${n}`;
        }
        batchSelectors.add(selector); batchNames.add(name);
        profile.fields.push({ id: uid(), name, selector, type: c.type || 'text' });
        added++;
      });
      await saveProfiles();
      await chrome.storage.local.remove('__pagePickedCandidates');
      renderCandidates();
      renderFields();
      showToast(`✅ 已添加 ${added} 个字段到配置`, 'success');
    };
  }

  // 清空候选
  if (clearBtn) {
    clearBtn.onclick = async () => {
      await chrome.storage.local.remove('__pagePickedCandidates');
      renderCandidates();
      showToast('🗑️ 已清空页面预选', 'info');
    };
  }
}

function initDragSort(list, profile) {
  let di = null;
  list.querySelectorAll('.fitem').forEach(item => {
    item.addEventListener('dragstart', e => {
      if (e.target.type === 'checkbox' || e.target.classList.contains('fname-e')) { e.preventDefault(); return; }
      di = +item.dataset.idx; item.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move';
    });
    item.addEventListener('dragend',  () => { item.classList.remove('dragging'); list.querySelectorAll('.fitem').forEach(i=>i.classList.remove('drag-over')); });
    item.addEventListener('dragover', e => { e.preventDefault(); e.dataTransfer.dropEffect='move'; list.querySelectorAll('.fitem').forEach(i=>i.classList.remove('drag-over')); item.classList.add('drag-over'); });
    item.addEventListener('drop', async e => {
      e.preventDefault();
      const ti = +item.dataset.idx;
      if (di===null||di===ti) return;
      const [m] = profile.fields.splice(di,1); profile.fields.splice(ti,0,m);
      await saveProfiles(); renderFields();
    });
  });
}

function toggleBatchMode() {
  batchMode = !batchMode;
  document.getElementById('batch-bar').classList.toggle('show', batchMode);
  document.getElementById('batch-toggle-btn').textContent = batchMode ? '退出批量' : '批量管理';
  if (!batchMode) {
    document.getElementById('selall-fields').checked = false;
    document.getElementById('sel-count').textContent = '';
  }
  renderFields();
}

async function editSharedValuesAsText() {
  const profile = getActiveProfile();
  if (!profile) { showToast('请先选择 Profile', 'warning'); return; }
  const fields = profile.fields || [];
  if (!fields.length) { showToast('当前 Profile 没有字段', 'warning'); return; }
  const sharedValues = profile.sharedValues || {};
  const defaultText = fields.map(f => `${f.name}：${sharedValues[f.id] || ''}`).join('\n');
  const text = await openDialog({
    title: '批量编辑统一值',
    hint: '每行格式：字段名：值。空值表示不共享。支持 Ctrl+Enter 保存。',
    placeholder: 'SoC 版本：v1.0\nMCU 版本：v2.0',
    defaultValue: defaultText,
    multiline: true
  });
  if (text === null) return; // cancelled
  if (!profile.sharedValues) profile.sharedValues = {};
  const nameMap = new Map(fields.map(f => [f.name.trim(), f.id]));
  let updated = 0;
  text.split('\n').forEach(line => {
    // 同时支持半角 : 与全角 ：，取最先出现的分隔符
    const iFull = line.indexOf('：');
    const iHalf = line.indexOf(':');
    const idx = iFull === -1 ? iHalf : (iHalf === -1 ? iFull : Math.min(iFull, iHalf));
    if (idx === -1) return;
    const name = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    const fid = nameMap.get(name);
    if (!fid) return;
    if (value) { profile.sharedValues[fid] = value; updated++; }
    else { delete profile.sharedValues[fid]; updated++; }
  });
  await saveProfiles();
  renderFields();
  showToast(`✅ 已更新 ${updated} 个统一值`, 'success', 1400);
}

async function deleteSelectedFields() {
  const profile = getActiveProfile(); if (!profile) return;
  const selected = [...document.querySelectorAll('.batch-cb:checked')].map(cb => cb.dataset.fid);
  if (!selected.length) { showToast('请先选择字段', 'warning'); return; }
  if (!confirm(`确定删除选中的 ${selected.length} 个字段？`)) return;
  profile.fields = profile.fields.filter(f => !selected.includes(f.id));
  if (profile.sharedValues) {
    selected.forEach(fid => delete profile.sharedValues[fid]);
  }
  await saveProfiles();
  document.getElementById('selall-fields').checked = false;
  document.getElementById('sel-count').textContent = '';
  renderFields();
  showToast(`🗑️ 已删除 ${selected.length} 个字段`, 'info');
}

async function addFieldManually() {
  const profile = getActiveProfile();
  if (!profile) { showToast('请先选择 Profile', 'error'); return; }
  const name = document.getElementById('new-fname').value.trim();
  const sel  = document.getElementById('new-fsel').value.trim();
  const type = document.getElementById('new-ftype').value;
  if (!name) { showToast('请输入字段名称', 'error'); return; }
  if (!sel)  { showToast('请输入 CSS / XPath 选择器', 'error'); return; }
  if (!Array.isArray(profile.fields)) profile.fields = [];
  if (profile.fields.find(f => f.selector === sel)) { showToast('该选择器已存在', 'error'); return; }
  profile.fields.push({ id:'field-'+uid(), name, selector:sel, type, fullWidth:0 });
  await saveProfiles();
  document.getElementById('new-fname').value = '';
  document.getElementById('new-fsel').value  = '';
  document.getElementById('new-ftype').value = 'text';
  renderFields();
  showToast(`✅ 字段「${name}」已添加`, 'success');
}

// ════════════════════════════════════════════
//  Live Hover Picker
//  字段配置 / 自动化流程拾取均关闭 popup，避免插件窗口遮挡页面目标元素。
//  content.js 将结果存入 __pickerHover，popup 重新打开后读取并回填。
// ════════════════════════════════════════════
async function startPicker(target = null) {
  // target 结构：
  //   null                -> 字段配置拾取
  //   { mode:'flow', flowId, stepIndex, inputEl } -> 自动化流程步骤拾取
  // 两种模式都关闭 popup，避免插件窗口遮挡页面目标元素；结果通过 storage 恢复
  if (pickerActive) {
    if (pickerTarget === target) { stopPicker(); return; }
    stopPicker();
  }

  const tab = await getTargetTab();
  if (!tab?.id) { showToast('无法获取页面', 'error'); return; }
  pickerTabId = tab.id;
  pickerTarget = target;

  // 强制停止页面可能仍在运行的旧拾取器，避免 content.js 因 _pickerActive=true 而拒绝启动
  try {
    await chrome.tabs.sendMessage(tab.id, { action: 'stopPicker' }).catch(() => {});
  } catch (_) {}

  // Ensure content script loaded
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] }).catch(() => {});
    await chrome.tabs.sendMessage(tab.id, { action: 'startPicker' });
  } catch (e) {
    showToast('启动失败：' + e.message, 'error'); return;
  }

  pickerActive = true;

  // 统一：字段配置 / 自动化流程拾取都关闭 popup，重新打开后再回填结果
  const mode = target?.mode === 'flow' ? 'flow-config' : 'field-config';
  const storeData = { __pickerTargetMode: mode };
  if (mode === 'flow-config') {
    storeData.__pickerTargetFlowId = target.flowId;
    storeData.__pickerTargetStepIndex = target.stepIndex;
  }
  // 启动新拾取前清理旧结果，避免上次残留数据被误判为本次确认结果
  await chrome.storage.local.remove('__pickerHover');
  await chrome.storage.local.set(storeData);
  pickerActive = false; // 防止 beforeunload 触发 stopPicker
  setTimeout(() => window.close(), 120);
}

function stopPicker() {
  if (!pickerActive) return;
  pickerActive = false;

  // Remove storage change listener
  if (pickerChangeListener) {
    chrome.storage.onChanged.removeListener(pickerChangeListener);
    pickerChangeListener = null;
  }

  chrome.storage.local.remove('__pickerHover');

  // 只有字段面板拾取才需要恢复默认 UI
  if (!pickerTarget) {
    const selEl  = document.getElementById('new-fsel');
    const hint   = document.getElementById('picker-hint');
    const pickBtn = document.getElementById('pick-btn');

    selEl.classList.remove('picker-active');
    selEl.style.borderColor = '';
    selEl.placeholder = 'CSS 或 XPath（如：#issue_subject 或 xpath://input[@name="q"])';
    hint.classList.remove('show');
    pickBtn.textContent = '🎯 拾取';
    pickBtn.classList.remove('btn-err');
    pickBtn.classList.add('btn-g');
  }
  pickerTarget = null;

  // Tell content script to stop
  if (pickerTabId) {
    chrome.tabs.sendMessage(pickerTabId, { action: 'stopPicker' }).catch(() => {});
    pickerTabId = null;
  }
}

// 启动页面批量拾取：高亮所有可填充字段，点击 + 添加
async function startPagePicker() {
  const tab = await getTargetTab();
  if (!tab?.id) { showToast('无法获取当前页面', 'error'); return; }
  try {
    await ensureContentScript(tab.id);
    await chrome.tabs.sendMessage(tab.id, { action: 'startPagePicker' });
    window.close();
  } catch (e) {
    showToast('页面拾取启动失败：' + e.message, 'error');
  }
}

// ════════════════════════════════════════════
//  Batch Scan Page
// ════════════════════════════════════════════
function _extractScript() {
  const results = [], seen = new Set();
  function getLabel(el) {
    if (el.id) { try { const l=document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if(l) return l.textContent.trim(); } catch(_){} }
    const w=el.closest('label');
    if(w){ const c=w.cloneNode(true); c.querySelectorAll('input,select,textarea').forEach(x=>x.remove()); const t=c.textContent.trim(); if(t) return t; }
    let s=el.previousElementSibling;
    while(s){ if(['LABEL','DT','TH'].includes(s.tagName)) return s.textContent.trim(); s=s.previousElementSibling; }
    return el.getAttribute('aria-label')||el.placeholder||el.name||el.id||'';
  }
  function getSel(el){
    if(el.id){ try{ return '#'+CSS.escape(el.id); }catch(_){} }
    if(el.name) return `[name="${el.name}"]`;
    const p=[];let c=el;
    while(c&&c!==document.body){
      let seg=c.tagName.toLowerCase();
      if(c.id){try{p.unshift('#'+CSS.escape(c.id));break;}catch(_){}}
      const i=Array.from(c.parentNode?.children||[]).filter(x=>x.tagName===c.tagName).indexOf(c);
      if(i>0) seg+=`:nth-of-type(${i+1})`;
      p.unshift(seg);c=c.parentElement;
    }
    return p.join(' > ');
  }
  document.querySelectorAll('input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=reset]):not([type=image]):not([type=checkbox]):not([type=radio]),select,textarea').forEach(el=>{
    const sel=getSel(el);
    if(seen.has(sel)) return; seen.add(sel);
    const lbl=getLabel(el)||el.name||el.id||'未知字段';
    if(!lbl.trim()) return;
    let type='text';
    if(el.tagName==='SELECT') type='select';
    else if(el.tagName==='TEXTAREA') type='textarea';
    else if(el.tagName==='INPUT' && (el.type==='time' || el.type==='date')) type=el.type;
    results.push({label:lbl.slice(0,60),selector:sel,type});
  });
  return results.slice(0,80);
}

async function scanPage() {
  const tab = await getTargetTab();
  if (!tab?.id) { showToast('无法获取页面', 'error'); return; }
  const btn = document.getElementById('scan-btn');
  btn.textContent = '⏳ 扫描中…'; btn.disabled = true;
  try {
    const res = await chrome.scripting.executeScript({ target:{tabId:tab.id}, func:_extractScript });
    btn.textContent = '📋 扫描页面'; btn.disabled = false;
    const fields = res?.[0]?.result || [];
    if (!fields.length) { showToast('未找到表单字段', 'warning'); return; }
    renderExtractResult(fields);
  } catch(e) {
    btn.textContent = '📋 扫描页面'; btn.disabled = false;
    showToast('扫描失败：' + e.message, 'error');
  }
}

function renderExtractResult(fields) {
  const wrap = document.getElementById('er-wrap');
  document.getElementById('er-title').textContent = `发现 ${fields.length} 个字段：`;
  const listEl = document.getElementById('er-list');
  listEl.innerHTML = fields.map((f,i) => `
    <label class="er-item">
      <input type="checkbox" data-idx="${i}" checked>
      <span class="er-lbl">${esc(f.label)}</span>
      <span class="er-type">${f.type}</span>
      <span class="er-sel" title="${escAttr(f.selector)}">${esc(f.selector.slice(0,32))}${f.selector.length>32?'…':''}</span>
    </label>`).join('');
  listEl._fields = fields;
  wrap.classList.add('show');
  let allChk = true;
  const selAllBtn = document.getElementById('er-selall');
  // 初始状态全部勾选，按钮文案需同步为「取消全选」
  if (selAllBtn) selAllBtn.textContent = '取消全选';
  selAllBtn.onclick = () => {
    allChk = !allChk;
    listEl.querySelectorAll('input[type=checkbox]').forEach(cb => cb.checked = allChk);
    selAllBtn.textContent = allChk ? '取消全选' : '全选';
  };
}

async function addExtractedFields() {
  const profile = getActiveProfile();
  if (!profile) { showToast('请先选择 Profile', 'error'); return; }
  const listEl = document.getElementById('er-list');
  const fields = listEl._fields || [];
  let added = 0;
  listEl.querySelectorAll('input[type=checkbox]:checked').forEach(cb => {
    const f = fields[+cb.dataset.idx];
    if (!f || profile.fields.find(x=>x.selector===f.selector)) return;
    profile.fields.push({ id:'field-'+uid(), name:f.label, selector:f.selector, type:f.type, fullWidth:0 });
    added++;
  });
  if (!added) { showToast('未选择或字段已存在', 'warning'); return; }
  await saveProfiles();
  document.getElementById('er-wrap').classList.remove('show');
  renderFields();
  showToast(`✅ 已添加 ${added} 个字段`, 'success');
}

// ════════════════════════════════════════════
//  Smart Parse
// ════════════════════════════════════════════
function parseText(text, profile) {
  const result = {}, fields = profile.fields || [];
  fields.forEach(field => {
    const pats = [new RegExp(`${escRe(field.name)}\\s*[:：]\\s*(.+?)(?:\n|$)`, 'i')];
    if (/[()（）]/.test(field.name)) pats.push(new RegExp(`${escRe(field.name.replace(/[()（）]/g,''))}\\s*[:：]\\s*(.+?)(?:\n|$)`, 'i'));
    for (const p of pats) { const m=text.match(p); if(m){result[field.id]=m[1].trim();break;} }
  });
  const aliases = [
    {a:['SOC','SoC'],fn:['SoC 版本','soc']},{a:['MCU'],fn:['MCU 版本','mcu']},
    {a:['综合版本','统合版本'],fn:['统合版本','unified']},{a:['主题','标题'],fn:['主题','subject']},
    {a:['测试实施阶段','实施阶段'],fn:['测试实施阶段','phase']},
    {a:['功能分类','测试用功能分类'],fn:['功能分类','func']},{a:['等级','级别'],fn:['等级','level']},
    {a:['解决节点','缺陷目标解决节点'],fn:['解决节点','target']},{a:['测试活动分类','活动分类'],fn:['测试活动分类','activity']},
  ];
  aliases.forEach(({a,fn})=>{
    const tf=fields.find(f=>fn.some(n=>f.name.toLowerCase().includes(n.toLowerCase())||f.id.includes(n)));
    if(!tf||result[tf.id]) return;
    for(const alias of a){const m=text.match(new RegExp(`${escRe(alias)}\\s*[:：]\\s*(.+?)(?:\n|$)`,'i'));if(m){result[tf.id]=m[1].trim();break;}}
  });
  return result;
}

async function onParse() {
  const text = document.getElementById('parse-input').value.trim();
  if (!text) { showToast('请输入要解析的文本', 'error'); return; }
  const scored = profiles.map(p => {
    const data = parseText(text, p);
    return { profile:p, data, count:Object.values(data).filter(v=>v).length };
  }).filter(x=>x.count>0).sort((a,b)=>b.count-a.count);
  if (!scored.length) { showToast('⚠️ 未识别到任何字段', 'warning'); return; }
  const top = scored[0].count, tied = scored.filter(s=>s.count===top);
  if (tied.length > 1) {
    const sec=document.getElementById('ppick-sec'), lst=document.getElementById('ppick-list');
    sec.style.display='block';
    lst.innerHTML = tied.map(m=>`<div class="ppick-item" data-pid="${escAttr(m.profile.id)}"><span style="font-size:12px;font-weight:600;">${esc(m.profile.name)}</span><span class="ppick-cnt">匹配 ${m.count} 个字段</span></div>`).join('');
    lst.querySelectorAll('.ppick-item').forEach(item=>{
      item.addEventListener('click',()=>{const match=tied.find(m=>m.profile.id===item.dataset.pid);if(match){sec.style.display='none';applyParseResult(match.profile,match.data);}});
    });
    return;
  }
  applyParseResult(scored[0].profile, scored[0].data);
}

function applyParseResult(profile, data) {
  currentParsed = { profile, data };
  activeProfileId = profile.id;
  const count = Object.values(data).filter(v=>v).length;
  document.getElementById('parse-cnt').textContent = count;
  document.getElementById('parse-pre').textContent = (profile.fields||[]).filter(f=>data[f.id]).map(f=>`${f.name}：${data[f.id]}`).join('\n')||'（无数据）';
  document.getElementById('parse-result').classList.add('show');
  showToast(`✅ 解析完成，识别 ${count} 个字段（${profile.name}）`, 'success');
}

async function saveParseAsPreset() {
  if (!currentParsed) { showToast('请先解析文本', 'error'); return; }
  const name = await openDialog({ title:'保存为预设', placeholder:'如：LUO R#2 测试配置', hint:`保存到 Profile：${currentParsed.profile.name}` });
  if (!name?.trim()) return;
  const profile = profiles.find(p=>p.id===currentParsed.profile.id); if (!profile) return;
  const existing = profile.presets.find(p=>p.name===name.trim());
  if (existing && !confirm(`预设「${name.trim()}」已存在，是否覆盖？`)) return;
  const np = { id:existing?.id||'preset-'+uid(), name:name.trim(), data:{...currentParsed.data}, tags:[], isDefault:existing ? existing.isDefault === true : !getGlobalDefault(), createdAt:Date.now() };
  profile.presets = existing ? profile.presets.map(p=>p.id===np.id?np:p) : [...profile.presets,np];
  await saveProfiles();
  currentParsed=null;
  document.getElementById('parse-result').classList.remove('show');
  document.getElementById('parse-input').value='';
  showToast(`💾 预设「${np.name}」已保存`, 'success');
}

// ════════════════════════════════════════════
//  Import / Export
// ════════════════════════════════════════════
function downloadJSON(data, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data,null,2)], {type:'application/json'}));
  const a = Object.assign(document.createElement('a'), {href:url, download:filename});
  document.body.appendChild(a); a.click(); document.body.removeChild(a); URL.revokeObjectURL(url);
}
const exportAll = () => { downloadJSON({_type:'uff-backup',version:'1.4.9',profiles,exportedAt:Date.now()}, 'uff-backup.json'); showToast('📤 备份已导出','success'); };
const exportProfile = () => {
  const p=getActiveProfile(); if(!p){showToast('请先选择 Profile','error');return;}
  downloadJSON({_type:'uff-profile',version:'1.4.9',profile:p},`profile-${p.name}.json`); showToast('📋 已导出','success');
};
async function importFile() {
  return new Promise(resolve=>{
    const inp=document.getElementById('file-import'); inp.value='';
    inp.onchange=async()=>{
      const f=inp.files?.[0]; if(!f){resolve(null);return;}
      try{resolve(JSON.parse(await f.text()));}catch(e){showToast('解析失败：'+e.message,'error');resolve(null);}
    };
    inp.click();
  });
}
async function createImportBackup() {
  const snapshot = JSON.parse(JSON.stringify(profiles || []));
  const backup = { _type: 'uff-pre-import-backup', version: '1.4.9', profiles: snapshot, createdAt: Date.now() };
  // Keep a recoverable backup in extension storage; users can still export it manually later.
  await new Promise((resolve, reject) => chrome.storage.local.set({ __uffPreImportBackup: backup }, () => {
    if (chrome.runtime.lastError) reject(chrome.runtime.lastError); else resolve();
  }));
  return snapshot;
}

function reportRepairIssues(issues) {
  if (!issues || !issues.length) return;
  const preview = issues.slice(0, 3).join('；');
  showToast(`已自动修复 ${issues.length} 项配置${preview ? '：' + preview : ''}`, 'warning', 4200);
}

async function importAll() {
  const j=await importFile(); if(!j) return;
  if(j._type!=='uff-backup'){showToast('⚠️ 需要 uff-backup 格式','error');return;}
  if(!confirm('导入将覆盖所有现有 Profiles，是否继续？')) return;
  const previousProfiles = JSON.parse(JSON.stringify(profiles || []));
  try {
    await createImportBackup();
    const schema = await schemaReady;
    if (!schema || !schema.repairProfiles) throw new Error('配置校验模块加载失败，请重新加载扩展');
    if (!Array.isArray(j.profiles)) throw new Error('备份中的 profiles 必须是数组');
    const repaired = schema.repairProfiles(j.profiles);
    if (!Array.isArray(repaired.profiles)) throw new Error('配置校验未返回有效 Profiles');
    profiles = repaired.profiles;
    activeProfileId=profiles.find(p=>p.isActive)?.id||profiles[0]?.id;
    await saveProfiles();
    reportRepairIssues(repaired.issues);
    renderProfileChips(); renderPresets(); renderFields();
    showToast(`✅ 导入成功，共 ${profiles.length} 个 Profile`,'success');
  } catch (e) {
    profiles = previousProfiles;
    activeProfileId=profiles.find(p=>p.isActive)?.id||profiles[0]?.id;
    renderProfileChips(); renderPresets(); renderFields();
    showToast(`❌ 导入失败，原配置未覆盖：${e.message || '未知错误'}`, 'error', 4500);
  }
}
async function importProfile() {
  const j=await importFile(); if(!j) return;
  if(j._type!=='uff-profile'||!j.profile){showToast('⚠️ 需要 uff-profile 格式','error');return;}
  const previousProfiles = JSON.parse(JSON.stringify(profiles || []));
  try {
    await createImportBackup();
    const schema = await schemaReady;
    if (!schema || !schema.repairProfile) throw new Error('配置校验模块加载失败，请重新加载扩展');
    const repaired = schema.repairProfile(j.profile);
    if (!repaired) throw new Error('Profile 数据无效');
    const np={...repaired,id:'profile-'+uid(),isActive:false};
    profiles.push(np); activeProfileId=np.id;
    await saveProfiles(); renderProfileChips(); renderPresets();
    showToast(`✅ Profile「${np.name}」导入成功`,'success');
  } catch (e) {
    profiles = previousProfiles;
    activeProfileId=profiles.find(p=>p.isActive)?.id||profiles[0]?.id;
    renderProfileChips(); renderPresets();
    showToast(`❌ 导入失败，原配置未覆盖：${e.message || '未知错误'}`, 'error', 4500);
  }
}

// ════════════════════════════════════════════
//  Init
// ════════════════════════════════════════════
document.addEventListener('DOMContentLoaded', async () => {
  const stored = await loadAll();
  const schema = await schemaReady;
  const repairedStored = schema && schema.repairProfiles ? schema.repairProfiles(stored.profiles, { trackChanges: false }) : { profiles: Array.isArray(stored.profiles) ? stored.profiles : [] };
  profiles = repairedStored.profiles;
  // 启动修复仅用于内存兼容；不自动覆盖原始存储，导入和显式保存另行处理。
  if (repairedStored.changed) console.warn('[UFF] 配置需要修复：', repairedStored.issues);
  if (!profiles.length) {
    profiles = [{ id:'profile-default', name:'Default', isActive:true, tags:[], fields:[], presets:[] }];
    if (stored.profiles === undefined) await saveProfiles();
  }
  migrateSharedFields();
  activeProfileId = profiles.find(p=>p.isActive)?.id || profiles[0].id;

  // Theme
  let theme = stored.theme || 'auto';
  applyTheme(theme);
  document.getElementById('theme-btn').addEventListener('click', async () => {
    const t=['auto','light','dark'];
    theme=t[(t.indexOf(theme)+1)%t.length];
    applyTheme(theme); await saveTheme(theme);
    showToast(`主题：${theme}`,'info',1200);
  });

  // About
  document.getElementById('about-btn').addEventListener('click', () => document.getElementById('about-ov').classList.add('show'));
  document.getElementById('about-close').addEventListener('click', () => document.getElementById('about-ov').classList.remove('show'));
  document.getElementById('about-ov').addEventListener('click', e=>{ if(e.target===e.currentTarget) e.currentTarget.classList.remove('show'); });
  document.getElementById('github-link').addEventListener('click', e=>{ e.preventDefault(); chrome.tabs.create({url:'https://github.com/Luogoddes/field-fill'}); });
  document.getElementById('wiki-link').addEventListener('click', e=>{ e.preventDefault(); chrome.tabs.create({url:'https://github.com/Luogoddes/field-fill/wiki'}); });
  document.getElementById('issues-link').addEventListener('click', e=>{ e.preventDefault(); chrome.tabs.create({url:'https://github.com/Luogoddes/field-fill/issues'}); });

  // Tabs
  const navTabs = Array.from(document.querySelectorAll('.tab'));
  navTabs.forEach((tab, index) => {
    tab.tabIndex = tab.classList.contains('active') ? 0 : -1;
    tab.addEventListener('click', () => switchPanel(tab.dataset.panel));
    tab.addEventListener('keydown', event => {
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % navTabs.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + navTabs.length) % navTabs.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = navTabs.length - 1;
      else if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      switchPanel(navTabs[next].dataset.panel);
      navTabs[next].focus();
    });
  });

  // Dialog
  document.getElementById('dlg-cancel').addEventListener('click', () => closeDialog(null));
  document.getElementById('dlg-confirm').addEventListener('click', () => closeDialog(document.getElementById('dlg-inp').value));
  document.getElementById('dlg-inp').addEventListener('keydown', e=>{
    if(e.key==='Escape') { closeDialog(null); return; }
    if(e.key==='Enter' && !_dlgMultiline) { closeDialog(document.getElementById('dlg-inp').value); return; }
    if(e.key==='Enter' && (e.ctrlKey || e.metaKey)) {
      closeDialog(document.getElementById('dlg-inp').value);
    }
  });
  document.getElementById('dlg-ov').addEventListener('click', e=>{ if(e.target===e.currentTarget) closeDialog(null); });

  // Context menu (chips)
  document.getElementById('ctx-activate').addEventListener('click', async()=>{ hideCtx(); if(ctxChipId) await activateProfile(ctxChipId); });
  document.getElementById('ctx-rename').addEventListener('click',   async()=>{ const id=ctxChipId; hideCtx(); if(id) await renameProfile(id); });
  document.getElementById('ctx-delete').addEventListener('click',   async()=>{ const id=ctxChipId; hideCtx(); if(id) await deleteProfile(id); });
  document.addEventListener('click', e=>{ if(!e.target.closest('#ctx-menu')) hideCtx(); });

  // Context menu (presets)
  document.querySelector('#preset-ctx-menu [data-act="def"]').addEventListener('click', async () => {
    if (!ctxPresetId || !ctxPresetProfileId) return;
    const profile = profiles.find(p => p.id === ctxPresetProfileId);
    const preset = profile?.presets.find(p => p.id === ctxPresetId);
    if (!preset) { hidePresetContextMenu(); return; }
    if (preset.isDefault) {
      clearGlobalDefault(ctxPresetProfileId, ctxPresetId);
      await saveProfiles(); renderPresets();
      showToast('已取消默认填充', 'info');
    } else {
      setGlobalDefault(ctxPresetProfileId, ctxPresetId);
      await saveProfiles(); renderPresets();
      showToast('⭐ 已设为默认填充（快捷键/右键菜单将使用此预设）', 'success');
    }
    hidePresetContextMenu();
  });
  document.querySelector('#preset-ctx-menu [data-act="del"]').addEventListener('click', async () => {
    if (!ctxPresetId || !ctxPresetProfileId) return;
    const profile = profiles.find(p => p.id === ctxPresetProfileId);
    const preset = profile?.presets.find(p => p.id === ctxPresetId);
    if (!preset) { hidePresetContextMenu(); return; }
    if (!confirm(`确定删除预设「${preset.name}」吗？`)) { hidePresetContextMenu(); return; }
    profile.presets = profile.presets.filter(p => p.id !== ctxPresetId);
    await saveProfiles(); renderPresets();
    showToast('🗑️ 预设已删除', 'success');
    hidePresetContextMenu();
  });
  document.addEventListener('click', e => { if (!e.target.closest('#preset-ctx-menu')) hidePresetContextMenu(); });

  // Presets
  document.getElementById('add-preset-btn').addEventListener('click', addPreset);
  let presetSearchFrame = null;
  document.getElementById('preset-search').addEventListener('input', () => {
    if (presetSearchFrame !== null) return;
    presetSearchFrame = requestAnimationFrame(() => {
      presetSearchFrame = null;
      renderPresets();
    });
  });

  // Fields
  document.getElementById('new-profile-btn').addEventListener('click', createProfile);
  document.getElementById('scan-btn').addEventListener('click', scanPage);
  document.getElementById('page-pick-btn').addEventListener('click', startPagePicker);
  document.getElementById('pick-btn').addEventListener('click', () => startPicker());
  document.getElementById('stop-pick-link').addEventListener('click', e=>{ e.preventDefault(); stopPicker(); });
  document.getElementById('er-add').addEventListener('click', addExtractedFields);
  document.getElementById('add-field-btn').addEventListener('click', addFieldManually);
  document.getElementById('batch-toggle-btn').addEventListener('click', toggleBatchMode);
  document.getElementById('shared-text-btn').addEventListener('click', editSharedValuesAsText);
  document.getElementById('del-selected-btn').addEventListener('click', deleteSelectedFields);
  document.getElementById('selall-fields').addEventListener('change', function() {
    document.querySelectorAll('.batch-cb').forEach(cb=>{ cb.checked=this.checked; });
    const n=document.querySelectorAll('.batch-cb:checked').length;
    document.getElementById('sel-count').textContent=n>0?`已选 ${n} 个`:'';
  });

  // Parse
  document.getElementById('parse-btn').addEventListener('click', onParse);
  document.getElementById('parse-input').addEventListener('keydown', e=>{ if(e.ctrlKey&&e.key==='Enter') onParse(); });
  document.getElementById('save-parse-btn').addEventListener('click', saveParseAsPreset);
  // 不使用localStorage（Bug D修复：MV3中不稳定）

  // Launcher toggle
  (async () => {
    const { launcherEnabled = true } = await chrome.storage.local.get('launcherEnabled');
    const lt = document.getElementById('launcher-toggle');
    if (lt) {
      lt.checked = launcherEnabled;
      lt.addEventListener('change', async () => {
        await chrome.storage.local.set({ launcherEnabled: lt.checked });
        const tab = await getTargetTab();
        if (tab?.id) {
          chrome.tabs.sendMessage(tab.id, { action: lt.checked ? 'launcherShow' : 'launcherHide' }).catch(() => {});
        }
        showToast(lt.checked ? '✅ 悬浮球已启用' : '✅ 悬浮球已隐藏', 'success');
      });
    }
  })();

  // IO
  document.getElementById('export-all-btn').addEventListener('click', exportAll);
  document.getElementById('export-profile-btn').addEventListener('click', exportProfile);
  document.getElementById('import-all-btn').addEventListener('click', importAll);
  document.getElementById('import-profile-btn').addEventListener('click', importProfile);

  // Rebuild context menu (for existing installs where onInstalled already ran)
  document.getElementById('rebuild-menu-btn').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ action: 'rebuildMenu' });
    showToast('✅ 右键菜单已重建，请在页面上右键试试', 'success', 3500);
  });

  // Context menu toggle
  async function setupContextMenuToggle() {
    const contextMenuToggle = document.getElementById('context-menu-toggle');
    if (contextMenuToggle) {
      // Load current setting
      const { contextMenuEnabled = true } = await chrome.storage.local.get('contextMenuEnabled');
      contextMenuToggle.checked = contextMenuEnabled;
      
      // Add change listener
      contextMenuToggle.addEventListener('change', async (e) => {
        const enabled = e.target.checked;
        await chrome.storage.local.set({ contextMenuEnabled: enabled });
        await chrome.runtime.sendMessage({ action: 'rebuildMenu' });
        showToast(enabled ? '✅ 右键菜单已启用' : '✅ 右键菜单已禁用', 'success');
      });
    }
  }
  setupContextMenuToggle();

  // Show current version
  const manifest = chrome.runtime.getManifest();
  const verEl = document.getElementById('cur-version');
  const verEl1 = document.getElementById('cur-version1');
  if (verEl) verEl.textContent = manifest.version;
  if (verEl1) verEl1.textContent = manifest.version;

  // Check the hosted Manifest; github_url remains compatible with older releases.
  const checkUpdateBtn = document.getElementById('check-update-btn');
  checkUpdateBtn.addEventListener('click', async () => {
    const resultEl = document.getElementById('update-result');
    resultEl.style.display = 'block';
    resultEl.style.color = 'var(--t2)';
    resultEl.textContent = '正在检查…';
    checkUpdateBtn.disabled = true;
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 10000);
    try {
      const parseVersion = (version, source) => {
        if (typeof version !== 'string' || !/^\d+(?:\.\d+){0,3}$/.test(version)) {
          throw new Error(source + '版本号无效（应为 1–4 段数字）');
        }
        const parts = version.split('.').map(Number);
        if (parts.some(part => !Number.isInteger(part) || part < 0 || part > 65535)) {
          throw new Error(source + '版本号无效（每段应为 0–65535）');
        }
        return Array.from({ length: 4 }, (_, index) => parts[index] || 0);
      };
      const resp = await fetch('https://raw.githubusercontent.com/Luogoddes/field-fill/main/manifest.json', {
        cache: 'no-store', signal: controller.signal
      });
      if (!resp.ok) throw new Error('无法访问更新服务器（HTTP ' + resp.status + '）');
      const remote = await resp.json();
      // WIP：四段版本比较 + DOM API 构建结果；远端字段不再拼 innerHTML，
      // 已覆盖 FX-01 的转义诉求（textContent 本身不可注入，URL 另行校验）
      const cur = parseVersion(manifest.version, '本地');
      const rem = parseVersion(remote?.version, '远端');
      let comparison = 0;
      for (let index = 0; index < 4; index++) {
        if (rem[index] !== cur[index]) {
          comparison = rem[index] > cur[index] ? 1 : -1;
          break;
        }
      }
      if (comparison > 0) {
        const fallbackUrl = 'https://github.com/Luogoddes/field-fill/archive/refs/heads/main.zip';
        const downloadUrl = new URL(remote.github_url || fallbackUrl);
        if (downloadUrl.protocol !== 'https:' || downloadUrl.hostname !== 'github.com' ||
            downloadUrl.username || downloadUrl.password || downloadUrl.port) {
          throw new Error('更新下载地址无效（仅允许 HTTPS github.com 链接）');
        }
        resultEl.textContent = '🎉 发现新版本 ';
        const versionEl = document.createElement('strong');
        versionEl.textContent = remote.version;
        resultEl.appendChild(versionEl);
        const name = typeof remote.version_name === 'string' ? remote.version_name : '';
        resultEl.appendChild(document.createTextNode('！' + (name ? name + ' ' : '')));
        const link = document.createElement('a');
        link.href = downloadUrl.href;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.style.color = 'var(--p)';
        link.textContent = '点击下载';
        resultEl.appendChild(link);
        resultEl.style.color = 'var(--ok)';
      } else {
        resultEl.textContent = comparison < 0
          ? `ℹ️ 本地版本 (${manifest.version}) 高于远端版本 (${remote.version})`
          : `✅ 当前已是最新版本 (${manifest.version})`;
        resultEl.style.color = 'var(--t2)';
      }
    } catch (e) {
      const message = e.name === 'AbortError' ? '请求超时，请稍后重试' : e.message;
      resultEl.textContent = '⚠️ 检查失败：' + message + '（如已上传 Edge/Chrome 商店，商店会自动推送更新）';
      resultEl.style.color = 'var(--warn)';
    } finally {
      clearTimeout(timeoutId);
      checkUpdateBtn.disabled = false;
    }
  });

  // Stop picker if popup is closing
  window.addEventListener('beforeunload', () => { if (pickerActive) stopPicker(); });

  // 首屏只渲染可见的预设；字段面板由 switchPanel 或拾取恢复按需渲染。
  renderPresets();

  // Flows
  await loadFlows();
  document.getElementById('add-flow-btn')?.addEventListener('click', async () => {
    const name = await openDialog({ title:'新建自动化', placeholder:'如：提交Bug流程', hint:'配置点击序列和填充步骤' });
    if (!name?.trim()) return;
    flows.push({ id: 'flow-' + uid(), name: name.trim(), steps: [] });
    await saveFlows();
    renderFlows();
    showToast('✅ 流程已创建', 'success');
  });

  // 恢复拾取结果（popup 关闭后重新打开，必须在 loadFlows 之后）
  const pickerStored = await chrome.storage.local.get([
    '__pickerTargetMode', '__pickerHover', '__pickerTargetFlowId', '__pickerTargetStepIndex'
  ]);
  const pickerMode = pickerStored.__pickerTargetMode;
  const hover = pickerStored.__pickerHover;
  const pickerFlowId = pickerStored.__pickerTargetFlowId;
  const pickerStepIndex = pickerStored.__pickerTargetStepIndex;

  if (hover?.clicked && hover?.selector != null) {
    if (pickerMode === 'field-config') {
      switchPanel('fields');
      const fsel = document.getElementById('new-fsel');
      const fname = document.getElementById('new-fname');
      const ftype = document.getElementById('new-ftype');
      if (fsel) fsel.value = hover.selector;
      if (fname) fname.value = hover.label || '';
      if (ftype && hover.type && ['text','select','textarea','date','time'].includes(hover.type)) {
        ftype.value = hover.type;
      }
      showToast('✅ 已填入拾取结果', 'success', 1400);
    } else if (pickerMode === 'flow-config' && pickerFlowId != null && pickerStepIndex != null) {
      switchPanel('flows');
      // 轮询等待 DOM 渲染完成后再回填，避免 setTimeout 时长不准确
      const fillSelector = () => {
        const list = document.getElementById('flow-list');
        const toggleBtn = list?.querySelector(`.flow-toggle[data-fid="${pickerFlowId}"]`);
        if (!toggleBtn) return false;
        const panel = document.getElementById(`fd-${pickerFlowId}`);
        if (panel && !panel.classList.contains('open')) toggleBtn.click();

        const input = document.querySelector(`.step-item[data-si="${pickerStepIndex}"] .step-sel`);
        if (!input) return false;

        input.value = hover.selector;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        // 同步更新内存中的 flow.steps，避免切换面板/重新展开时丢失
        const flow = flows.find(f => f.id === pickerFlowId);
        if (flow && flow.steps[pickerStepIndex]) {
          flow.steps[pickerStepIndex].selector = hover.selector;
        }
        showToast('✅ 已填入拾取结果', 'success', 1400);
        return true;
      };
      let attempts = 0;
      const timer = setInterval(() => {
        attempts++;
        if (fillSelector() || attempts > 30) clearInterval(timer);
      }, 60);
    }
  }

  // 清理拾取状态（确认结果已消费或无需恢复）
  if (pickerMode || hover) {
    await chrome.storage.local.remove([
      '__pickerTargetMode', '__pickerHover',
      '__pickerTargetFlowId', '__pickerTargetStepIndex'
    ]);
  }

  // 恢复页面批量拾取结果：渲染到「页面预选」面板，不直接加入已配置字段
  const pagePickedStored = await chrome.storage.local.get('__pagePickedCandidates');
  const pagePickedCandidates = pagePickedStored.__pagePickedCandidates;
  if (Array.isArray(pagePickedCandidates) && pagePickedCandidates.length) {
    switchPanel('fields');
    try {
      const tab = await getTargetTab();
      if (tab?.id) await chrome.tabs.sendMessage(tab.id, { action: 'stopPagePicker' }).catch(() => {});
    } catch (_) {}
  }
});

function hideCtx() { document.getElementById('ctx-menu').classList.remove('show'); }




// ════════════════════════════════════════════
//  AUTO-FILL v4 — Final
//  修复项：
//  1. 展开时隐藏其他预设 ✅ (done in renderPresets)
//  2. dtab 未选中也显示边框 ✅
//  3. 输入框改为淡灰 / tint 背景 ✅
//  4. 多行内容双向同步修复 ✅ (done in _parseTextToData)
//  5. 填充配置Tab保留顶部入口，去掉底部按钮 ✅
//  6. IO 面板紧凑化 ✅ (done in HTML)
// ════════════════════════════════════════════

// ── Build auto-fill config HTML ──────────────────
function buildAutoFillHTML(preset) {
  const af       = preset.autoFill || { enabled:false, rules:[], delay:800, overwrite:true, jumpFill:{enabled:false, url:''} };
  const enabled  = !!af.enabled;
  const rules    = af.rules || [];
  const activeN  = rules.filter(r => r.active !== false && r.url).length;
  const delay    = af.delay ?? 800;
  const overwrite = af.overwrite !== false;
  
  // 跳转填充配置
  const jumpFill = af.jumpFill || { enabled:false, url:'' };
  const jumpFillEnabled = !!jumpFill.enabled;
  const jumpFillUrl = jumpFill.url || '';

  const modeMap  = { contains:'包含', exact:'精确', prefix:'前缀', suffix:'后缀', regex:'正则' };

  const rulesHTML = rules.map((rule, idx) => {
    const opts = Object.entries(modeMap).map(([v, l]) =>
      `<option value="${escAttr(v)}"${rule.mode===v?' selected':''}>${l}</option>`).join('');
    const isActive = rule.active !== false;
    return `<div class="afc-rule-item${isActive?'':' disabled'}" data-ridx="${idx}">
      <label class="afc-rule-checkbox">
        <input type="checkbox" ${isActive?'checked':''}>
        <div class="afc-checkbox-box"></div>
      </label>
      <select class="afc-rule-select">${opts}</select>
      <input class="afc-rule-url" type="text" value="${escAttr(rule.url||'')}" placeholder="URL 关键词、完整地址或正则表达式">
      <div class="afc-rule-delay">
        <input type="number" value="${escAttr(rule.delay ?? delay)}" min="0" max="9999" step="100">
        <span>ms</span>
      </div>
      <button class="afc-rule-delete">✕</button>
    </div>`;
  }).join('');

  return `
    <!-- 填充配置全部在一个方框 -->
    <div class="afc-container">
      <div class="afc-group">
        <!-- 头部：自动填充总开关 -->
        <div class="afc-group-header">
          <div class="afc-header-left">
            <div class="afc-status-dot${enabled?' active':' disabled'}"></div>
            <div class="afc-header-text">
              <span class="afc-group-title">自动填充</span>
              <span class="afc-header-desc">页面加载时自动填充预设内容</span>
            </div>
          </div>
          <div class="afc-header-right">
            ${activeN>0 ? `<span class="afc-rule-count">${activeN} 规则</span>` : ''}
            <label class="afc-switch">
              <input type="checkbox" id="af-preset-en" ${enabled?'checked':''}>
              <div class="afc-switch-track"></div>
              <div class="afc-switch-thumb"></div>
            </label>
          </div>
        </div>
        
        <!-- 基本设置 -->
        <div class="afc-settings-group afc-auto-content${enabled?'':' disabled'}">
          <div class="afc-section-label">⚙️ 基本设置</div>
          <div class="afc-setting-item">
            <div class="afc-setting-label">
              <span>全局延迟</span>
              <span class="afc-setting-hint">页面加载后延迟填充</span>
            </div>
            <div class="afc-setting-value">
              <input id="af-global-delay" type="number" class="afc-number-input" value="${escAttr(delay)}" min="0" max="9999" step="100">
              <span class="afc-unit">ms</span>
            </div>
          </div>
          <div class="afc-setting-item">
            <div class="afc-setting-label">
              <span>覆盖已填内容</span>
              <span class="afc-setting-hint">关闭后只填充空白字段</span>
            </div>
            <label class="afc-switch-small">
              <input type="checkbox" id="af-overwrite" ${overwrite?'checked':''}>
              <div class="afc-switch-track"></div>
              <div class="afc-switch-thumb"></div>
            </label>
          </div>
        </div>
        
        <div class="afc-divider"></div>
        
        <!-- 跳转填充 -->
        <div class="afc-settings-group afc-auto-content${enabled?'':' disabled'}">
          <div class="afc-setting-item">
            <div class="afc-setting-label">
              <span class="afc-jump-title">🔗 启用跳转填充</span>
            </div>
            <label class="afc-switch-small">
              <input type="checkbox" id="af-jump-en" ${jumpFillEnabled?'checked':''}>
              <div class="afc-switch-track"></div>
              <div class="afc-switch-thumb"></div>
            </label>
          </div>
          <div class="afc-setting-item">
            <input id="af-jump-url" type="text" class="afc-url-input" 
                   value="${escAttr(jumpFillUrl)}" placeholder="https://example.com/form">
          </div>
        </div>
        
        <div class="afc-divider"></div>
        
        <!-- URL规则 -->
        <div class="afc-auto-content${enabled?'':' disabled'}">
          <div class="afc-group-header afc-no-bg">
            <span class="afc-group-title">🔗 URL 触发规则</span>
            <button class="afc-add-rule-btn" id="af-add-rule-btn">＋ 添加规则</button>
          </div>
          <div class="afc-mode-tags">
            <span class="afc-mode-tag"><b>包含</b>URL含词</span>
            <span class="afc-mode-tag"><b>精确</b>完全一致</span>
            <span class="afc-mode-tag"><b>前缀</b>开头匹配</span>
            <span class="afc-mode-tag"><b>后缀</b>结尾匹配</span>
            <span class="afc-mode-tag"><b>正则</b>regex</span>
          </div>
          <div id="af-rules-list" class="afc-rules-container">
            ${rulesHTML || `<div class="afc-empty-state">暂无规则，点击上方「＋ 添加规则」</div>`}
          </div>
        </div>
        
        <!-- 提示信息 -->
        <div class="afc-tip-box">
          💡 满足任意一条URL规则即触发自动填充；规则延迟优先于全局延迟设置。
        </div>
      </div>
    </div>`;
}

// ── Bind auto-fill panel ──────────────────────────
function bindAutoFillEvents(panel, preset) {
  const getAF = () => {
    if (!preset.autoFill) preset.autoFill = { enabled:false, rules:[], delay:800, overwrite:true };
    return preset.autoFill;
  };

  const enCb  = panel.querySelector('#af-preset-en');
  const autoContents = panel.querySelectorAll('.afc-auto-content');
  const dot   = panel.querySelector('.afc-status-dot');

  if (enCb) {
    enCb.addEventListener('change', () => {
      autoContents.forEach(el => el.classList.toggle('disabled', !enCb.checked));
      dot?.classList.toggle('active', enCb.checked);
      dot?.classList.toggle('disabled', !enCb.checked);
    });
  }

  function collectRules() {
    return [...panel.querySelectorAll('.afc-rule-item')].map(row => ({
      mode:   row.querySelector('.afc-rule-select')?.value || 'contains',
      url:    row.querySelector('.afc-rule-url')?.value?.trim() || '',
      delay:  parseInt(row.querySelector('.afc-rule-delay input')?.value || '', 10) || null,
      active: row.querySelector('.afc-rule-checkbox input')?.checked !== false,
    })).filter(r => r.url);
  }

  function makeOpts(sel) {
    return ['contains','exact','prefix','suffix','regex'].map(v =>
      `<option value="${escAttr(v)}"${v===sel?' selected':''}>${{contains:'包含',exact:'精确',prefix:'前缀',suffix:'后缀',regex:'正则'}[v]}</option>`
    ).join('');
  }

  function addRuleRow(rule) {
    const list = panel.querySelector('#af-rules-list');
    if (!list) return;
    const ph = list.querySelector('.afc-empty-state');
    if (ph) ph.remove();
    const row = document.createElement('div');
    row.className = 'afc-rule-item';
    const gDelay = panel.querySelector('#af-global-delay')?.value || '800';
    row.innerHTML = `
      <label class="afc-rule-checkbox">
        <input type="checkbox" ${rule?.active!==false?'checked':''}>
        <div class="afc-checkbox-box"></div>
      </label>
      <select class="afc-rule-select">${makeOpts(rule?.mode||'contains')}</select>
      <input class="afc-rule-url" type="text" value="${escAttr(rule?.url||'')}" placeholder="URL 关键词、完整地址或正则表达式">
      <div class="afc-rule-delay">
        <input type="number" value="${escAttr(rule?.delay ?? gDelay)}" min="0" max="9999" step="100">
        <span>ms</span>
      </div>
      <button class="afc-rule-delete">✕</button>`;
    row.querySelector('.afc-rule-checkbox input').addEventListener('change', function() { row.classList.toggle('disabled', !this.checked); });
    row.querySelector('.afc-rule-delete').addEventListener('click', () => row.remove());
    list.appendChild(row);
    row.querySelector('.afc-rule-url')?.focus();
  }

  panel.querySelectorAll('.afc-rule-item').forEach(row => {
    row.querySelector('.afc-rule-checkbox input')?.addEventListener('change', function() { row.classList.toggle('disabled', !this.checked); });
    row.querySelector('.afc-rule-delete')?.addEventListener('click', () => row.remove());
  });
  panel.querySelector('#af-add-rule-btn')?.addEventListener('click', () => addRuleRow(null));

  panel._collectAutoFill = () => ({
    enabled:  enCb?.checked ?? false,
    rules:    collectRules(),
    delay:    parseInt(panel.querySelector('#af-global-delay')?.value||'800', 10),
    overwrite: panel.querySelector('#af-overwrite')?.checked !== false,
    jumpFill: {
      enabled: panel.querySelector('#af-jump-en')?.checked ?? false,
      url:     panel.querySelector('#af-jump-url')?.value?.trim() || '',
    },
  });
}

// ── buildDetailHTML (final override) ─────────────
// 核心修复：严格按照 preset.data 中已有的字段 ID 渲染「已选字段」，
// 其余 Profile 字段放入可展开的「可选字段」区域，避免打开预设后显示全部字段。
window.buildDetailHTML = function(preset, profile) {
  const fields = profile.fields || [];
  const sharedValues = profile.sharedValues || {};
  const data = preset.data || {};

  // 按 preset.data 拆分已选 / 可选字段
  const selectedFields = fields.filter(f => data.hasOwnProperty(f.id));
  const availableFields = fields.filter(f => !data.hasOwnProperty(f.id));

  // grid: 仅渲染已选字段，并支持移除按钮
  const gridHTML = selectedFields.map(f => {
    const rawVal   = data[f.id] ?? '';
    const sharedId = getSharedRef(rawVal);
    const isShared = !!sharedId;
    const val      = isShared ? (sharedValues[f.id] ?? '') : rawVal;
    const origVal  = isShared ? (preset.__origValues?.[f.id] ?? '') : rawVal;
    const isFull   = f.fullWidth===1 || f.type==='textarea' || String(rawVal).includes('\n') || String(rawVal).length > 60;
    const isDate   = f.type === 'date';
    const isTime   = f.type === 'time';

    const sharedToggle = `
      <label class="sf-toggle" title="使用已配置字段中设置的统一值">
        <input type="checkbox" class="sf-use-shared" data-fid="${escAttr(f.id)}" ${isShared ? 'checked' : ''}>
        使用共享
      </label>`;

    let dynCtrl = '';
    if (!isFull && !isShared) {
      if (isDate) {
        dynCtrl = `<select class="dv-sel inp" data-fid="${escAttr(f.id)}" style="width:auto;font-size:12px;">
          <option value="">选择日期</option>
          <option value="{{date}}">今天</option>
          <option value="{{date+1}}">明天</option>
          <option value="{{date+2}}">后天</option>
          <option value="{{date+7}}">7天后</option>
          <option value="{{date+21}}">21天后</option>
        </select>`;
      } else if (isTime) {
        dynCtrl = `<button class="btn btn-g btn-sm dv-btn" data-fid="${escAttr(f.id)}" data-template="{{time}}">当前时间</button>`;
      }
    }

    const labelRow = `
      <div class="dlbl-row">
        <span class="dlbl">${esc(f.name)}</span>
        <div class="dlbl-r">${sharedToggle}</div>
      </div>`;

    const inp = isFull
      ? `<textarea class="dfi dfi-inp ${isShared?'dfi-shared':''}" data-fid="${escAttr(f.id)}" data-orig="${escAttr(origVal)}" rows="2" ${isShared?'readonly':''}>${esc(val)}</textarea>`
      : `<div style="display:flex;gap:5px;align-items:center;">
          <input class="dfi dfi-inp ${isShared?'dfi-shared':''}" type="text" data-fid="${escAttr(f.id)}" data-orig="${escAttr(origVal)}" value="${escAttr(val)}" style="flex:1;" ${isShared?'readonly':''}>
          ${dynCtrl}
         </div>`;
    return `
      <div class="dfield ${isFull?'full':''} ${isShared?'dfield-shared':''}" data-fid="${escAttr(f.id)}">
        <button class="bico d remove-field" data-fid="${escAttr(f.id)}" title="从预设中移除">✕</button>
        ${labelRow}${inp}
      </div>`;
  }).join('');

  // 可选字段区域（可点击添加）
  const availableHTML = availableFields.map(f => `
    <div class="dfield available" data-fid="${escAttr(f.id)}" title="点击添加到预设">
      <div class="dlbl">${esc(f.name)}</div>
      <span class="dtype">${f.type}</span>
    </div>
  `).join('');

  // text view: 仅显示已选字段
  const previewText = selectedFields.map(f => {
    const val = data[f.id] ?? '';
    return `${f.name}：${val}`;
  }).join('\n');

  // 自动填充配置在首次打开对应页签时构建，不影响已有配置的保存。
  const afEnabled = preset.autoFill?.enabled;
  const afCount   = (preset.autoFill?.rules||[]).filter(r=>r.active!==false&&r.url).length;
  const afBadge   = (afEnabled && afCount>0) ? `<span class="af-btn-indicator">${afCount}</span>` : '';

  return `
    <div class="detail-meta">
      <input class="dfi-meta" id="dn-${escAttr(preset.id)}" value="${escAttr(preset.name)}" placeholder="预设名称" style="flex:2;">
      <input class="dfi-meta" id="dt-${escAttr(preset.id)}" value="${escAttr((preset.tags||[]).join(', '))}" placeholder="标签（逗号分隔）" style="flex:3;">
    </div>

    <div class="dtab-bar">
      <button class="dtab active" data-dtab="edit">✏️ 字段编辑</button>
      <button class="dtab" data-dtab="text">📄 文本</button>
      <button class="dtab" data-dtab="af">⚙️ 填充配置${afBadge}</button>
    </div>

    <div class="dtab-panel active" data-dtabp="edit">
      <div class="detail-fields-header">
        <span>已选字段</span>
      </div>
      <div class="detail-grid" id="selected-fields-${escAttr(preset.id)}">
        ${gridHTML || '<div style="color:var(--t2);font-size:12px;grid-column:1/-1;text-align:center;padding:14px;">点击「可选字段」中的项添加到此预设</div>'}
      </div>

      ${availableFields.length ? `
      <div style="margin-top:10px;">
        <button class="btn btn-g btn-sm show-available-btn" data-pid="${escAttr(preset.id)}" style="width:100%;justify-content:center;">＋ 添加字段（${availableFields.length}）</button>
        <div class="available-wrap" id="available-wrap-${escAttr(preset.id)}" style="display:none;">
          <div class="detail-fields-header" style="margin-top:12px;">
            <span>可选字段（点击添加）</span>
          </div>
          <div class="detail-grid available-fields" id="available-fields-${escAttr(preset.id)}">
            ${availableHTML}
          </div>
        </div>
      </div>
      ` : ''}
    </div>

    <div class="dtab-panel" data-dtabp="text">
      <textarea class="dfi-text" id="ptxt-${escAttr(preset.id)}" spellcheck="false" style="min-height:200px;">${esc(previewText)}</textarea>
      <div style="font-size:10.5px;color:var(--t2);margin-top:4px;">格式：每行 <code>字段名：值</code>，多行值直接换行即可</div>
    </div>

    <div class="dtab-panel" data-dtabp="af"></div>

    <div class="detail-acts">
      <button class="btn btn-ok btn-sm dact" data-act="use">✨ 填充</button>
      <button class="btn btn-p btn-sm dact" data-act="save">💾 保存</button>
      <button class="btn btn-g btn-sm dact" data-act="def" title="设为全局默认">⭐ 默认</button>
      <button class="btn btn-g btn-sm dact" data-act="copy" title="复制文本信息">📋 复制</button>
      <button class="btn btn-err btn-sm dact" data-act="del">🗑️ 删除</button>
    </div>`;
};

// ── bindDetailEvents (final override) ────────────
window.bindDetailEvents = function(panel, preset, profile) {
  // 每次详情重建都清除旧 DOM 的收集器，未打开配置时保持原配置不变。
  panel._collectAutoFill = null;
  function ensureAutoFillPanel() {
    const afPanel = panel.querySelector('[data-dtabp="af"]');
    if (!afPanel || afPanel.dataset.rendered === 'true') return;
    afPanel.innerHTML = buildAutoFillHTML(preset);
    bindAutoFillEvents(panel, preset);
    afPanel.dataset.rendered = 'true';
  }

  // Tab switching with proper multiline sync
  panel.querySelectorAll('.dtab').forEach(tab => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.dtab;
      if (target === 'af') ensureAutoFillPanel();
      const cur    = panel.querySelector('.dtab-panel.active');

      // Leaving text → sync back to edit
      if (cur?.dataset.dtabp === 'text' && target !== 'text') {
        const ta = panel.querySelector(`#ptxt-${preset.id}`);
        if (ta) _parseTextIntoInputs(ta.value, panel, profile);
      }
      // Entering text → sync from edit (仅同步当前已选字段)
      if (target === 'text') {
        const ta = panel.querySelector(`#ptxt-${preset.id}`);
        if (ta) {
          const currentData = _collectDetailData(panel, profile);
          const selectedFields = (profile.fields || []).filter(f => currentData.hasOwnProperty(f.id));
          const lines = selectedFields.map(f => {
            const val = currentData[f.id] ?? '';
            return `${f.name}：${val}`;
          });
          ta.value = lines.join('\n') || '（暂无数据）';
        }
      }

      panel.querySelectorAll('.dtab').forEach(t => t.classList.toggle('active', t===tab));
      panel.querySelectorAll('.dtab-panel').forEach(p => p.classList.toggle('active', p.dataset.dtabp===target));
    });
  });

  // Track changes
  panel.querySelectorAll('.dfi').forEach(inp => {
    inp.addEventListener('input', () => panel.querySelector('[data-act="save"]')?.classList.add('has-changes'));
  });

  // 日期/时间字段：快捷插入 {{date}} / {{time}}
  panel.querySelectorAll('.dv-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const fid = btn.dataset.fid;
      const template = btn.dataset.template;
      const inp = panel.querySelector(`.dfi[data-fid="${fid}"]`);
      if (!inp || !template) return;
      inp.value = template;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      panel.querySelector('[data-act="save"]')?.classList.add('has-changes');
    });
  });

  // 日期字段下拉：今天 / 明天 / 后天 / N天后
  panel.querySelectorAll('.dv-sel').forEach(sel => {
    sel.addEventListener('change', () => {
      const fid = sel.dataset.fid;
      const template = sel.value;
      const inp = panel.querySelector(`.dfi[data-fid="${fid}"]`);
      if (!inp || !template) return;
      inp.value = template;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      panel.querySelector('[data-act="save"]')?.classList.add('has-changes');
      sel.value = '';
    });
  });
  panel.querySelector(`#ptxt-${preset.id}`)?.addEventListener('input', () => {
    panel.querySelector('[data-act="save"]')?.classList.add('has-changes');
  });

  // Shared field toggle
  panel.querySelectorAll('.sf-use-shared').forEach(cb => {
    cb.addEventListener('change', () => {
      const fid = cb.dataset.fid;
      const dfield = cb.closest('.dfield');
      const inp = dfield?.querySelector(`.dfi[data-fid="${fid}"]`);
      const saveBtn = panel.querySelector('[data-act="save"]');
      if (!inp) return;
      const sharedValues = profile.sharedValues || {};
      if (cb.checked) {
        // Enable shared mode: remember the custom value being replaced
        inp.dataset.orig = inp.value;
        dfield?.classList.add('dfield-shared');
        inp.classList.add('dfi-shared');
        inp.setAttribute('readonly', '');
        inp.value = sharedValues[fid] ?? '';
      } else {
        // Disable shared mode: restore the original custom value
        dfield?.classList.remove('dfield-shared');
        inp.classList.remove('dfi-shared');
        inp.removeAttribute('readonly');
        inp.value = inp.dataset.orig || '';
      }
      saveBtn?.classList.add('has-changes');
    });
  });

  // 展开/收起「可选字段」列表
  panel.querySelectorAll('.show-available-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const wrap = panel.querySelector('.available-wrap');
      if (!wrap) return;
      const isHidden = wrap.style.display === 'none';
      wrap.style.display = isHidden ? '' : 'none';
      btn.textContent = isHidden ? '▲ 收起字段列表' : `＋ 添加字段（${(profile.fields || []).filter(f => !preset.data.hasOwnProperty(f.id)).length}）`;
    });
  });

  // 从可选字段中添加字段到当前预设
  panel.querySelectorAll('.available-fields .dfield.available').forEach(item => {
    item.addEventListener('click', () => {
      const fid = item.dataset.fid;
      if (!preset.data) preset.data = {};
      // 保留当前输入框中的值，避免重新渲染时丢失已填写内容
      const currentData = _collectDetailData(panel, profile);
      Object.assign(preset.data, currentData);
      preset.data[fid] = '';
      _rerenderDetail(panel, preset, profile);
      panel.querySelector('[data-act="save"]')?.classList.add('has-changes');
    });
  });

  // 从已选字段中移除字段
  panel.querySelectorAll('.remove-field').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fid = btn.dataset.fid;
      // 保留当前输入框中的值
      const currentData = _collectDetailData(panel, profile);
      Object.assign(preset.data, currentData);
      delete preset.data[fid];
      _rerenderDetail(panel, preset, profile);
      panel.querySelector('[data-act="save"]')?.classList.add('has-changes');
    });
  });

  // 自动填充控件在首次访问配置页签时绑定一次。

  // ✨ Fill — only current panel values, stopPropagation to prevent double fire
  panel.querySelector('[data-act="use"]')?.addEventListener('click', e => {
    e.stopPropagation();
    e.stopImmediatePropagation();
    const data = _collectDetailData(panel, profile);
    fillWithData(profile, data);
  });

  // 💾 Save
  panel.querySelector('[data-act="save"]')?.addEventListener('click', async e => {
    e.stopPropagation();
    const name  = panel.querySelector(`#dn-${preset.id}`)?.value.trim();
    const tags  = panel.querySelector(`#dt-${preset.id}`)?.value.split(',').map(t=>t.trim()).filter(Boolean);
    const data  = _collectDetailData(panel, profile);
    if (panel._collectAutoFill) preset.autoFill = panel._collectAutoFill();
    // 保留切换共享字段前的原始自定义值，便于取消共享时恢复
    const origMap = {};
    panel.querySelectorAll('.dfi[data-orig][data-fid]').forEach(inp => {
      origMap[inp.dataset.fid] = inp.dataset.orig || '';
    });
    const p = profile.presets.find(x => x.id===preset.id);
    if (p) {
      p.name=name||p.name; p.tags=tags; p.data=data; p.autoFill=preset.autoFill;
      p.__origValues = { ...(p.__origValues || {}), ...origMap };
    }
    await saveProfiles();
    panel.querySelector('[data-act="save"]')?.classList.remove('has-changes');
    renderPresets();
    showToast('💾 预设已保存', 'success');
  });

  // ⭐ Set default
  panel.querySelector('[data-act="def"]')?.addEventListener('click', async e => {
    e.stopPropagation();
    setGlobalDefault(profile.id, preset.id);
    await saveProfiles(); renderPresets();
    showToast('⭐ 已设为全局默认', 'success');
  });

  // 📋 Copy — 复制字段文本信息到剪贴板（仅复制已选字段）
  panel.querySelector('[data-act="copy"]')?.addEventListener('click', async e => {
    e.stopPropagation();
    const currentData = _collectDetailData(panel, profile);
    const fields = profile.fields || [];
    const lines = fields
      .filter(f => currentData.hasOwnProperty(f.id))
      .map(f => {
        const val = currentData[f.id] ?? '';
        return val ? `${f.name}：${val}` : null;
      })
      .filter(Boolean);
    const text = lines.join('\n');
    if (!text) { showToast('⚠️ 暂无可复制的内容', 'warning'); return; }
    try {
      await navigator.clipboard.writeText(text);
      showToast('📋 已复制到剪贴板', 'success');
    } catch (err) {
      // fallback
      const ta = document.createElement('textarea');
      ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      showToast('📋 已复制到剪贴板', 'success');
    }
  });

  // 🗑️ Delete
  panel.querySelector('[data-act="del"]')?.addEventListener('click', async e => {
    e.stopPropagation();
    if (!confirm(`确定删除预设「${preset.name}」？`)) return;
    profile.presets = profile.presets.filter(p=>p.id!==preset.id);
    await saveProfiles(); renderPresets();
    showToast('🗑️ 已删除', 'info');
  });
};

// ── Collect data from active detail tab ────────
function _collectDetailData(panel, profile) {
  const active = panel.querySelector('.dtab-panel.active');
  if (active?.dataset.dtabp === 'text') {
    const ta = active.querySelector('textarea');
    if (ta) return _parseTextToData(ta.value, profile);
  }
  const data = {};
  panel.querySelectorAll('.dfi[data-fid]').forEach(inp => {
    const fid = inp.dataset.fid;
    const cb = panel.querySelector(`.sf-use-shared[data-fid="${fid}"]`);
    if (cb?.checked) {
      data[fid] = buildSharedRef(fid);
    } else {
      data[fid] = inp.value;
    }
  });
  return data;
}

// ════════════════════════════════════════════
//  自动化管理 (Flows)
//  数据结构存储在 chrome.storage.local 的 flows 字段
//  每条流程：{ id, name, steps: [{type, selector/presetId/profileId/ms, wait/delay}] }
// ════════════════════════════════════════════
let flows = [];

async function loadFlows() {
  const { flows: f } = await chrome.storage.local.get('flows');
  flows = f || [];
}

async function saveFlows() {
  await chrome.storage.local.set({ flows });
}

function renderFlows() {
  const list  = document.getElementById('flow-list');
  const empty = document.getElementById('flow-empty');
  if (!list) return;

  if (!flows.length) {
    list.innerHTML = '';
    if (empty) empty.style.display = '';
    return;
  }
  if (empty) empty.style.display = 'none';

  list.innerHTML = flows.map((flow, fi) => `
    <div class="flow-card" data-fid="${escAttr(flow.id)}">
      <div class="flow-card-hd" data-fid="${escAttr(flow.id)}">
        <div class="flow-hd-l">
          <div class="flow-ico">⚡</div>
          <div>
            <div class="flow-name">${esc(flow.name)}</div>
            <div class="flow-desc">${flow.steps.length} 个步骤</div>
          </div>
        </div>
        <div class="flow-acts">
          <button class="btn btn-ok btn-sm flow-run" data-fid="${escAttr(flow.id)}">▶ 运行</button>
          <button class="bico flow-set-default" data-fid="${escAttr(flow.id)}" title="${flow.isDefault ? '取消默认' : '设为默认'}">${flow.isDefault ? '⭐' : '☆'}</button>
          <button class="bico flow-toggle" data-fid="${escAttr(flow.id)}" title="展开编辑">▼</button>
        </div>
      </div>
      <div class="flow-detail" id="fd-${escAttr(flow.id)}"></div>
    </div>
  `).join('');

  // 运行
  list.querySelectorAll('.flow-run').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const flow = flows.find(f => f.id === btn.dataset.fid);
      if (!flow) return;
      try {
        const tab = await getTargetTab();
        if (!tab?.id) { showToast('无法获取当前页面', 'error'); return; }
        await ensureContentScript(tab.id);
        await chrome.tabs.sendMessage(tab.id, { action: 'runFlow', flow: { id: flow.id, name: flow.name, steps: enrichFlowSteps(flow.steps) } });
        showToast(`⚡ 流程「${flow.name}」已启动`, 'success');
      } catch (e) { showToast('运行失败：' + e.message, 'error'); }
    });
  });

  // 设置/取消默认流程
  list.querySelectorAll('.flow-set-default').forEach(btn => {
    btn.addEventListener('click', async e => {
      e.stopPropagation();
      const fid = btn.dataset.fid;
      const target = flows.find(f => f.id === fid);
      if (!target) return;
      const willDefault = !target.isDefault;
      flows.forEach(f => f.isDefault = (f.id === fid) && willDefault);
      await saveFlows();
      renderFlows();
      showToast(willDefault ? '⭐ 已设为默认流程' : '已取消默认流程', 'success');
    });
  });

  // 点击卡片头部展开/收起（与右侧下拉箭头效果一致）
  list.querySelectorAll('.flow-card-hd').forEach(hd => {
    hd.addEventListener('click', e => {
      if (e.target.closest('.flow-acts')) return;
      const btn = hd.querySelector('.flow-toggle');
      if (btn) btn.click();
    });
  });

  // 展开编辑
  list.querySelectorAll('.flow-toggle').forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      const fid   = btn.dataset.fid;
      const panel = document.getElementById(`fd-${fid}`);
      const open  = panel.classList.contains('open');
      list.querySelectorAll('.flow-detail.open').forEach(p => { p.classList.remove('open'); p.innerHTML=''; });
      list.querySelectorAll('.flow-toggle').forEach(b => b.textContent='▼');
      if (!open) {
        const flow = flows.find(f => f.id === fid);
        if (flow) {
          panel.innerHTML = buildFlowDetail(flow);
          panel.classList.add('open');
          btn.textContent = '▲';
          bindFlowDetail(panel, flow);
        }
      }
    });
  });
}

function buildFlowDetail(flow) {
  const stepsHTML = flow.steps.map((step, si) => buildStepHTML(step, si)).join('');
  const profileOpts = profiles.map(p => `<option value="${escAttr(p.id)}">${esc(p.name)}</option>`).join('');

  return `
    <div style="padding:12px;">
      <div class="flow-meta-row">
        <input class="inp" id="fn-${escAttr(flow.id)}" value="${escAttr(flow.name)}" placeholder="流程名称" style="flex:1;">
      </div>
      <div class="step-list" id="sl-${escAttr(flow.id)}">${stepsHTML}</div>
      <button class="add-step-btn" id="add-step-${escAttr(flow.id)}">＋ 添加步骤</button>
      <div class="flow-acts-bar">
        <button class="flow-run-btn" data-fid="${escAttr(flow.id)}">▶ 运行流程</button>
        <button class="btn btn-p btn-sm" data-act="save-flow" data-fid="${escAttr(flow.id)}">💾 保存</button>
        <button class="btn btn-err btn-sm" data-act="del-flow" data-fid="${escAttr(flow.id)}">🗑️ 删除</button>
      </div>
    </div>`;
}

function buildStepHTML(step, si) {
  const typeOpts = [
    { v:'click',   l:'🖱️ 点击元素' },
    { v:'fill',    l:'✏️ 填充预设' },
    { v:'wait',    l:'⏳ 等待延迟' },
    { v:'waitFor', l:'👁️ 等待元素出现' },
  ].map(o => `<option value="${escAttr(o.v)}"${step.type===o.v?' selected':''}>${o.l}</option>`).join('');

  let cfg = '';
  if (step.type === 'click') {
    cfg = `
      <div class="step-cfg">
        <div style="display:flex;gap:5px;">
          <input class="step-inp step-sel" style="flex:1;" placeholder="CSS 选择器（如：#submit-btn）" value="" data-si="${si}">
          <button class="btn btn-g btn-sm step-pick" title="点击拾取目标元素">🎯</button>
          <button class="btn btn-ok btn-sm step-test-click" title="在当前页面测试点击该元素">▶ 测试</button>
        </div>
        <div class="step-row">
          <span class="step-lbl">点击后等待</span>
          <input class="step-inp" type="number" style="width:70px;" placeholder="300" value="${escAttr(step.wait ?? 300)}" data-key="wait">
          <span class="step-lbl">ms</span>
        </div>
      </div>`;
  } else if (step.type === 'fill') {
    const profileSel = profiles.map(p => `<option value="${escAttr(p.id)}"${step.profileId===p.id?' selected':''}>${esc(p.name)}</option>`).join('');
    const activeP = profiles.find(p => p.id === step.profileId) || profiles[0];
    const presetSel = (activeP?.presets||[]).map(p => `<option value="${escAttr(p.id)}"${step.presetId===p.id?' selected':''}>${esc(p.name)}</option>`).join('');
    cfg = `
      <div class="step-cfg">
        <select class="step-inp step-profile-sel" data-key="profileId">
          ${profileSel}
        </select>
        <select class="step-inp step-preset-sel" data-key="presetId">
          ${presetSel || '<option value="">（无预设）</option>'}
        </select>
        <div class="step-row">
          <span class="step-lbl">填充后延迟</span>
          <input class="step-inp" type="number" style="width:70px;" placeholder="200" value="${escAttr(step.delay ?? 200)}" data-key="delay">
          <span class="step-lbl">ms</span>
        </div>
      </div>`;
  } else if (step.type === 'wait') {
    cfg = `
      <div class="step-cfg">
        <div class="step-row">
          <span class="step-lbl">等待时长</span>
          <input class="step-inp" type="number" style="width:90px;" placeholder="500" value="${escAttr(step.ms ?? 500)}" data-key="ms">
          <span class="step-lbl">ms</span>
        </div>
      </div>`;
  } else if (step.type === 'waitFor') {
    cfg = `
      <div class="step-cfg">
        <div style="display:flex;gap:5px;">
          <input class="step-inp step-sel" style="flex:1;" placeholder="CSS 选择器（如：.modal-confirm）" value="" data-si="${si}">
          <button class="btn btn-g btn-sm step-pick" title="拾取目标元素">🎯</button>
        </div>
        <div class="step-row">
          <span class="step-lbl">最长等待</span>
          <input class="step-inp" type="number" style="width:90px;" placeholder="5000" value="${escAttr(step.timeout ?? 5000)}" data-key="timeout">
          <span class="step-lbl">ms</span>
        </div>
      </div>`;
  }

  return `
    <div class="step-item" data-si="${si}">
      <div class="step-drag" title="拖动排序" draggable="true">⋮⋮</div>
      <div class="step-num">${si+1}</div>
      <div class="step-body">
        <select class="step-type-sel" data-si="${si}">${typeOpts}</select>
        ${cfg}
      </div>
      <button class="bico d step-del" data-si="${si}">✕</button>
    </div>`;
}

function bindFlowDetail(panel, flow) {
  const slId = `sl-${flow.id}`;

  // 渲染后用 JS 回填选择器，避免含引号/反斜杠的选择器在 HTML value 属性中被截断
  function refillSelectors() {
    panel.querySelectorAll('.step-sel').forEach(inp => {
      const si = parseInt(inp.dataset.si);
      if (!isNaN(si) && flow.steps[si]) {
        inp.value = flow.steps[si].selector || '';
      }
    });
  }
  refillSelectors();

  // step type change → re-render that step
  function rebindSteps() {
    panel.querySelectorAll('.step-type-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const si = parseInt(sel.dataset.si, 10);
        // ★ 先收集当前 DOM 中所有步骤，避免重新渲染时丢失其他步骤已拾取的内容
        flow.steps = collectSteps();
        // 保留旧步骤的其它字段（如 click 的 selector、wait），切换回原类型时数据仍在
        flow.steps[si] = { ...(flow.steps[si] || {}), type: sel.value };
        const list = document.getElementById(slId);
        if (list) {
          list.innerHTML = flow.steps.map((s,i) => buildStepHTML(s,i)).join('');
          refillSelectors();
          rebindSteps();
        }
      });
    });

    // profile change → reload presets
    panel.querySelectorAll('.step-profile-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const item = sel.closest('.step-item');
        const si = item ? parseInt(item.dataset.si, 10) : -1;
        if (si > -1 && flow.steps[si]) flow.steps[si].profileId = sel.value;
        const activeP = profiles.find(p => p.id === sel.value);
        const presetSel = sel.closest('.step-cfg').querySelector('.step-preset-sel');
        if (presetSel && activeP) {
          presetSel.innerHTML = activeP.presets.map(p =>
            `<option value="${escAttr(p.id)}">${esc(p.name)}</option>`).join('');
        }
      });
    });

    // preset change
    panel.querySelectorAll('.step-preset-sel').forEach(sel => {
      sel.addEventListener('change', () => {
        const item = sel.closest('.step-item');
        const si = item ? parseInt(item.dataset.si, 10) : -1;
        if (si > -1 && flow.steps[si]) flow.steps[si].presetId = sel.value;
      });
    });

    // click / waitFor step picker
    panel.querySelectorAll('.step-pick').forEach(btn => {
      btn.addEventListener('click', async () => {
        const item = btn.closest('.step-item');
        const si = item ? parseInt(item.dataset.si) : -1;
        const input = btn.parentElement?.querySelector('.step-sel');
        if (!input) return;
        // ★ 拾取前先持久化当前流程：否则 popup 关闭后新步骤会丢失，
        //   重启 popup 也无法将拾取结果回填到正确的步骤
        const nameInput = panel.querySelector(`#fn-${flow.id}`);
        flow.name = nameInput?.value.trim() || flow.name;
        flow.steps = collectSteps();
        await saveFlows();
        startPicker({ mode: 'flow', flowId: flow.id, stepIndex: si, inputEl: input });
      });
    });

    // 测试点击元素
    panel.querySelectorAll('.step-test-click').forEach(btn => {
      btn.addEventListener('click', async () => {
        const input = btn.parentElement?.querySelector('.step-sel');
        const selector = input?.value.trim();
        if (!selector) { showToast('请先填写 CSS 选择器', 'warning'); return; }
        try {
          const tab = await getTargetTab();
          if (!tab?.id) { showToast('无法获取当前页面', 'error'); return; }
          await ensureContentScript(tab.id);
          await chrome.tabs.sendMessage(tab.id, { action: 'testClick', selector });
        } catch (e) { showToast('测试点击失败：' + e.message, 'error'); }
      });
    });

    // delete step
    panel.querySelectorAll('.step-del').forEach(btn => {
      btn.addEventListener('click', () => {
        const si = parseInt(btn.dataset.si, 10);
        if (!(si >= 0)) return;
        // ★ 先收集当前 DOM 中所有步骤，避免删除重新渲染时丢失已拾取的内容
        flow.steps = collectSteps();
        flow.steps.splice(si, 1);
        const list = document.getElementById(slId);
        if (list) {
          list.innerHTML = flow.steps.map((s,i) => buildStepHTML(s,i)).join('');
          refillSelectors();
          rebindSteps();
        }
      });
    });

    setupDragSort();
  }
  rebindSteps();

  // 步骤拖拽排序：仅拖动 ⋮⋮ 手柄触发
  function setupDragSort() {
    const list = document.getElementById(slId);
    if (!list) return;

    let dragSrcEl = null;
    let dragSrcIndex = -1;

    // 仅在手柄上触发 dragstart
    list.querySelectorAll('.step-drag').forEach(handle => {
      handle.addEventListener('dragstart', e => {
        const item = handle.closest('.step-item');
        if (!item) return;
        dragSrcEl = item;
        dragSrcIndex = parseInt(item.dataset.si);
        item.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(dragSrcIndex));
      });
    });

    list.querySelectorAll('.step-item').forEach(item => {
      item.addEventListener('dragend', () => {
        item.classList.remove('dragging');
        list.querySelectorAll('.step-item').forEach(i => i.classList.remove('drag-over'));
        dragSrcEl = null;
        dragSrcIndex = -1;
      });

      item.addEventListener('dragover', e => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (!dragSrcEl || item === dragSrcEl) return;
        list.querySelectorAll('.step-item').forEach(i => i.classList.remove('drag-over'));
        item.classList.add('drag-over');
      });

      item.addEventListener('dragleave', () => {
        item.classList.remove('drag-over');
      });

      item.addEventListener('drop', e => {
        e.preventDefault();
        if (!dragSrcEl || item === dragSrcEl) return;
        const dropIndex = parseInt(item.dataset.si);
        if (isNaN(dragSrcIndex) || isNaN(dropIndex) || dragSrcIndex === dropIndex) return;

        const items = [...list.querySelectorAll('.step-item')];
        if (dragSrcIndex < dropIndex) {
          items[dropIndex].after(dragSrcEl);
        } else {
          items[dropIndex].before(dragSrcEl);
        }

        // 同步 data-si 和序号显示
        list.querySelectorAll('.step-item').forEach((it, idx) => {
          it.dataset.si = idx;
          const num = it.querySelector('.step-num');
          if (num) num.textContent = idx + 1;
        });

        list.querySelectorAll('.step-item').forEach(i => i.classList.remove('drag-over'));

        // 同步内存顺序：防止未保存时切换类型/删除导致顺序被重置
        flow.steps = collectSteps();
      });
    });
  }

  // add step
  panel.querySelector(`#add-step-${flow.id}`)?.addEventListener('click', () => {
    // ★ 先收集当前 DOM 中的步骤，避免重新渲染后之前已填入的选择器丢失
    flow.steps = collectSteps();
    flow.steps.push({ type: 'click', selector: '', wait: 300 });
    const list = document.getElementById(slId);
    if (list) {
      list.innerHTML = flow.steps.map((s,i) => buildStepHTML(s,i)).join('');
      refillSelectors();
      rebindSteps();
    }
  });

  // collect steps from DOM — 保留所有存在的字段，避免切换步骤类型后原类型数据丢失
  function collectSteps() {
    return [...panel.querySelectorAll('.step-item')].map(item => {
      const type = item.querySelector('.step-type-sel')?.value || 'click';
      const step = { type };
      const selInp = item.querySelector('.step-sel');
      if (selInp) step.selector = selInp.value.trim();
      const waitInp = item.querySelector('[data-key="wait"]');
      if (waitInp) step.wait = parseInt(waitInp.value || '300');
      const profileIdInp = item.querySelector('[data-key="profileId"]');
      if (profileIdInp) step.profileId = profileIdInp.value || profiles[0]?.id;
      const presetIdInp = item.querySelector('[data-key="presetId"]');
      if (presetIdInp) step.presetId = presetIdInp.value || '';
      const delayInp = item.querySelector('[data-key="delay"]');
      if (delayInp) step.delay = parseInt(delayInp.value || '200');
      const msInp = item.querySelector('[data-key="ms"]');
      if (msInp) step.ms = parseInt(msInp.value || '500');
      const timeoutInp = item.querySelector('[data-key="timeout"]');
      if (timeoutInp) step.timeout = parseInt(timeoutInp.value || '5000');
      return step;
    });
  }

  // save
  panel.querySelector('[data-act="save-flow"]')?.addEventListener('click', async () => {
    const nameInput = panel.querySelector(`#fn-${flow.id}`);
    const name = nameInput?.value.trim();
    if (!name) {
      showToast('⚠️ 请输入流程名称', 'warning');
      nameInput?.focus();
      return;
    }
    flow.name  = name;
    flow.steps = collectSteps();
    try {
      await saveFlows();
      showToast('💾 流程已保存', 'success');
      renderFlows();
      // 保存后保持当前流程处于展开编辑状态，避免用户误以为未保存
      const list = document.getElementById('flow-list');
      const toggleBtn = list?.querySelector(`.flow-toggle[data-fid="${flow.id}"]`);
      if (toggleBtn) toggleBtn.click();
    } catch (e) {
      showToast('❌ 流程保存失败：' + e.message, 'error');
    }
  });

  // run
  panel.querySelector('.flow-run-btn')?.addEventListener('click', async () => {
    flow.steps = collectSteps();
    const tab = await getTargetTab();
    if (!tab?.id) { showToast('无法获取当前页面', 'error'); return; }
    try {
      await ensureContentScript(tab.id);
      await chrome.tabs.sendMessage(tab.id, { action: 'runFlow', flow: { id: flow.id, name: flow.name, steps: enrichFlowSteps(flow.steps) } });
      showToast(`⚡ 流程「${flow.name}」已启动`, 'success');
    } catch (e) { showToast('运行失败：' + e.message, 'error'); }
  });

  // delete
  panel.querySelector('[data-act="del-flow"]')?.addEventListener('click', async () => {
    if (!confirm(`确定删除流程「${flow.name}」？`)) return;
    flows = flows.filter(f => f.id !== flow.id);
    await saveFlows();
    renderFlows();
    showToast('🗑️ 已删除', 'info');
  });
}
