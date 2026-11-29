/* Lightweight data validation and repair for Universal Field Filler. */
(function (root) {
  'use strict';
  var VALID_FIELD_TYPES = ['text', 'textarea', 'select', 'date', 'time', 'checkbox', 'radio'];
  function str(value, fallback) {
    return typeof value === 'string' ? value.trim() : (fallback || '');
  }
  function id(value, fallback) { return str(value, fallback); }
  function object(value) { return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; }
  function tags(value) { return Array.isArray(value) ? value.filter(function (x) { return typeof x === 'string' && x.trim(); }).map(function (x) { return x.trim(); }) : []; }
  function makeId(prefix, index) { return prefix + '-' + Date.now().toString(36) + '-' + index + '-' + Math.random().toString(36).slice(2, 7); }

  function repairField(raw, index, issues) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push('已移除无效字段'); return null; }
    var selector = str(raw.selector);
    if (!selector) { issues.push('已移除缺少 selector 的字段'); return null; }
    var type = VALID_FIELD_TYPES.indexOf(raw.type) >= 0 ? raw.type : 'text';
    if (type !== raw.type) issues.push('字段类型已修复为 text');
    return Object.assign({}, raw, { id: id(raw.id, makeId('field', index)), name: str(raw.name, '字段 ' + (index + 1)), selector: selector, type: type, fullWidth: raw.fullWidth ? 1 : 0 });
  }

  function repairAutoFill(value, issues) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    function delay(ms, fallback) {
      var n = Number(ms);
      return Number.isFinite(n) ? Math.max(0, Math.min(60000, n)) : fallback;
    }
    var rules = (Array.isArray(value.rules) ? value.rules : []).filter(function (rule) {
      return rule && typeof rule === 'object' && typeof rule.url === 'string' && rule.url.trim();
    }).map(function (rule) {
      var fixed = Object.assign({}, rule);
      if (['exact', 'contains', 'prefix', 'suffix', 'regex'].indexOf(fixed.mode) < 0) {
        fixed.mode = 'contains'; issues.push('已修复 URL 匹配模式');
      }
      if (fixed.mode === 'regex') {
        try { new RegExp(fixed.url); }
        catch (_) { fixed.active = false; issues.push('已停用无效正则规则：' + fixed.url); }
      }
      if (fixed.delay != null) fixed.delay = delay(fixed.delay, 800);
      return fixed;
    });
    return Object.assign({}, value, { enabled: value.enabled === true, rules: rules, delay: delay(value.delay == null ? 800 : value.delay, 800) });
  }

  function repairPreset(raw, index, issues, usedIds) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push('已移除无效预设'); return null; }
    var pid = id(raw.id, makeId('preset', index));
    if (usedIds[pid]) { pid = makeId('preset', index); issues.push('已修复重复预设 ID'); }
    usedIds[pid] = true;
    return Object.assign({}, raw, { id: pid, name: str(raw.name, '未命名预设'), data: object(raw.data), tags: tags(raw.tags), isDefault: raw.isDefault === true, autoFill: repairAutoFill(raw.autoFill, issues), createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : Date.now() });
  }

  function repairProfile(raw, index, issues, usedIds) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { issues.push('已移除无效 Profile'); return null; }
    var profileId = id(raw.id, makeId('profile', index));
    if (usedIds[profileId]) { profileId = makeId('profile', index); issues.push('已修复重复 Profile ID'); }
    usedIds[profileId] = true;
    var fieldIds = Object.create(null);
    var fields = (Array.isArray(raw.fields) ? raw.fields : []).map(function (f, i) {
      var fixed = repairField(f, i, issues); if (!fixed) return null;
      if (fieldIds[fixed.id]) fixed.id = makeId('field', i);
      fieldIds[fixed.id] = true; return fixed;
    }).filter(Boolean);
    var presetIds = Object.create(null);
    var presets = (Array.isArray(raw.presets) ? raw.presets : []).map(function (p, i) { return repairPreset(p, i, issues, presetIds); }).filter(Boolean);
    var sharedValues = Object.assign({}, object(raw.sharedValues));
    (Array.isArray(raw.sharedFields) ? raw.sharedFields : []).forEach(function (field) {
      if (field && typeof field.id === 'string' && field.value !== undefined && sharedValues[field.id] === undefined) sharedValues[field.id] = field.value;
    });
    return Object.assign({}, raw, { id: profileId, name: str(raw.name, '未命名 Profile'), isActive: raw.isActive === true, tags: tags(raw.tags), fields: fields, sharedValues: sharedValues, presets: presets });
  }

  function repairProfiles(input, options) {
    var issues = [];
    var source = Array.isArray(input) ? input : [];
    var usedIds = Object.create(null);
    var profiles = source.map(function (p, i) { return repairProfile(p, i, issues, usedIds); }).filter(Boolean);
    if (profiles.length && !profiles.some(function (p) { return p.isActive; })) profiles[0].isActive = true;
    var activeSeen = false;
    profiles.forEach(function (p) { if (p.isActive && activeSeen) p.isActive = false; else if (p.isActive) activeSeen = true; });
    // 全局唯一默认预设：跨 Profile 只保留一个 isDefault（与 popup 的 setGlobalDefault 一致）。
    // 不按 Profile 各自补默认，否则重新打开 popup 时会把"第一个预设"误标为全局默认。
    var defaultSeen = false;
    profiles.forEach(function (p) {
      (p.presets || []).forEach(function (preset) {
        if (preset.isDefault && !defaultSeen) {
          defaultSeen = true;
        } else if (preset.isDefault) {
          preset.isDefault = false;
          issues.push('已移除多余的默认预设标记');
        }
      });
    });
    if (!defaultSeen) {
      for (var di = 0; di < profiles.length; di++) {
        if (Array.isArray(profiles[di].presets) && profiles[di].presets.length) {
          profiles[di].presets[0].isDefault = true;
          break;
        }
      }
    }
    var changed = options && options.trackChanges === false
      ? issues.length > 0 || !Array.isArray(input)
      : JSON.stringify(profiles) !== JSON.stringify(input);
    return { profiles: profiles, changed: changed, issues: issues };
  }

  root.UFFSchema = { repairProfiles: repairProfiles, repairProfile: function (p) { return repairProfiles([p]).profiles[0] || null; } };
})(typeof window !== 'undefined' ? window : this);
