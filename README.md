<p align="center">
  <img src="./icons/icon128.png" width="96" alt="字段填充图标" />
</p>

<h1 align="center">字段填充 · Universal Field Filler</h1>

<p align="center">
  一款极简、智能、高效的 Chrome / Edge 表单填充扩展
</p>

<p align="center">
  <a href="https://microsoftedge.microsoft.com/addons/detail/%E5%AD%97%E6%AE%B5%E5%A1%AB%E5%85%85/aekjpmdkkenfoclhkmmjjchnebfaopej?hl=zh-CN">
    <img src="https://img.shields.io/badge/Edge%20Add--ons-1.4.8-0078D7?style=for-the-badge&logo=microsoftedge&logoColor=white" alt="Edge Add-ons" />
  </a>
  <img src="https://img.shields.io/badge/Chrome%20MV3-1.4.9%20%E5%BE%85%E6%B5%8B%E8%AF%95-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome MV3" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=for-the-badge" alt="License" />
  <img src="https://img.shields.io/badge/Platform-Chrome%20%7C%20Edge-4ADE80?style=for-the-badge" alt="Platform" />
  <a href="https://github.com/Luogoddes/field-fill/wiki">
    <img src="https://img.shields.io/badge/Wiki-使用文档-6366f1?style=for-the-badge&logo=github&logoColor=white" alt="Wiki" />
  </a>
</p>

<p align="center">
  <a href="#-功能特性">功能特性</a> •
  <a href="#-安装方法">安装方法</a> •
  <a href="#-使用指南">使用指南</a> •
  <a href="#-项目结构">项目结构</a> •
  <a href="#-更新日志">更新日志</a> •
  <a href="https://github.com/Luogoddes/field-fill/wiki">📖 Wiki 使用文档</a>
</p>

---

## ✨ 功能特性

| 模块 | 说明 |
| --- | --- |
| 🧩 **多 Profile 管理** | 按项目 / 站点隔离字段与预设，切换自如 |
| 📦 **预设填充** | 一键将预设数据填充到当前页面表单 |
| 🎯 **实时元素拾取** | 鼠标悬停 + 空格确认，自动生成 CSS 选择器 |
| 🤖 **自动化流程** | 配置点击、填充、等待、等待元素等步骤序列 |
| 📝 **智能解析** | 从文本中自动识别字段名与值，快速生成预设 |
| 🌙 **暗黑模式** | 支持浅色 / 深色 / 跟随系统 |
| ⚡ **快捷键 & 右键菜单** | `Ctrl + Shift + F` 快速填充，右键一键执行 |
| 🔄 **导入导出** | 全量备份、单 Profile 导出、JSON 迁移 |
| 🧲 **右侧悬浮球** | 页面内快捷填充入口，支持拖拽与预设面板 |

---

## 🚀 安装方法

### 方法一：Edge 扩展商店（推荐）

<a href="https://microsoftedge.microsoft.com/addons/detail/%E5%AD%97%E6%AE%B5%E5%A1%AB%E5%85%85/aekjpmdkkenfoclhkmmjjchnebfaopej?hl=zh-CN">
  <img src="https://img.shields.io/badge/前往%20Edge%20Add--ons-0078D7?style=for-the-badge&logo=microsoftedge&logoColor=white" alt="前往 Edge Add-ons" />
</a>

### 方法二：Chrome Web Store

> 待发布，敬请期待。

### 方法三：手动安装（开发者模式）

1. 下载本仓库 `ZIP` 并解压，或 `git clone` 到本地
2. 打开 Chrome / Edge，访问 `chrome://extensions/`
3. 开启右上角「开发者模式」
4. 点击「加载已解压的扩展程序」
5. 选择项目根目录即可

### 更新方式与兼容说明

插件区分两种更新通道：

- **商店安装**：由 Edge Add-ons / Chrome Web Store 分发更新，实际到达时间取决于商店审核与浏览器检查周期。GitHub 上的版本不代表商店已经发布。
- **开发者模式安装**：在插件的设置 / 导入导出面板点击「检查更新」。当前实现读取 `https://raw.githubusercontent.com/Luogoddes/field-fill/main/manifest.json`，与本地 `chrome.runtime.getManifest().version` 比较；发现新版本后提供下载链接。这是版本提示，不会自动安装或执行远程代码。

`manifest.json` 中的 `github_url` 是本项目更新检查使用的自定义下载链接元数据，保留它以兼容现有按钮和历史发布版本；它不是 Chromium 标准的自动更新配置，浏览器可能显示未知清单键警告。当前按钮在远端缺少该字段时仍会回退到 GitHub main 分支 ZIP 下载地址。不要将此字段改为 `update_url`：GitHub ZIP / JSON 不是浏览器所要求的更新清单和签名 CRX 分发服务。

手动更新前请先导出配置备份，再下载并解压新版到原安装目录，在扩展管理页点击「重新加载」，并刷新需要填充的网页。main 分支下载包可能包含尚未正式发布的改动；生产使用建议选择已验证的 GitHub Release。

#### 更新检查与后续兼容升级

在不破坏现有版本的前提下，建议分两阶段升级更新检查：

1. **保留旧协议**：继续提供远端 `manifest.json` 的 `version` 和 `github_url`，保证已安装旧版本仍可检查与下载。
2. **新增独立更新元数据**：后续新增 `updates.json`，包含 `version`、`download_url`、`release_notes_url` 和 `channel`；新客户端优先请求该文件，404 / 无效数据时回退到原有远端 Manifest。下载地址应指向固定版本 Release，而不是可变的 main ZIP。
3. **增强客户端健壮性**：更新按钮需支持 Manifest 的一至四段数字版本比较、请求超时、无效版本提示，以及“本地开发版高于远端”的单独状态；任何请求失败均不得影响填充和本地配置。
4. **安全显示远端内容**：版本与说明使用 `textContent` 渲染，不拼接未经验证的远端 HTML；下载链接只允许 HTTPS，限定可信 GitHub / 商店域名并设置 `rel="noopener noreferrer"`。
5. **区分发布通道**：显示“GitHub 开发版”与“商店稳定版”，商店用户优先跳转商店详情；不使用下载按钮绕过商店更新和安装确认。

已实现一至四段版本比较、10 秒请求超时、无效版本提示、本地版本高于远端提示，以及安全 DOM 渲染；下载链接仅接受 HTTPS github.com 地址。`github_url` 与缺省 main ZIP 下载保持兼容。独立 `updates.json` 和发布通道 UI 尚未实现。

---

## 📖 使用指南

### 快速开始

1. **配置字段**：切换到「字段配置」标签 → 点击 🎯 拾取 → 悬停目标字段并按空格确认
2. **创建预设**：切换到「预设填充」标签 → 点击右上角 ＋ → 填写字段值并保存
3. **执行填充**：选择预设后点击 ✨ 填充，或按 `Ctrl + Shift + F` 使用全局默认预设
4. **自动填充**：在预设详情中开启「自动填充」，配置 URL 匹配规则即可

### 快捷键

| 快捷键 | 功能 |
| --- | --- |
| `Ctrl + Shift + F` | 使用全局默认预设填充当前页面 |
| `Space` | 拾取模式下确认选中元素 |
| `Esc` | 取消拾取 |

### 右键菜单

在页面空白处右键，选择「字段填充」即可使用全局默认预设填充当前页面。

---

## 🏗️ 项目结构

```text
field-fill/
├── icons/                  # 扩展图标（16 / 48 / 128）
├── background.js           # Service Worker：热键、右键菜单、消息路由
├── content.js              # 内容脚本：填充、拾取器、悬浮球、自动填充
├── content.css             # 页面注入样式（Toast、拾取高亮）
├── popup.html              # Popup 页面 UI
├── popup.js                # Popup 逻辑与状态管理
├── manifest.json           # MV3 扩展清单
└── README.md               # 项目说明
```

---

## 🛠️ 技术栈

- **前端**：原生 JavaScript + HTML5 + CSS3（无构建工具）
- **扩展框架**：Chrome Extension Manifest V3
- **存储**：Chrome Storage API
- **通信**：Chrome Runtime Messages
- **设计**：Apple Human Interface 风格，卡片式布局，统一圆角与阴影

---

## 🗺️ 文档与路线图

- 📖 [Wiki 使用文档](https://github.com/Luogoddes/field-fill/wiki)
- 🧾 [待实现功能清单](./docs/BACKLOG.md)
- ℹ️ `docs/PRD.md` 与 `docs/Technical-Architecture.md` 内容基于早期版本撰写，与当前实现存在偏差，待重写（见 [BACKLOG](./docs/BACKLOG.md)）

---

## 📝 更新日志

### v1.4.9 (2026-10-28)

> 待测试版本：计划于 2026-10-29 进行 Chrome / Edge 浏览器回归。本节记录已落地代码，不代表测试已通过；暂无性能实测数据。

#### ⚡ 性能优化

- **Popup 启动减负**：首次打开不再预渲染隐藏的字段列表和 Profile 标签，进入字段面板或恢复拾取结果时再渲染。
- **配置表单按需加载**：预设详情中的自动填充配置首次切换到对应页签时才构建，重复切换复用控件；未打开配置直接保存保留原设置。
- **减少启动计算**：启动数据修复跳过全量变化跟踪的 JSON 序列化；字符串转义不再创建临时 DOM，正确保留 `0` / `false` 并转义属性引号。
- **页面拾取降耗**：DOM 变化合并触发扫描，并保留每 2 秒兜底；使用 Set 去重，批量读取布局后更新高亮位置，未变化的样式不重复写入。
- **减少通信与注入**：相同拾取悬停信息去重；手动、快捷键和跳转填充优先复用内容脚本，仅接收端缺失时注入重试。
- **存储与搜索优化**：使用浏览器容量 API 和实际配额，未达阈值不读取完整存储；合并同帧搜索重绘，移除重复候选渲染。
- **资源及时释放**：等待元素提前命中时清除超时任务；自动填充观察器合并变更、清理定时器；同次填充按 Profile 复用字段映射，不跨次缓存 DOM。

#### 🐛 稳定性与数据安全

- 增强热键 / 右键路径对异常 Profile、Preset 和字段数据的容错，等待菜单创建完成，旧配置迁移保留用户设置。
- 主填充路径支持 checkbox / radio 的 `checked` 设置及 `input/change` 事件；SPA 自动填充任务增加代次检查，防止旧路由延迟任务继续填充。
- 导入前保存最近配置备份，校验模块不可用或备份失败时中止导入；保存失败恢复内存状态。
- 新增配置校验与修复，保留未知扩展属性和旧共享字段值，停用非法正则规则，限制异常延迟。
- 增删预设字段重建详情时保留名称、标签和自动填充配置草稿。

#### 🔄 更新检查、UI 与工程

- **保留 `github_url` 更新协议**：支持 1–4 段版本比较、10 秒超时和本地版本较新提示；远端信息使用安全 DOM 渲染，下载链接限定 HTTPS GitHub。
- 标签导航支持方向键、Home / End、Enter / 空格，并同步无障碍选中状态；支持减少动态效果偏好。
- 新增静态检查、配置修复、Popup 懒加载与等待元素回归测试，接入 CI 与发布门禁；发布包补齐共享校验模块。

#### 🧪 本次测试重点与已知边界

- 测试前导出配置，并记录 Git 提交号；测试步骤见 [测试清单](tests/README.md)，性能对照见 [性能记录](docs/PERFORMANCE.md)。
- 重点检查 Popup 打开和直接填充、字段页、拾取恢复、详情编辑 / 文本 / 配置切换、增删字段后保存、导入失败保护、快捷键 / 右键 / Dock / 自动化流程、SPA 自动填充及更新检查。
- 页面拾取的纯 CSS 显隐依赖 2 秒兜底，最坏发现延迟较原方案增加约 1.5 秒；DOM 增删仍由观察器触发。
- 最近导入前备份暂未提供恢复按钮；iframe / Shadow DOM、大列表虚拟化及 Dock 按需加载不在本次实现范围。
- 工具环境 Node 启动异常，新增自动检查尚待本机或 CI 执行；不得将代码审阅当作浏览器测试通过。

### v1.4.8 (2026-07-26)

- 🐛 **修复预设详情显示所有字段的 bug**：新建预设选择部分字段后，打开详情仅显示已选字段，其余字段归入可展开的「可选字段」区域
- 🧩 **支持在预设详情中增删字段**：已选字段可一键移除，可选字段可点击添加，避免反复重建预设
- 🔖 **统一版本号**：所有文件版本号统一为 `1.4.8`

### v1.4.7 (2026-07-20)

- ✨ **新增页面批量拾取模式**：点击「页面拾取」后高亮页面所有可填充字段，滚动时 overlay 实时跟随；每 500ms 自动扫描新出现的字段
- 📋 **新增「页面预选」面板**：拾取字段先进入可编辑的预选列表，确认后再批量添加到已配置字段
- 🐛 **修复页面拾取 overlay 滚动定位 bug**：fixed 定位应直接取视口坐标，不再错误叠加 `window.scroll`
- 🐛 **修复预选面板类型下拉框未默认选中**：识别到的 `select / date / textarea` 等类型会正确回显
- 📋 **拾取确认后自动复制 selector**：空格 / 点击确认拾取时，选择器会自动写入剪贴板
- 🐛 **支持 Ant Design / 自定义下拉组件填充**：展开下拉菜单并点击匹配选项
- 🔖 **统一版本号**：所有文件版本号统一为 `1.4.7`

### v1.4.6 (2026-07-20)

- ✨ **流程步骤支持拖拽排序**：自动化 Tab 中每个步骤左侧新增 `⋮⋮` 手柄，可上下拖动调整执行顺序
- 🐛 **修复 SVG / 内层元素拾取失败**：元素拾取时自动向上查找 `button / a / summary / [role="button"]` 等可点击父元素
- 🐛 **修复运行流程提示“流程无步骤”**：popup 与 content.js 的消息字段统一为 `flow.steps`
- 🐛 **修复运行流程连接错误**：运行前先 `ensureContentScript`，未注入时自动注入 content.js
- ⭐ **支持设置默认自动化流程**：流程卡片右上角新增默认按钮，右侧 Dock 主键优先执行默认流程

### v1.4.5 (2026-07-19)

- 🐛 **修复自动化拾取结果丢失**：拾取前先自动保存流程，popup 重启后可正确回填选择器
- 🐛 **修复拾取竞态问题**：`pickerHover` 与 `pickerEnd` 之间增加确认机制，避免结果提前清理
- 🔧 **优化结果恢复逻辑**：改为轮询等待 DOM 就绪后回填，提升稳定性
- 🔖 **统一版本号**：所有文件版本号统一为 `1.4.5`

### v1.4.4 (2026-05-20)

- 🐛 修复跳转填充 bug：多预设同 URL 点击第二个跳转却填充第一个
- 🔧 改为混合模式：popup 开 tab + background 等加载后 fillDirect

### v1.4.3 (2026-05-13)

- 🐛 修复 SPA 路由跳转后自动填充失效
- 🐛 修复首次打开/刷新时自动填充行为不一致
- 🐛 修复手动填充后自动填充重复覆盖数据
- 🔧 优化跳转填充机制

---

## 📄 许可证

MIT License（仓库根目录暂未包含 LICENSE 文件，详见 Edge Add-ons 商店页面标注）

---

## 👨‍💻 作者

洛 (Luo)

## 📞 反馈与建议

如有 Bug 或新功能需求，欢迎到 [GitHub Issues](https://github.com/Luogoddes/field-fill/issues) 提出。

<p align="center">
  如果这个项目帮到了你，欢迎给一颗 ⭐
</p>
