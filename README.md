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
      "options": {
        // 跳转后目标消息相对桌面端默认落点的偏移量（像素），默认 100
        "jumpOffset": 100
      }
    }
  ]
}
```

> 把路径替换为你本机的实际克隆路径。保存后 OpenCode 会热加载服务端插件，桌面端会热重载 GUI 产物，无需重启。

## 配置

| 选项 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `jumpOffset` | number | `100` | 点击用户消息后，目标消息相对桌面端默认落点（吸顶标题下方）的偏移量，单位像素。**正数向上**（更靠近窗口顶部），**负数向下**（让目标下方内容露出更多）。改动 `opencode.jsonc` 后保存即可生效。 |

```jsonc
{ "package": "/path/to/opencode-session-navigator", "options": { "jumpOffset": 100 } }
```

## 使用

- 打开当前会话右侧的**侧边面板**，点击「会话导航（用户消息与素材）」，或在命令面板中搜索「打开会话导航面板」
- 面板顶部在两个视图间切换：「用户消息」与「素材」
- 点击用户消息 → 对话滚动到对应位置；点击素材 → 打开链接 / 文件 / 图片预览
- 素材行的「跳转」按钮可定位到该素材首次出现的消息轮次；「文件夹」按钮可在 Finder 中显示本地文件

## 工作原理

- **服务端入口** `src/index.ts`：声明插件 id `session-navigator`（GUI 部分复用该 id）
- **GUI 入口** `src/gui.tsx`：通过 `Plugin.define({ setup })` 注册侧栏 `Panel`、`Command` 与 `MenuItem`，使用 SolidJS 渲染面板；通过 `ctx.servers` / `session.server.data` 读取当前会话的消息数据（响应式，切换会话自动刷新）
- **消息跳转**：桌面端使用**内存路由**（不是浏览器 hash 路由，`window.location` / `popstate` 对它无效），因此插件不自己滚时间线，而是**借道应用自身的路由导航**——合成一个指向「当前路由 + `#message-<id>`」的隐藏链接并点击，让应用内置的时间线 hash 状态机去做定位（虚拟列表会自动 reveal 目标行，目标在未加载的更早历史里时会自动翻页加载）。由于应用对相同 hash 的导航会去重，插件固定「先导航到无 hash 的当前路由 → 约 150ms 后再导航到带 hash 的目标」，保证重复点击同一条消息也能生效；目标行挂载后再做一次对齐校正，按配置项 `jumpOffset`（默认 100 像素，正数向上、负数向下）把目标消息抬到期望位置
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

- 依赖 OpenCode Desktop 的 experimental GUI 插件接口，以及应用内部的路由（`ctx.router.path()`）与时间线 `#message-<id>` 定位行为；桌面端升级后这些行为变化可能导致跳转失效
- 只扫描当前已加载及可继续分页加载的会话消息；素材提取基于工具调用的通用输入字段（`path` / `url` 等）与常见工具名，自定义工具可能无法识别
- 跳转到尚未加载的更早消息依赖桌面端自动加载历史；若目标所在历史无法分页加载，可先点击面板中的「加载更早的消息」再跳转

## License

[MIT](./LICENSE)
