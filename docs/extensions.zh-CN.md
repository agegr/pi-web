# 在 Pi Web 里使用 pi 插件

[English](./extensions.md)

pi 的插件（pi 叫“扩展”或“包”）在 Pi Web 里可以直接用。

- 不需要“Pi Web 版”，装原版就行。
- Pi Web 和命令行的 pi 共用同一套插件。一边装了，另一边也有。
- 少数功能只在终端里有效，见[和终端的区别](#和终端的区别)。

## 安装

1. 打开 **设置 › 插件**，点 **添加插件**。
2. 填插件来源：
   - npm 包：`npm:@agegr/pi-ask-user`
   - Git 仓库：`git:https://github.com/user/repo`
   - 本机目录：`/absolute/path/to/plugin`
3. 选 **全局**（所有项目可用）或 **项目**（只在当前项目可用）。
4. 新开一个会话。已打开的会话点 **重新加载会话**，或发送 `/reload`。

也可以在终端里装：`pi install npm:@agegr/pi-ask-user`。

更新、停用、移除插件也在 **设置 › 插件**。

## 带网页卡片的插件

这些插件在 Pi Web 里画成[网页卡片](./integrations.md#web-cards-for-extension-tools-and-commands)，在命令行的 pi 里仍是原来的 TUI。

| 插件 | 显示什么 |
| --- | --- |
| `npm:@agegr/pi-remote-desktop` | `/desktop`：运行 Pi Web 的 Mac 或 Windows 电脑的画面和声音，可以在手机或另一台电脑上查看和控制 |
| `npm:@agegr/pi-ask-user` | AI 用卡片问你选择题。可以先试 `/ask-user-demo` |
| `npm:@agegr/pi-tic-tac-toe` | `/tic-tac-toe`：和 AI 下井字棋的棋盘 |
| `npm:@agegr/pi-buddy` | `/buddy`：右侧标签页里的 3D 机器人，跟着 AI 的状态动 |
| `npm:pi-context-view` | `/context`：上下文用量，以及平时看不到的系统提示词、工具定义和注入内容 |
| `npm:@quintinshaw/pi-dynamic-workflows` | `/workflows`：在右侧标签页里查看运行中和已保存的 workflow，以及各阶段和 agent 的结果 |
| `npm:pi-resume-check` | `/resume-check`：当前路径外的消息和工具结果，以及最近一次压缩的保留起点 |

## 插件显示在哪里

| 插件的功能 | 位置 |
| --- | --- |
| `/` 命令 | 在输入框输入 `/` |
| 给 AI 用的工具 | AI 自动调用，聊天里显示工具卡片。顶部 **工具** 可查看全部 |
| 提问、确认 | 弹出对话框 |
| 提示 | 聊天里的提示消息 |
| 状态（模式、用量等） | 输入框下方的状态栏 |
| 小组件 | 状态栏里的入口，点击展开 |
| 自定义底栏 | 输入框下方，取代状态栏 |
| 自定义页眉 | 聊天顶部 |
| 交互面板（列表、表单、小游戏） | 输入框上方，可用键盘操作 |
| 网页卡片 | 聊天里，或右侧标签页 |
| 模型提供商 | 模型选择器 |
| 建议的下一条消息（如 `npm:pi-next-prompt`） | 空输入框里的灰字。按 Tab 或 → 填入，按 Esc 关掉；手机上有一个按钮 |

## 和终端的区别

| 功能 | 在 Pi Web 里 | 怎么办 |
| --- | --- | --- |
| 插件的快捷键 | 无效 | 用插件的 `/` 命令 |
| 启动参数（`pi --xxx`） | 无法传入 | 用插件提供的命令或环境变量 |
| 接管终端、打开全屏程序 | 不能用，会报错 | 用 Pi Web 自带的终端 |
| 界面宽度 | 页眉和小部件固定 92 个字符；页脚按页面宽度绘制；面板按屏幕宽度绘制，最多 92 个字符或所请求的宽度；请求整个终端的 overlay 占满聊天区域 | 窄屏上页眉和小部件显示不全 |
| pi 主题 | 无效 | 在 Pi Web 设置里换主题 |
| 插件自绘的工具、消息样式 | 用 Pi Web 的卡片样式 | 内容不变 |
| 插件往输入框填内容 | 会替换已有文字 | 先把正在写的内容发出去 |

## 常见问题

**装了插件没反应**

1. 新开一个会话，或点 **重新加载会话**。
2. 会话是 **仅聊天** 模式时不加载插件。换一个工具预设。
3. 装在项目里的插件，需要先 **信任项目**。只信任你了解的项目，插件可以在你的电脑上运行代码。
4. 插件加载失败时，会话开头有错误提示。**设置 › 插件** 里也能看到状态。

**在一个会话里开了功能，其他会话也开了**

这是插件的问题。Pi Web 的所有会话在同一个进程里，有些插件把开关存成了全局的。请向插件作者反馈，并附上[给插件作者](#给插件作者)一节。

**过一会儿，插件的状态没了**

会话空闲 10 分钟后休眠，再次使用时重启，插件存在内存里的内容会丢失。聊天记录不会丢。

用环境变量 `PI_WEB_IDLE_TIMEOUT_MS` 调整时间（毫秒），`0` 为不休眠。

**插件在等我回答，但没看到弹窗**

弹窗只在它所属的会话里显示。打开那个会话。

**手机上显示不全**

底栏、页眉、小组件的宽度是固定的。底栏和页眉可以左右滑动。面板按屏幕宽度绘制。

**同一个会话开了两个标签页**

两边显示相同的内容。弹窗在任意一边回答都可以。

## 遇到问题

先在终端的 pi 里做同样的操作。

- 两边都不正常：向插件作者反馈。
- 只有 Pi Web 不正常：[提交 issue](https://github.com/agegr/pi-web/issues)，写上插件名和两边各自的表现。

## 给插件作者

Pi Web 运行 pi 的 SDK，不给扩展 API 加任何选项。照下面做，扩展在 pi CLI 和 Pi Web 里都能用。

1. 用 `ctx.hasUI` 和 `ctx.mode` 判断环境，不用 `process.stdout.isTTY`。Pi Web 里 `ctx.hasUI` 是 `true`，`ctx.mode` 是 `"tui"`。
2. 状态按会话保存。不要放在 `process.env` 或模块级变量里，所有会话共用一个进程。
3. 用 `ctx.cwd`，不用 `process.cwd()`。
4. 按 `render()` 传入的 `width` 渲染。
5. 不要依赖 `getEditorText()`，它始终返回 `""`。
6. 快捷键（`registerShortcut`）和启动参数（`registerFlag`）都要有对应的命令。
7. 不要调用 `tui.stop()`，不要用阻塞的同步调用。
8. 会话空闲后会关闭再重启。要保留的状态写进会话。有后台任务时可以[保持会话打开](./integrations.md#extension-session-liveness)。

`ctx.ui` 在 Pi Web 里的表现：

| 调用 | 表现 |
| --- | --- |
| `select`、`confirm`、`input`、`editor` | 对话框。`timeout` 和 `signal` 有效 |
| `notify` | 聊天里的提示 |
| `setStatus` | 状态栏，按 key 排序 |
| `setWidget` | 状态栏里的入口，点击展开 |
| `getToolsExpanded` | 始终为 `true`：网页没有展开键，widget 请直接画完整内容 |
| `setFooter` | 输入框下方，取代状态栏。状态由 footer 从 `footerData` 读取并绘制 |
| `setHeader` | 第一条消息上方 |
| `custom` | 输入框上方的面板，按键传给组件 |
| `setEditorText` | 替换草稿 |
| `pasteToEditor` | 在光标处插入 |
| `setEditorComponent` | 编辑器不显示。它以空内容绘制，收不到按键；画在光标后面的文字以灰字显示在空输入框里，按 Tab 就把这段文字填进草稿 |
| `setTitle`、`setWorkingMessage`、`setWorkingIndicator`、`addAutocompleteProvider`、`onTerminalInput`、`setTheme` | 无效果 |

其他限制：

- 组件的 `tui` 没有真实终端。宽度 92 列，`custom()` 另有 40 行。页面上比这更窄的 `custom()` 面板（如手机）会按其能容纳的列数重新渲染，就像 pi 在终端调整大小时那样；`tui.terminal.columns` 也随之变化。页脚按页面页脚栏能容纳的列数绘制，可比 92 列更窄或更宽。
- 请求整个终端的 overlay（在 pi 的 TUI 中占满屏幕）会改为占满聊天区域：`ctx.ui.custom(factory, { overlay: true, overlayOptions: { width: "100%", maxHeight: "100%" } })`。其 `tui.terminal.columns` 和 `tui.terminal.rows` 就是该区域能容纳的列数和行数（最多 400 列、200 行），窗口大小改变时会重新渲染。其他宽度或高度仍使用常规面板。
- `registerMessageRenderer`、`renderCall`、`renderResult` 不会运行。要自定义界面，做一张 [web 卡片](./integrations.md#web-cards-for-extension-tools-and-commands)。
