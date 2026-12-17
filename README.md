# opencode-session-navigator

面向 **OpenCode Desktop v2.x** 的插件：在侧边栏展示当前会话的**用户消息列表**与**素材列表**（图片、文档、链接、文件），点击消息自动滚动到对话中的对应位置。

> 基于 OpenCode 的插件 GUI（`./gui-experimental`）能力实现。该 API 目前在官方文档中仍标记为 experimental，OpenCode 升级后接口可能变化。

## 功能

### 用户消息列表
- 按时间顺序列出当前会话中的所有用户消息（`#1`、`#2`……），显示时间与三行预览
- 每条消息右侧有复制按钮，一键复制完整原文（复制后图标短暂变为对勾）
- 点击任意一条即可让对话时间线平滑滚动到该条消息；虚拟化列表里未加载的历史消息也能定位（通过桌面端内置的 `#message-<id>` 路由）
- 当前定位到的消息会高亮显示
- 历史消息未加载完时提供「加载更早的消息」

### 素材列表
自动从当前会话中提取并归类提到的素材，支持分类筛选与关键词搜索：
- **链接**：用户消息与助手回复中的 Markdown 链接、裸 URL，以及 `webfetch` 抓取的网页
- **图片**：用户消息中的内联图片附件、工具输出里的图片文件；可在面板内弹窗预览
- **文档**：PDF、Office、文本类等文档附件与输出
- **文件**：助手在 `read` / `write` / `edit` 等工具调用中读取、写入、编辑过的文件路径
- 同类素材自动去重并显示出现次数、来源（如「用户消息」「读取文件」「写入文件」「抓取网页」）、关联消息序号与时间
- 点击素材：链接用默认浏览器打开；本地文件优先在 OpenCode 内置查看器中打开，否则调用系统默认程序
- 行尾提供快捷操作：跳转到关联消息、在文件管理器中显示本地文件

## 截图

![侧栏「会话导航」面板](docs/screenshots/panel-assets.png)

## 安装

前置：已安装 OpenCode Desktop 2.x（使用 `@opencode/plugin` GUI 插件机制）。

1. 克隆仓库并构建：

```bash
git clone https://github.com/vee2046/opencode-session-navigator.git
cd opencode-session-navigator
npm install
npm run build
```

仓库已提交构建产物 `dist/gui-experimental.cjs`，如果直接使用仓库内容也可以跳过构建步骤。

2. 在 OpenCode 全局配置 `~/.config/opencode/opencode.jsonc`（或项目 `opencode.json`）的 `plugins` 数组中添加插件路径：

```jsonc
{
  "plugins": [
    // ...你现有的插件
    {
      "package": "/path/to/opencode-session-navigator",
      "options": {}
    }
  ]
}
```

> 把路径替换为你本机的实际克隆路径。保存后 OpenCode 会热加载服务端插件，桌面端会热重载 GUI 产物，无需重启。

## 使用

- 打开当前会话右侧的**侧边面板**，点击「会话导航（用户消息与素材）」，或在命令面板中搜索「打开会话导航面板」
- 面板顶部在两个视图间切换：「用户消息」与「素材」
- 点击用户消息 → 对话滚动到对应位置；点击素材 → 打开链接 / 文件 / 图片预览
- 素材行的「跳转」按钮可定位到该素材首次出现的消息轮次；「文件夹」按钮可在 Finder 中显示本地文件

## 工作原理

- **服务端入口** `src/index.ts`：声明插件 id `session-navigator`（GUI 部分复用该 id）
- **GUI 入口** `src/gui.tsx`：通过 `Plugin.define({ setup })` 注册侧栏 `Panel`、`Command` 与 `MenuItem`，使用 SolidJS 渲染面板；通过 `ctx.servers` / `session.server.data` 读取当前会话的消息数据（响应式，切换会话自动刷新）
- **消息跳转**：直接操作桌面端当前会话的时间线滚动容器（从可见的消息行向上找到可滚动祖先，避免命中后台标签页的隐藏时间线）。已渲染的目标行用 `scrollIntoView` 平滑对齐到顶部；未渲染的虚拟列表历史消息先按序号估算偏移，再对滚动位置二分搜索直到目标行挂载；地址栏 hash 仅通过 `history.replaceState` 作为高亮标记，不再依赖应用自身的 hash 路由
- **素材提取** `src/extract.ts`：纯函数，遍历用户消息的文本与附件、助手消息的文本与工具调用输入/输出，提取链接、本地文件路径、图片与文档并按类型和来源去重

## 开发

```bash
npm install
npm run typecheck   # 类型检查
npm run build       # 构建 GUI（输出 dist/gui-experimental.cjs）
```

源码结构：

- `src/index.ts` — 服务端插件入口（仅声明插件 id）
- `src/extract.ts` — 消息与素材提取逻辑（无 UI 依赖）
- `src/gui.tsx` — 桌面端侧栏面板 UI

## 已知限制

- 依赖 OpenCode Desktop 的 experimental GUI 插件接口与时间线 DOM 结构（`[data-message-id]`、`#message-<id>`、可滚动容器），未来版本可能失效
- 只扫描当前已加载及可继续分页加载的会话消息；素材提取基于工具调用的通用输入字段（`path` / `url` 等）与常见工具名，自定义工具可能无法识别
- 跳转到尚未加载的更早会话需要先点击面板中的「加载更早的消息」

## License

[MIT](./LICENSE)
