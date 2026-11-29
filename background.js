/**
 * background.js — Service Worker
 * 字段填充 · Universal Field Filler v1.4.9
 * 洛 - 愿执一生笔，画汝眉上柳...
 *
 * ★ v1.4.9 修复：
 *   - 右键菜单 title 不能含 emoji，改为纯文字（emoji 导致创建失败）
 *   - 右键菜单在 onInstalled + onStartup 双重注册确保生效
 *   - 新增 pickerHover 消息：content.js 实时发回悬停元素信息，存入 storage 供 popup 轮询
 */
'use strict';

// ══════════════════════════════════════════════
//  Default Profile (已注释掉，不再默认创建 Redmine 示例配置)
// ══════════════════════════════════════════════
/* const DEFAULT_PROFILE = {
  id: 'profile-default', name: 'Redmine', isActive: true, tags: ['redmine'],
  fields: [
    { id:'field-soc',      name:'SoC 版本',    selector:'#issue_custom_field_values_1102', type:'text',   fullWidth:0 },
    { id:'field-mcu',      name:'MCU 版本',    selector:'#issue_custom_field_values_1103', type:'text',   fullWidth:0 },
    { id:'field-unified',  name:'统合版本',     selector:'#issue_custom_field_values_1101', type:'text',   fullWidth:0 },
    { id:'field-subject',  name:'主题',         selector:'#issue_subject',                  type:'text',   fullWidth:1 },
    { id:'field-phase',    name:'测试实施阶段', selector:'#issue_custom_field_values_1569', type:'select', fullWidth:0 },
    { id:'field-func',     name:'功能分类',     selector:'#issue_custom_field_values_1552', type:'select', fullWidth:0 },
    { id:'field-level',    name:'等级',         selector:'#issue_custom_field_values_45',   type:'select', fullWidth:0 },
    { id:'field-target',   name:'解决节点',     selector:'#issue_custom_field_values_1565', type:'select', fullWidth:0 },
    { id:'field-activity', name:'测试活动分类', selector:'#issue_custom_field_values_157',  type:'select', fullWidth:0 },
  ],
  sharedValues: {},
  presets: []
}; */

// ══════════════════════════════════════════════
//  Shared Field Resolution
// ══════════════════════════════════════════════
function resolveSharedValues(config, sharedValues) {
  if (!config || typeof config !== 'object') return config;
  const resolved = {};
  for (const [fid, val] of Object.entries(config)) {
    if (typeof val === 'string' && val.includes('{{shared:')) {
      resolved[fid] = val.replace(/\{\{shared:([^}]+)\}\}/g, (_, sid) => {
        if (!sharedValues) return '';
        // 兼容旧格式 sharedFields 数组
        if (Array.isArray(sharedValues)) {
          const sf = sharedValues.find(s => s.id === sid);
          return sf ? sf.value : '';
        }
        return sharedValues[sid] !== undefined ? sharedValues[sid] : '';
      });
    } else {
      resolved[fid] = val;
    }
  }
  return resolved;
}

// ══════════════════════════════════════════════
//  Fill Helper (hotkey & context menu)
// ══════════════════════════════════════════════
async function sendToContent(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (error) {
    const reason = (error && error.message) || '';
    // 仅连接不存在时注入；业务错误不重复执行填充。
    if (!/receiving end does not exist|could not establish connection/i.test(reason)) throw error;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] });
    } catch (injectError) {
      // ★ DEL-4：注入失败（chrome://、商店页等受保护页面）单独标记，
      // 调用方据此使用“无法注入”而非“页面未响应”的文案。
      const wrapped = new Error((injectError && injectError.message) || 'content script injection failed');
      wrapped.uffInjectionFailed = true;
      throw wrapped;
    }
    return chrome.tabs.sendMessage(tabId, message);
  }
}

// 取一个「普通窗口」的当前标签页。热键/右键在拥有扩展弹出窗口（type:popup）时
// 若直接用 currentWindow，可能拿到扩展自己的 popup.html 标签页而注入失败。
async function getActiveNormalTab() {
  try {
    const win = await chrome.windows.getLastFocused();
    if (win && win.type === 'normal' && win.id != null) {
      const [tab] = await chrome.tabs.query({ active: true, windowId: win.id });
      if (tab && tab.id) return tab;
    }
  } catch (_) {}
  // 最近聚焦的是扩展弹窗时，退回所有普通窗口中最近聚焦的当前标签
  const wins = await chrome.windows.getAll({ populate: true }).catch(() => []);
  for (const win of wins) {
    if (win.type !== 'normal') continue;
    const tab = (win.tabs || []).find(t => t.active);
    if (tab && tab.id) return tab;
  }
  return null;
}

// chrome.storage.session 在旧版内核可能缺失，统一兜底
const popupWindowStore = {
  async get() {
    try {
      if (!chrome.storage.session) return null;
      const data = await chrome.storage.session.get('__uffPopupWindowId');
      return data.__uffPopupWindowId ?? null;
    } catch (_) { return null; }
  },
  async set(id) {
    try { if (chrome.storage.session) await chrome.storage.session.set({ __uffPopupWindowId: id }); } catch (_) {}
  },
  async clear() {
    try { if (chrome.storage.session) await chrome.storage.session.remove('__uffPopupWindowId'); } catch (_) {}
  }
};

// 判断两次 URL 的 origin 与 pathname 是否一致（jumpFill 防跳页误填，FX-08）
// pathname 归一化尾部斜杠（/form 与 /form/ 视为同页，避免服务端跳转误放弃）
function samePage(urlA, urlB) {
  try {
    const a = new URL(urlA), b = new URL(urlB);
    const pa = a.pathname.replace(/\/+$/, '') || '/';
    const pb = b.pathname.replace(/\/+$/, '') || '/';
    return a.origin === b.origin && pa === pb;
  } catch (_) { return false; }
}

async function doFillActiveProfile(tabId) {
  const { profiles } = await chrome.storage.local.get('profiles');
  const profileList = Array.isArray(profiles) ? profiles : [];
  const active = profileList.find(p => p && typeof p === 'object' && p.isActive) || profileList.find(p => p && typeof p === 'object');
  // 错误反馈：无激活 Profile 时通过 content.js 显示 Toast
  if (!active) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(() => {});
      await chrome.tabs.sendMessage(tabId, { action: 'showToast', msg: '⚠️ 无激活 Profile，请先在扩展弹窗中创建', type: 'error' }).catch(() => {});
    } catch (_) {}
    return false;
  }
  // ★ FX-08：presets / fields 前加 Array.isArray 兜底，避免畸形数据抛错
  const presets = Array.isArray(active.presets) ? active.presets : [];
  // 全局唯一默认预设：跨所有 Profile 查找 isDefault（与 popup 的 getGlobalDefault 一致）；
  // 找不到时回退到激活 Profile 的第一个预设。
  let srcProfile = null, preset = null;
  for (const p of profileList) {
    const list = p && typeof p === 'object' && Array.isArray(p.presets) ? p.presets : [];
    const d = list.find(x => x && x.isDefault);
    if (d) { srcProfile = p; preset = d; break; }
  }
  if (!preset) {
    srcProfile = active;
    preset = presets.find(p => p && p.isDefault) || presets[0];
  }
  if (!preset) {
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content.js'] }).catch(() => {});
      await chrome.tabs.sendMessage(tabId, { action: 'showToast', msg: '⚠️ 无默认预设，请先在扩展弹窗中配置', type: 'error' }).catch(() => {});
    } catch (_) {}
    return false;
  }
  const fieldMap = {};
  (Array.isArray(srcProfile.fields) ? srcProfile.fields : []).forEach(f => {
    if (f && f.id && f.selector) fieldMap[f.id] = { selector: f.selector, type: f.type };
  });
  const config = resolveSharedValues(preset.data || {}, srcProfile.sharedValues);
  // ★ FX-08：注入/发送失败不静默 —— sendToContent 按需注入，失败由下方 catch 统一 Toast
  try {
    await sendToContent(tabId, { action: 'fillDirect', config, fieldMap });
    return true;
  } catch (e) {
    console.warn('[UFF] fill failed:', e.message);
    // ★ DEL-4：注入失败与连接/业务失败区分文案，避免对受保护页面给出“刷新重试”的误导
    const toastMsg = e && e.uffInjectionFailed
      ? '⚠️ 无法注入填充脚本（页面可能受浏览器保护）'
      : '⚠️ 填充失败：页面未响应，请刷新后重试';
    await chrome.tabs.sendMessage(tabId, { action: 'showToast', msg: toastMsg, type: 'error' }).catch(() => {});
    return false;
  }
}

// ══════════════════════════════════════════════
//  Context Menu — plain text title only (no emoji), use 'all' contexts
// ══════════════════════════════════════════════
// ★ FX-08：模块级 promise 链，串行化 setupContextMenu / rebuildMenu 调用
let _menuChain = Promise.resolve();

function setupContextMenu() {
  const run = async () => {
    // removeAll/create 使用 callback API；显式等待可避免并发启动时菜单重建竞态，
    // 也让 Service Worker 在异步操作完成前保持活动。
    const { contextMenuEnabled = true } = await chrome.storage.local.get('contextMenuEnabled');
    await new Promise(resolve => chrome.contextMenus.removeAll(() => resolve()));
    if (!contextMenuEnabled) return;
    await new Promise(resolve => {
      chrome.contextMenus.create({
        id: 'uff-fill',
        title: '字段填充',
        contexts: ['all']   // 'all' ensures it shows on right-click anywhere
      }, () => {
        if (chrome.runtime.lastError) {
          console.error('[UFF] menu create error:', chrome.runtime.lastError.message);
        }
        resolve();
      });
    });
  };
  const p = _menuChain.then(run, run);
  _menuChain = p.catch(() => {});
  return p;
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab?.id) return;
  if (info.menuItemId === 'uff-fill') {
    await doFillActiveProfile(tab.id);
  }
});

// 配置窗口关掉后清理记录，下次重新创建
chrome.windows.onRemoved.addListener(async (windowId) => {
  if ((await popupWindowStore.get()) === windowId) await popupWindowStore.clear();
});

// ══════════════════════════════════════════════
//  Install / Update / Startup
// ══════════════════════════════════════════════
chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await setupContextMenu();
  if (reason === 'install') {
    await chrome.storage.local.set({ profiles: [], theme: 'auto', contextMenuEnabled: true });
    console.log('[UFF] v1.4.9 installed');
  } else if (reason === 'update') {
    await migrateData();
    console.log('[UFF] v1.4.9 updated');
  }
});

chrome.runtime.onStartup.addListener(async () => {
  await setupContextMenu();
});

// ══════════════════════════════════════════════
//  Data Migration
// ══════════════════════════════════════════════
async function migrateData() {
  const data = await chrome.storage.local.get(['profiles', 'fieldConfig', 'presets', 'currentConfig', 'theme', 'contextMenuEnabled']);
  // 仅当 profiles 键完全不存在时才迁移；空数组视为已初始化的合法状态
  if (Array.isArray(data.profiles)) return;
  const profile = { id: 'profile-migrated', name: '默认', isActive: true, tags: [], fields: [], sharedValues: {}, presets: [] };
  if (Array.isArray(data.fieldConfig) && data.fieldConfig.length) {
    profile.fields = data.fieldConfig.filter(f => f && typeof f === 'object').map(f => ({
      id: f.id || 'f-' + Math.random().toString(36).slice(2),
      name: f.name || f.id || '字段', selector: f.selector || '', type: f.type || 'text', fullWidth: 0
    }));
  }
  if (Array.isArray(data.presets) && data.presets.length) {
    profile.presets = data.presets.filter(p => p && typeof p === 'object').map(p => ({
      id: p.id || ('preset-' + Date.now() + Math.random().toString(36).slice(2)),
      name: p.name || '预设', data: p.data || p.config || {},
      tags: Array.isArray(p.tags) ? p.tags : [], isDefault: p.isDefault === true, createdAt: p.createdAt || Date.now()
    }));
  }
  // ★ FX-08：currentConfig 数据不丢 —— 并入 presets（迁移的配置，isDefault）
  if (data.currentConfig && typeof data.currentConfig === 'object' && Object.keys(data.currentConfig).length && !profile.presets.some(p => p.isDefault)) {
    profile.presets.unshift({ id: 'preset-migrated', name: '迁移的配置', data: data.currentConfig, tags: [], isDefault: true, createdAt: Date.now() });
  }
  const patch = { profiles: [profile] };
  // ★ FX-08：contextMenuEnabled 仅在从未设置过时默认开启，不覆盖用户选择
  if (data.contextMenuEnabled === undefined) patch.contextMenuEnabled = true;
  // WIP：保留用户主题，不被迁移覆盖
  if (typeof data.theme === 'string') patch.theme = data.theme;
  await chrome.storage.local.set(patch);
  // ★ FX-08：迁移成功后清理旧 key（fieldConfig / presets / currentConfig）
  await chrome.storage.local.remove(['fieldConfig', 'presets', 'currentConfig']);
}

// ══════════════════════════════════════════════
//  Hotkey
// ══════════════════════════════════════════════
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'quick-fill') return;
  const tab = await getActiveNormalTab();
  if (tab?.id) await doFillActiveProfile(tab.id);
});

// ══════════════════════════════════════════════
//  Message Router
// ══════════════════════════════════════════════
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

  // Real-time hover picker: content sends element info → stored for popup to poll
  if (msg.action === 'pickerHover') {
    // 先读取已有状态，确保确认结果（clicked=true）不会被普通 hover 消息覆盖
    chrome.storage.local.get('__pickerHover', data => {
      const existing = data.__pickerHover || {};
      chrome.storage.local.set({
        __pickerHover: {
          selector: msg.selector,
          type: msg.type,
          label: msg.label,
          clicked: !!msg.clicked || !!existing.clicked,
          ts: Date.now()
        }
      }, () => sendResponse({ ok: true }));
    });
    return true;
  }

  // Picker ended
  if (msg.action === 'pickerEnd') {
    // 延迟清理：给重新打开的 popup 足够时间读取结果
    // 已确认结果保留 30 秒；未确认也保留 3 秒，避免与 pickerHover 写入竞态
    chrome.storage.local.get('__pickerHover', data => {
      const ttl = data.__pickerHover?.clicked ? 30000 : 3000;
      setTimeout(() => chrome.storage.local.remove('__pickerHover'), ttl);
    });
    sendResponse({ ok: true });
    return true;
  }

  if (msg.action === 'rebuildMenu') {
    // ★ FX-08：等菜单重建完成后再响应，避免并发 removeAll/create 竞争
    setupContextMenu().then(() => sendResponse({ ok: true })).catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Check for updates (called from IO panel)
  if (msg.action === 'checkUpdate') {
    // 商店版本由 Chrome/Edge 商店自动更新；github_url 仅供 Popup 的手动更新检查使用。
    sendResponse({ version: chrome.runtime.getManifest().version });
    return true;
  }

  if (msg.action === 'getProfiles') {
    chrome.storage.local.get('profiles', ({ profiles }) => sendResponse({ profiles: profiles || [] }));
    return true;
  }
  if (msg.action === 'saveProfiles') {
    chrome.storage.local.set({ profiles: msg.profiles }, () => sendResponse({ ok: true }));
    return true;
  }
  if (msg.action === 'getTheme') {
    chrome.storage.local.get('theme', ({ theme }) => sendResponse({ theme: theme || 'auto' }));
    return true;
  }
  if (msg.action === 'saveTheme') {
    chrome.storage.local.set({ theme: msg.theme }, () => sendResponse({ ok: true }));
    return true;
  }

  if (msg.action === 'jumpFill') {
    (async () => {
      try {
        const tabId = msg.tabId;
        if (!tabId) return;

        // ★ 修复竞态：先把待填充数据存入 storage，content.js 加载时主动拉取
        // 这样即使自动填充先触发，content.js 也会先看到 pendingJumpFill 并抑制自动填充
        // ★ FX-08：jumpFill 单一消费者 = background（tab complete 后统一填充）；
        //   content 读取 pending 仅用于抑制自动填充，不再自己填充，避免双重填充
        const initTab = await chrome.tabs.get(tabId).catch(() => null);
        // ★ P3：popup 先 tabs.create 再发 jumpFill，此时 tab.url 可能仍为 about:blank，
        //   优先取 pendingUrl 作为 URL 校验基线
        const initUrl = initTab ? (initTab.pendingUrl || initTab.url || '') : '';
        const pendingKey = `__uffJumpFill_${tabId}`;
        await chrome.storage.local.set({
          [pendingKey]: { config: msg.config, fieldMap: msg.fieldMap, url: initUrl, ts: Date.now() }
        });

        const MAX = 20000; let done = false;
        const fill = async () => {
          if (done) return; done = true;
          try {
            // ★ FX-08：填充前校验 URL 的 origin/pathname 与发起时一致，不一致清 pending 并放弃
            const curTab = await chrome.tabs.get(tabId).catch(() => null);
            const curUrl = curTab ? curTab.url : '';
            if (initUrl && (!curUrl || !samePage(initUrl, curUrl))) {
              chrome.storage.local.remove(pendingKey).catch(() => {});
              // ★ P3：放弃填充不得静默 —— 明确日志 + 尽力补一次 Toast
              console.warn('[UFF] jumpFill 放弃：页面地址与发起时不一致', { initUrl, curUrl });
              chrome.tabs.sendMessage(tabId, {
                action: 'showToast',
                msg: '⚠️ 跳转填充已放弃：页面地址与发起时不一致',
                type: 'warning'
              }).catch(() => {});
              return;
            }
            // WIP：sendToContent 按需注入，避免重复执行 content.js
            await sendToContent(tabId, { action: 'fillDirect', config: msg.config, fieldMap: msg.fieldMap });
          } catch (_) {}
          // 清理 pending 数据
          chrome.storage.local.remove(pendingKey).catch(() => {});
        };

        // 先检查当前 tab 状态：若已 complete 则直接填充（避免错过 complete 事件）
        const tab = await chrome.tabs.get(tabId).catch(() => null);
        if (tab && tab.status === 'complete') {
          setTimeout(fill, 300);
        } else {
          const l = (tid, ci) => {
            if (tid === tabId && ci.status === 'complete') {
              chrome.tabs.onUpdated.removeListener(l);
              setTimeout(fill, 600);
            }
          };
          chrome.tabs.onUpdated.addListener(l);
          // 兜底超时
          setTimeout(() => { chrome.tabs.onUpdated.removeListener(l); fill(); }, MAX);
        }
      } catch (_) {}
    })();
    sendResponse({ ok: true });
    return true;
  }

  // ★ content.js 启动时检查是否有 jumpFill 待处理数据（修复与自动填充的竞态）
  if (msg.action === 'checkJumpFill') {
    const tabId = sender.tab?.id;
    if (!tabId) { sendResponse({}); return true; }
    const key = `__uffJumpFill_${tabId}`;
    chrome.storage.local.get(key, (data) => {
      const pending = data[key];
      if (pending && (Date.now() - pending.ts < 60000)) {
        sendResponse({ config: pending.config, fieldMap: pending.fieldMap });
        chrome.storage.local.remove(key).catch(() => {});
      } else {
        if (pending) chrome.storage.local.remove(key).catch(() => {});
        sendResponse({});
      }
    });
    return true;
  }

  // ★ 从 content.js 打开 popup 窗口（避免内容脚本 window.open 被浏览器拦截）
  // 复用同一个配置窗口：多个 popup 会各自持有 profiles 副本，谁后保存谁覆盖，
  // 造成一处的修改被另一处的旧数据冲掉；已存在时只聚焦。
  if (msg.action === 'openPopupWindow') {
    (async () => {
      try {
        const popupWindowId = await popupWindowStore.get();
        if (popupWindowId != null) {
          const win = await chrome.windows.get(popupWindowId).catch(() => null);
          if (win) { await chrome.windows.update(win.id, { focused: true }); return; }
          await popupWindowStore.clear();
        }
        const created = await chrome.windows.create({
          url: chrome.runtime.getURL('popup.html'),
          type: 'popup',
          width: 420,
          height: 640
        });
        if (created && created.id != null) await popupWindowStore.set(created.id);
      } catch (e) {
        console.warn('[UFF] open popup window failed:', e.message);
      }
    })();
    sendResponse({ ok: true });
    return true;
  }

  // ★ content.js 请求显示 Toast（用于 background 触发的提示）
  if (msg.action === 'showToast') {
    // no-op: this is handled by content.js directly; kept for compatibility
    sendResponse({ ok: true });
    return true;
  }
});
