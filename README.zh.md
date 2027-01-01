# dsh-html-reports

一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件，把做完的工作变成**能随手翻看的 HTML 报告**：

- 对话旁新增**「报告」标签页**，递归列出**当前项目**下的 `*.html`（默认 `<工作区>/.dsh-html-reports`，新的在前）；
- 侧栏新增全局 **HTML Reports** 面板，列出所有记住的项目的报告；DSH Go 里它出现在**全部功能 › 插件**和**当前对话 › 插件**；
- **点一行就在沙箱 iframe 里预览**，也可以「新标签打开」；
- **归档 / 恢复**报告，不删除任何文件；
- 模型用 **`html_report`** 工具发布报告，插件自带 **`html-report` 技能**规定什么时候该写成 HTML、以及质量标准；
- 直接放进目录的手写 HTML 也会自动出现在列表里。

无运行时依赖、无构建步骤：`index.js` 和 `client.js` 就是发布产物。

## 环境要求

- DeepSeek Harness（`dsh`）**0.2.x、0.3.x 或 0.4.x**：包内声明
  `engines.dsh: ">=0.2.1-rc.2 <0.5.0"`。
- 已端到端实测：**0.2.1-rc.2**、**0.3.0-rc.2** 与 **0.4.0-rc.1**。
  「报告」标签页、数据工具、交互式 `DSHReports` 桥、按项目目录、
  提交保存与读取都正常。

## 安装

从 npm 安装（推荐）：

```bash
dsh plugin --profile web add dsh-html-reports
```

从 GitHub 源码安装：

```bash
dsh plugin --profile web add github:jackhui1988/dsh-html-reports
```

从本地目录安装：

```bash
dsh plugin --profile web add link:/path/to/dsh-html-reports
```

然后重启 Web 服务（常见安装是 `~/.local/bin/dsh-web-ensure.sh`，或你平时启动 `dsh web` 的方式）。重启后「报告」标签页出现在 Chat / 轨迹 / OKF 旁边，侧栏出现全局 **HTML Reports** 入口，工具和技能在启动时注册。

### 手工接入（不触发 pnpm 重装）

如果 profile 里有很多包内补丁、不想跑依赖重装，可以手工接线：

1. 在 `<DSH_HOME>/profiles/web/package.json` 的 dependencies 里加：
   `"dsh-html-reports": "link:/path/to/dsh-html-reports"`
2. 把 `<DSH_HOME>/profiles/web/node_modules/dsh-html-reports` 软链到该目录。
3. 在 `<DSH_HOME>/profiles/web/cordis.patch.yml` 加一行：

   ```yaml
   - insert:
       - id: html-reports
         name: dsh-html-reports
         config:
           dirName: .dsh-html-reports
   ```

4. 重启 Web 服务。

## 配置

从 0.1.1 起报告跟着项目走：默认写入并扫描
`<会话工作区>/.dsh-html-reports`，每个工作区各有一套报告，「报告」标签页
跟着当前会话的项目走。

```yaml
- id: html-reports
  config:
    dirName: .dsh-html-reports    # 项目下的子目录名（默认）
    # reportsDir: /shared/reports # 可选：所有项目共用一个目录
    maxBytes: 8388608             # html_report 接受的单份上限（8 MiB）
    allowExternalAssets: false    # true 时预览页可加载外网 CSS/JS/图片
    isolate: false                # true：只做沙箱静态预览（无存储、无网络）
    # publicBaseUrl: http://100.82.250.0:3080  # 强制聊天链接的基地址
```

- `reportsDir`（或环境变量 `HTML_REPORTS_DIR`）覆盖按项目的默认值，回到所有
  项目共用一个目录；支持 `~`、`${HOME}`、`${DSH_HOME}`、`${cwd}`，相对路径按
  服务进程工作目录解析。
- `dirName` 改每个会话工作区下创建的子目录名。
- 没有工作区的会话回落到 `$DSH_HOME/html-reports`。
- 目录在第一次发布时自动创建；之前标签页会显示解析后的路径。
- `publicBaseUrl`（或 `HTML_REPORTS_BASE_URL`）强制模型拿到的报告链接基地址。
  不设时插件会从打开「报告」标签页的浏览器学习 origin（持久化在
  `$DSH_HOME/html-reports-origins.json`），再回落到声明的 GUI URL。

## 工具

| 工具 | 参数 | 作用 |
| --- | --- | --- |
| `html_report` | `title`、`html`、`summary?`、`filename?`、`overwrite?` | 写一份 HTML、登记进索引，返回 `{ rel, url, relativeUrl, path, size, created }`（`url` 为绝对地址）。默认覆盖同名文件；`overwrite: false` 则保留两份。 |
| `html_report_list` | `archived?`、`limit?` | 列出报告（新的在前），带 `url`、大小、时间与归档状态。 |
| `html_report_archive` | `rel`、`archived?` | 归档（默认 `true`）或恢复；文件始终留在磁盘上。 |
| `html_report_data` | `rel`、`limit?` | 读取该报告保存的数据：问卷提交与镜像的 localStorage。 |

系统提示会让模型在发布后用 Markdown 链接把**绝对** `url` 发回来（聊天渲染会丢弃相对链接）。

## 聊天里的链接、全局面板与 DSH Go

- Web 聊天的 Markdown 只渲染绝对 `http(s)` 链接；相对路径
  `/html-reports/view?...` 会被安全过滤掉，所以工具返回的是绝对地址。
- 侧栏的全局 **HTML Reports** 入口会列出所有记住的项目的报告；对话旁的
  「报告」视图仍然只列当前项目。
- 在 **DSH Go** 里，回复中的绝对链接在 **非 Web 模式** 就会用 App 内置浏览器打开，
  **不需要切到 Web 模式**。
- DSH Go 还会在**全部功能 › 插件**、以及对话里的**当前对话 › 插件**中列出
  全局面板 **HTML Reports**；点进去就在 App 内（web island）打开报告列表。
  这需要宿主装好 DSH Go 的 `dsh-go-bridge`，并且 App 能走 HTTP 连到宿主：
  Tailscale 上的 SSH 主机可以；DSH Remote/中转主机不转发 `/dsh-go/*`，
  那里只能用聊天链接。
- 来自 SSH 隧道 / DSH Go web island 的 `127.0.0.1` origin 不会覆盖可路由的
  origin（如 Tailscale IP），所以 App 重连换了本地端口后聊天链接仍然有效。
  需要时也可以设 `publicBaseUrl` 强制基地址。
- 右侧栏的 HTML 预览是沙箱化的（无存储），所以链接指向的是报告页面，而不是侧栏预览。插件自带的 `html-report` 技能（启动时注册）说明什么时候 HTML 比长段文字更合适，并给出质量要求：单文件自包含、内联 CSS/SVG、不依赖外网、可打印、适配深色模式。

### DSH Go 宿主桥接

插件本身只声明 web 面板（`main` + `sidebar.panellist`）和对话视图；DSH Go
是通过它的 `dsh-go-bridge` 包发现这些的。SSH 主机上，从 DSH Go 仓库把桥接
安装到宿主的 profile（`web`）一次即可（见 DSH Go 文档 *Hosts, install,
fallbacks*）。之后 App 的**全部功能 › 插件**里就会出现 **HTML Reports**。
聊天链接和普通的 DSH Web 界面不需要这个桥接。

## HTTP 路由

| 路由 | 用途 |
| --- | --- |
| `GET /html-reports/list?session=…` | 对话标签页用的 `{ dir, exists, items[] }` |
| `GET /html-reports/list?all=1` | 所有记住的项目的报告；每条带 `dir`、`project` |
| `POST /html-reports/archive?session=…&dir=…` | `{ rel, archived }` 切换索引里的归档标记 |
| `GET /html-reports/view?rel=…&session=…&dir=…` | 输出一份 HTML 文件 |
| `POST /html-reports/save?rel=…&session=…&dir=…` | 保存提交 / 镜像 localStorage |
| `GET /html-reports/data?rel=…&session=…&dir=…` | 读取保存的提交 / localStorage |

`session` 是会话 id，宿主据此解析该会话的工作区目录；`dir` 显式指定一个
报告目录，只接受该会话目录或已记住的项目目录（全局面板用它来区分同名报告）；
`all=1` 聚合所有记住的项目目录。两者都省略时用配置的目录或回落目录。

路由和 GUI 同源，所以相对链接即可打开。

## 可交互报告与数据保存

报告默认是**可交互**的：与 GUI 同源，`localStorage` 与 `fetch` 都能用。
这也是问卷能保存答案的前提。

每份交互报告都会在 `</head>` 前注入一个小桥接：

```js
// 提交任意 JSON，追加写入 <report>.data.json
await window.DSHReports.submit({ name: 'Ada', answers: [1, 3, 2] })
// 读回该报告保存的全部数据
const data = await window.DSHReports.load()
```

直接写 `localStorage` 也可以，并且会**镜像到服务端**：每次
`setItem`/`removeItem`/`clear` 都写进 `<report>.data.json`；页面加载时桥接会把
本地缺失的键补回来（换浏览器/设备也还在）。在对话里用 `html_report_data`
读取提交内容。

保存的数据就在报告旁边，例如项目报告目录里的 `survey.html` 与
`survey.html.data.json`。

## 安全

交互模式意味着报告页与 GUI 同源，这正是它能保存数据的代价：报告也能调用
harness 的路由。

- 不信任的静态报告可以把插件配置设为 `isolate: true`：响应会带
  `Content-Security-Policy: sandbox ...`（不透明源、无存储、无网络），并用
  沙箱 iframe 渲染；
- 除非 `allowExternalAssets: true`，外网 CSS/JS/图片/字体/请求一律被 CSP 拦掉
  （同源请求保留，桥接才能工作）；
- `rel` 路径会做规范化 + realpath 校验，`..` 与软链都逃不出报告目录；
- 只允许请求 `.html` / `.htm`；发布体积受 `maxBytes` 限制，单次提交 ≤256 KB，
  单份数据文件 ≤4 MB；
- 每个响应都带 `X-Content-Type-Options: nosniff`、
  `Referrer-Policy: no-referrer`、`Cache-Control: no-store`。

归档不会删除文件，只是把 `archivedAt` 写进报告目录内的 `.dsh-html-reports.json`。

## 开发

```bash
node --test test/*.test.mjs
```

目录结构：

```
index.js               宿主半边：配置、路由、工具、系统提示段、技能
client.js              浏览器半边：「报告」标签页（无构建步骤）
lib/store.js           文件系统存储（扫描、写入、索引、归档、路径安全）
skills/html-report/    自带技能
locale/                插件市场展示用的元数据
test/                  store 与工具的 node:test 测试
```

想不安装先试：把 `reportsDir` 指向一个临时目录，用工具发布一份报告，再打开 `/html-reports/list`。

## 许可证

MIT
