# AGENTS.md

Sidelight：面向中文写作者的桌面 Markdown 编辑器。左边写，右边按需让 AI 补光。公开发布，Windows 首发。

读的顺序：这里 → [README.md](README.md)（现状与命令）→ 动手前读相关 `docs/adr/`。其余按需。

## 1. 角色

| 谁 | 干什么 | 不干什么 |
| :--- | :--- | :--- |
| 产品负责人（人） | 定做什么、砍什么、值不值 | 不回答技术问题 |
| 根代理 | 拆任务、派子代理、验门禁、写交接 | 不一个人闷头写完全部代码 |
| 子代理 | 实现、修复、测试、发布、核查 | 不改产品方向 |

技术问题不要问产品负责人。缺信息自己查，缺证据自己做原型量。只有四件事必须回到人：产品定位或目标用户变了；要砍或加一个用户看得见的能力；要对外承诺（发布、署名、隐私声明）；要花钱。

## 2. 调度

默认派子代理。它看不到这场对话，提示里要自带上下文：仓库路径、要改的文件、验收标准。

| 任务 | 交给 | 交付物 |
| :--- | :--- | :--- |
| 功能实现 | implementer | 代码 + 门禁通过 + 界面变了就截图 |
| 缺陷修复 | fixer | 复现步骤、修复、回归证据 |
| 测试 | tester | 测试文件 + 通过输出 |
| 版本与发布 | releaser | 版本号、CHANGELOG、安装包、校验和 |
| 事实核查 | researcher | 分节结论 + 一手链接，查不到就写未核实 |
| 代码审查 | reviewer | Standards 与 Spec 两轴报告 |

一个文件不同时交给两个子代理。并行按「互不重叠的目录」切，不按「一人一半功能」切。集成由根代理做，做完自己再跑一遍门禁。

## 3. 门禁

改完必须过：

```bash
npm run build      # 类型检查 + 打包
npm run verify     # build + 真实首载体积报告（首屏门 + 常驻 chunk，**只记录字节、不阻塞**，第 144 轮取消首屏硬线）；build 只保证能构建，改过 src/ 就要跑这条
npm test           # 测试文件与条数以 npm test 输出为准（第 146 轮记 74 个文件、1028 条）：上下文、批注、大纲、字数、frontmatter、行差分、图片命名、图片解析缓存、表格单元格 `<br>`、表格范围、保存基线、查找、脚注、HTML、callout、导出（含行内语法三条样式与 `styles.css` 漂移门）、公式、缓存、搜索、错误文案、删除撤销、设置、提示词、KaTeX 惰性、智能标点、Mermaid 惰性、单波浪号、空段落合并、替换区间、行内语法（解析 + 手打 + 粘贴 + `\=` 保真）、主题清单、工作区拖入、宿主 `__asset` 路径、TOC 渲染与预览、全局搜索、工作区删除候选回退、公式与高亮露出（mathReveal）、主题单选键盘、只读查找条、字数面板焦点、删除确认文案、撤销入口、手打链接、CHANGELOG 区间、批注卡键盘（noteA11y）、图片缩放、emoji 短码、自定义快捷键（keybindings）、公式就地编辑（mathNodeView）、粘贴 Markdown 解析（markdownPaste）、已存定界符对后填（delimiterPair）、联网核对接线（autoVerify）、首屏预算门（firstScreenBudget）、只读工作区与文档改名（rename 7 条 + `freeRootName` 3 条）、保存失败文案与写入类错误判定（`saveError` 29 条）、左栏宽度设置（`settings` +4）、目录变化自动刷新（`autoRefresh` 6 条）
npm run roundtrip  # 只在改动编辑器或 markdown 序列化时跑
```

界面变了要截图：`npm run dev`，再 `node scripts/shot.mjs --out shots/round-NN/x.png`；不带 `--out` 时默认写 `.tmp/shots/shot.png`，不会覆盖历史证据。沙箱挡住浏览器就换 CDP 方式或记「未验证」，不要反复重试同一命令。页面白屏且控制台说「模块没有导出」时，先重启 dev server，别改代码——那是 Vite 的模块缓存。

## 4. 不许动的东西

- 编辑器内核是 Tiptap。换内核要新 ADR，见 [0001](docs/adr/0001-document-tree-is-the-truth.md)。
- AI 不直接写正文：修订建议只有人点「采纳」才落入正文。见 [GLOSSARY.md](GLOSSARY.md) 的「正文」与 [0003](docs/adr/0003-margin-annotations.md)。
- 意见用页边批注，不退回右侧列表，见 [0003](docs/adr/0003-margin-annotations.md)。
- 只做自带密钥，不代管请求。见 [0002](docs/adr/0002-ai-access-byo-key.md)。
- `GLOSSARY.md` 只放领域词。术语变了当场改，别攒。
- 缓存只写 `.sidelight/`：文档同级优先，打开文件夹时写工作区根目录。不要往别处放草稿或批注文件。
- 不新增运行时依赖，除非省下的代码比依赖大；产品负责人批准的功能依赖（如 Mermaid）在 README 记理由与体积。

轻量仍是体验指标：不加后台常驻、启动不联网；同功能取最小实现。优先级：**稳定性 > 核心功能 > 体积优化 > 节省 Token > 工作速度**。安装包硬线 **50,000,000 B**（内部预算 **45,000,000 B**）。首屏体积（`npm run verify` 报的首屏门 + 常驻 chunk = 真实首载）**只记录、不阻塞**：第 144 轮按用户 2026-11-21 的要求取消首屏硬线，字节照旧全量报告，CI 与本地都不因体积失败。**不要为了省几 KB 砍能提升体验的功能**；体积变大只写进报告与 CHANGELOG，不挡合并。

## 5. 版本与发布

版本号在 `package.json`，变更记 [docs/CHANGELOG.md](docs/CHANGELOG.md)。语义化：修复 +0.0.1，功能 +0.1.0，破坏性 +1.0.0。

发布交给 releaser，任务里写全步骤：

1. 改版本号，写 CHANGELOG 当次条目。
2. `npm run build` 通过。
3. 打安装包（Windows）：先 `powershell -ExecutionPolicy Bypass -File host\build.ps1` 编 C# 宿主（需 `dist/` 与 `.tmp\wv2` 的 WebView2 SDK），再 `packaging\installer.ps1` 出 NSIS 安装包。**Windows 只发 setup.exe，不再发便携 zip。** 产物在 `release/`，不进版本控制。用管理员跑 `packaging\relabel-medium.ps1`，确认 setup.exe 没有 `Low Mandatory Level`（Windows 按 min(用户, 文件) 启动进程；Low 标签会把安装器与程序降到 Low）。
4. 打 macOS 包（需要在 macOS + Xcode CLT 上，或交给 CI）：`bash host-mac/build.sh` → `release/Sidelight-<版本>-macos-universal.zip`（默认 ad-hoc；配了 Apple secrets 时 `host-mac/sign.sh` 签名 + 公证并重打 zip）；`--self-test --require-bundle` 与 `host-mac/verify.sh` 验包。Windows 本机不能编译 macOS 宿主。
5. 跑 `packaging\verify-installer.ps1`，记下 UNVERIFIED 项（HKCU、开始菜单、默认路径、双击/SmartScreen）；产出校验和与发布说明草稿。
6. 根代理复核，交给人点发布。

## 6. 当前状态

当前 0.35.0（本地测试版，未发布），Windows + macOS 桌面应用：C# WebView2 宿主（`host/`，Windows）与 Swift/AppKit/WKWebView 宿主（`host-mac/`，Universal：arm64 + x86_64，macOS 13+）加载同一份 `dist`；per-user NSIS 安装包与 macOS zip 在 `release/`（不进版本控制，打包脚本在 `packaging/` 与 `host-mac/build.sh`）。文件树、可折叠大纲、状态栏字数明细（点字数看中日韩字/拉丁词/合计/字符/句/段/阅读时间与选区计数，打开后焦点进面板）与随选区显示的「选区 N 字」、源码/预览/专注/打字机、页边批注与采纳、逐条追问、联网核对、长文批注定位、点正文链接就地编辑、链接与公式就地编辑、列表内 Tab/Shift+Tab 缩进、智能标点与自动配对（设置里可关）、AI 提示词拆分（格式与安全规则内置 system，设置只改作者偏好，旧 `analysisPrompt` 迁移不丢）、Esc 后焦点回正文（预览/源码/快速打开；查找框开着时一个 Esc 只关查找）、Mermaid 图表（```mermaid 围栏惰性渲染，首屏 0 B，首次见图才下载；HTML 导出与预览面板不含图；切主题会重绘，含跟随系统）、frontmatter/脚注/行内 HTML/callout/公式保真、保存前对比（含脚注定义丢失拦截，自动保存也拦）、`.sidelight` 缓存、图片插入、查找替换、字号缩放、导出、表格工具条（含表头边界拖拽改列宽）都能跑；第 44 轮补：无序列表里打 `- [ ] ` / `- [x] ` 直接建任务项、保存写回 `- [ ] `，深色主题下打印 / 另存 PDF 用浅底深字。第 47 轮补：行内 HTML 白名单渲染（`<kbd>` / `<mark>` / `<sub>` / `<sup>` 四种不带属性、成对、同一行的标签在编辑视图与预览里显示真样式，保存写回原标签、往返逐字节不变）、反引号行内代码里的 `--` / `...` / 引号 / 半角标点不再被智能标点改写、Mermaid 语法错误的图不再残留 `body` 下。第 49 轮补：命名 HTML 实体（`&nbsp;` / `&copy;` / `&hellip;`）打开→保存不再被二次转义成 `&amp;…`（按原文出现次数对照、只数代码外、`&amp;<名>;` 讲转义时该名字保守保持；表格单元格与整行 `&nbsp;` 同一路径）、`<mark>` 高亮改用新 token `--mark-bg`（浅/深/跟随系统/打印四处，与纸底距离 53.3 / 57.2）、代码块字号 12.72 → 15.3 px（不低于行内代码 14.79 px）、Mermaid 错误提示改走 `--danger`（深色 3.03:1 → 6.92:1）、查找条与表格工具条 7+7 个按钮 `min-height: 24px`、中文上下文里 `--` 出 `——`（紧邻汉字才出，空格隔开的 `甲 -- 乙` 仍是一个 `—`）。第 51 轮补：没有改动时 `Ctrl+S` 不写盘、也不再整篇读回旧文件（提示「没有改动，未写入。」）、整页缩放（`Ctrl+滚轮` 50–200%，`Ctrl+=` 仍是正文字号，两层不互吃）与视图四钮 `aria-pressed`。第 52 轮补：1 MB 多节点文档载入 110.9 s → 2.9 s（新增 `src/lib/markdownFastPath.ts` 给表格与任务列表 tokenizer 加 O(n²) 守卫，不加依赖）、`F11` 进出全屏（宿主 `ContainsFullScreenElementChanged` + `IsZoomControlEnabled = false`，WebView2 原生缩放不再与应用内缩放双轨）、表格单元格里手打 `# `/`> `/`- ` 不再造块级节点（`src/lib/tableScope.ts` 的 `typingBlockMarkerInCell`，保存仍是字面标记）。第 54 轮补：拖入 `.md` / 文件夹直接打开（脏文本先问「切换文档」）、整页缩放 130% 起不再横向溢出且状态栏显示「缩放 N%」（`Ctrl+Shift+=`/`-`/`0` 给提示，`Ctrl+=` 仍是字号）。第 55 轮补：设置里可开快捷行内语法 `==高亮==` / `^上标^` / `~下标~`（默认关，写回逐字节不变，`<mark>` 等四个标签仍归行内 HTML 白名单）、内置主题「暖纸」（`data-theme='sepia'`，清单在 `src/lib/themes.ts`）。第 56 轮补：行内语法加定界符守卫（`====`、`^^` 这类连续段与空格旁的单侧符号按字面）、逐键不再做全文序列化（1 MB 逐键 p50 226 → 148 ms，脏标记改成停顿 300 ms 后与保存基线比对）。第 57 轮补：宿主单文件文档的相对图片经 `/__asset` 显示（只回文档目录内 png/jpg/jpeg/webp/gif/bmp，越界与 `../` 403、不加 CORS 头）、暖纸弱文字 `--ink-faint` 提到 AA（paper 4.80 / panel 4.54）、设置面板页脚加分隔线。测试 40 个文件 524 条。第 58 轮补：智能标点不再改写链接目标与行内 HTML 标签属性里的直引号（`inLinkDestOrHtmlTag` 整键放行），正文单独一行 `[TOC]` 出目录、点条目跳标题、`\[TOC\]` 保存字节不变。第 59 轮补：`Ctrl+Shift+F` 全局搜索（工作区跨文件、懒加载对话框不进首屏、最多 200 条、>1 MiB 与读不到的文件跳过并在提示里说明）与文件侧栏「树 / 列表」两态（列表态平铺 + 相对路径，无右键菜单）。第 60 轮补：搜索 0 命中仍报跳过文件、同 tick 双 Enter 有同步闸门、点中当前文档的命中不再整篇重载（滚动位置与撤销历史保留）、发布预检按 setup FileVersion 判 Fail。第 61 轮补：TOC 逐键按事务判定重建（正文只映射位置，命中标题或 `[TOC]` 区间才重建，停笔 300 ms resync）、TOC 进只读预览且编辑视图收起标记行（光标进入才露出）、文件列表态 roving tabindex 与 `role="list"`、暖纸 `--ink-faint` 调到 `#6f6047`。第 62 轮补：TOC 的段落判定改整段口径（软换行段落里夹一行 `[TOC]` 不再把其余文字藏掉），已打开文档里手打 `[TOC]` 立即出目录（`tocShouldRender` 只挡「原文标记行全被转义」）。第 63 轮补：停笔不再先写整份草稿（两个草稿计时器 800 → 2,500 ms，自动保存成功即停表推代际），1 MB 停笔一次只写一份全文。第 64 轮补：源码模式不再卸载编辑器（编辑块 `hidden` 常驻 + `.source-hidden` 收成 0 尺寸），1 MB 进/退源码 p50 9.8 s/2.1 s → 1.2 s/0.3 s，进出保留阅读位置；侧栏大纲跟随当前章节滚动（越界才滚）。第 65 轮补：大纲改树语义（`role="tree"`/`treeitem`/`aria-level`/`aria-expanded`，roving tabindex）并支持 ↑/↓/Home/End/←/→/Enter。第 40 轮补：单波浪号 `H~2~O` 与 `<!-- 注释 -->` 打开→保存逐字节不变（`~~删除线~~` 仍生效，围栏/行内代码/引用块围栏/公式里的 `~` 不动）、只读预览恢复正文排版（36rem 限宽、表格边框、引用边线，与编辑态同字号）、连续空段落不再写 `&nbsp;`、窗口/标签标题始终跟随当前文档。第 41 轮补：正文、围栏与行内代码里的 `<` `>` `&` 打开→保存逐字节不变（单遍实体解码 + `&amp;` 前视守卫 + 块首 `&gt;` 守卫）、查找条加「区分大小写 / 整词」两个开关（`Aa`/`ab`，会话内）、切换/关窗确认框与设置面板开着时自动保存不写盘。第 42 轮补：预览（只读）视图里查找替换整体锁住（与源码模式同一语义，命中计数不再显示）、正文里按 `Esc` 把焦点移到正文之后的状态栏字数入口（正向出口，组合输入期间不夺焦）、工具栏格式按钮有 `aria-pressed` 与按下态、表格工具条删除三项用危险色并与插入组分开、正文焦点指示线钉在滚动容器（`docs/iteration/round-42/test.md`）、退出源码不再整篇重解析（`sl-parse-done` 不增加）＋ 三个全文 repair 加精确守卫 ＋ 保存链补 10 条单测。CI 有 Linux gate、Windows 宿主与安装包、macOS 宿主三组 job，Windows/macOS 宿主已转必过；发布走 `.github/workflows/release.yml`（tag `v*` 或手动 `tag` + `publish`）；macOS 默认 ad-hoc，配了 Apple secrets 时同一条流水线签名 + 公证并重打 zip；`install-verify` 仍只手动触发。第 66 轮补：源码模式的改动也参与停笔自动保存与停笔草稿（草稿三支抽成 `scheduleDraft`，源码态 `>256 KiB` 不再只有内存一份），`scheduleAutoSave` 用同步 ref 去重，1 MB 源码打字 p50 2,810–2,818 ms。第 67 轮补：1 MB 源码改字退出先绘「正在应用源码改动…」遮罩（`position:fixed` 盖视口、`data-source-applying`、`role="status"`），双 rAF + `setTimeout(0)` 后才 `applySource`；点击→遮罩 101–107 ms、4.1 s 长任务排在遮罩帧之后、总 4.44–4.55 s。第 68 轮补：源码改字后 2 s 内退出只写一次盘（`performCommit` 前清草稿计时器 + 推代际）、源码态组合输入不写盘（`sourceComposingRef` + 有界 60 s + blur/退出清零 + 源码态草稿门）、快速打开焦点困锁（`useDialogFocus` + App Esc 链 + `closeQuickOpen` 分派焦点 + 输入框焦点环）。第 69 轮补：源码态组合输入另外两个出口——`Ctrl+S` 提示「先完成候选字，再保存。」且 0 写；退出源码先 `blur` + 等 `compositionend`（≤300 ms）再读现值，只有候选字丢了才拦退。第 70 轮补：删除正在编辑的文件时，「下一个」候选读不出（>5.5 MiB 或读失败）不再中断删除——`fallbackTargets`（`src/lib/workspace.ts:367`）按删除前的树快照取候选（先往后、再往前、去重、上限 3、不回绕），`removeFile` 逐个 `readNode`、读不出就跳过，全部读不出才退回空白 `未命名.md`（提示带失败名），「已移到回收站」与「撤销」始终出现。

新建与另存为已能走完「新建 → 写 → 保存 → 再打开」：顶栏「文件」菜单（新建/另存为/关闭文档/打开文件/打开文件夹）、文件树头「＋ 新建文件」、首次启动是一篇空的 `未命名.md`、有工作区且无句柄时 `Ctrl+S` 直接在根目录建 `未命名.md`/`未命名 2.md`（显式另存为仍走系统 picker）、保存成功有持久提示；双击 `.md` 由宿主打开后可直接写回原文件（宿主 `/__doc` + `postMessage`，原子替换，编码/换行保留）；`.md` 只加「打开方式」候选（安装时 opt-in、默认不勾、不改默认程序）；宿主文档有草稿兜底（`draft-save` 写 `.sidelight/drafts/`，`/__draft` 只读），关窗有未保存改动时问「取消 / 存草稿 / 丢弃」；宿主记住最近 8 篇（`/__recent` 只回哈希 id，可清除/撤销/移除）；没动过的表格整块写回原文；含引用式链接定义的文档默认源码模式打开；KaTeX 惰性加载（第 146 轮体积实测：首屏门 gzip **319,489 B** + 常驻 `MarginRail` chunk **4,486 B** = 真实首载 **323,975 B**；**第 144 轮起首屏体积只记录、不阻塞**，`npm run verify` 照旧报这三个数，但不再因体积失败）；保存成功后不再写陈旧草稿（停计时器 + 推进代际），超过 5.5 MiB 的文件被拒时提示说清「仍在哪一篇」；文件树右键可删除（移到工作区 `.sidelight/trash/`），撤销恢复原内容（含删除前的未保存改动），同目录重命名（只接受 `.md`/`.markdown`，目标存在拒绝，缓存迁新键，最近记录不迁移）；侧栏页签支持键盘切换（`tablist`），文件树有展开态与空文件夹提示；重开恢复上次文件夹/文件/批注（IndexedDB 只存句柄，权限三态，失败退化为最近打开）；Typora 式快速键（Ctrl+K/M/P、Ctrl+1–6/0、Ctrl+/、表格 Tab/Ctrl+Enter、列表 Tab/Shift+Tab 缩进、侧栏 Ctrl+Shift+1/3/L）；搜索支持 Tavily/博查/DeepSeek（第 138 轮起配了 Key 时分析结束自动核对出处，并发 2、不阻塞正文，成功不留按钮、失败或没搜到才留「重新核对」）；不能移动/复制/删目录，无应用内恢复。未验：中文输入法（浏览器与宿主）、真模型与真实搜索接口（无 key）、安装后的 HKCU 卸载项/开始菜单/真人双击/SmartScreen、WebView2 缺失分支（仅静态检查）、写回（文件占用/只读/网络盘/中文路径/真人双击）、勾选关联后「打开方式」是否出现与卸载是否残留、真人交互安装、数据保真拦截的真实文档样本、真实 Alt+F4/注销/关机下的关窗、真实 IME 组合输入下的关窗、`save-draft` 写失败（只读目录）的可见错误路径、真人重启后的最近列表、`recent.json` 写失败、网络盘失效、卸载保留 `%LOCALAPPDATA%\Sidelight`、日志迁移、表格复用只保证行内字节、真实宿主源码保存字节、真实 WebView2 冷启动、离线时 KaTeX chunk 失败、CLI 下 `npm test` 看不到 alias、文件树删除的真人右键与确认框、从 trash 手动恢复、网络盘/OneDrive 占位文件、超长路径与中文文件名、并发删除同一文件、真人右键重命名与确认框、大小写两段式失败后的临时名、网络盘/OneDrive 占位文件下的改名、macOS 真机（本机是 Windows，未运行过）、WKWebView 下的真实 IME 与拖放、真实 Intel Mac 运行、Rosetta、真实签名/公证、图标真机显示、⌘C/⌘V/⌘Z、P2 延后项（骨架 role/aria-busy、正文开头 Tab 回环）、memo/B4/B5/2 MB 进度条、1 MB 逐键跨窗口可比性（100 KB p50 38 / p95 39 ms、1 MB p50 148 / p95 159 ms 已测，见 B-116；1 MB 载入 2.9 s 已测）、宿主 WebView2 窗口里的 `/__asset` 相对图渲染（本机 `INIT-FAIL`，只验了端点）、真实重开权限、150%/200% 缩放屏、缩放下 `.source-hidden` 与源码态切换、真实屏幕阅读器播报大纲 `tree`/`treeitem`（只验 DOM 语义）、宿主 WebView2 内 1 MB 进出源码与滚动还原、真实 FSA 与超长文档下的大纲跟随、真模型提示词质量、真实 DeepSeek 搜索（无 Key）、macOS 快捷键、旧会话已丢弃批注不可恢复。质量报告里的 22 条问题已全部修完（见 [质量报告](docs/qa-report.md) 顶部）；对 Typora 的差距见 [差距表](docs/typora-gap.md)，当前 42 项有、3 项缺。

第 72 轮只侦察（5 路 0 个新 P0/P1，按 v3 收工）；第 73–74 轮按产品负责人指定的 3 个用户问题重开两轮：任务项行高与普通列表一致（50.14 → **33.14 px**，复选框中心与首行文字中心差 7.5 → **0.06 px**，`src/styles.css` 的 `ul[data-type="taskList"] li > div > p{margin:0}` 与 `li > label` 的 flex 居中）；`[TOC]` 标记段**相邻即露**（`src/lib/tocRender.ts` 的 `revealedIndex` 收 `doc`/`from`/`to`，紧邻前块末尾或后块开头也加 `is-revealed`，`!docChanged` 时只算露出集合）；行内/块级公式**选中即露源码**（新增 `src/lib/mathReveal.ts`：`Decoration.node` 落在 NodeView 外层，`::after` 画 `$…$` / `$$…$$`，同一 `DecorationSet` 复用）；`==高亮==` 的定界符复用同一工厂（`collectEqRanges` 合并 mark 相邻区间、`Decoration.inline` + `::before/::after`，第 74 轮）。Typora 的解析/渲染/源码保真机制写在 `docs/iteration/round-73/typora-mechanism.md`（`frame.js` 偏移为证）：Typora 把 `==`、`$` 与块级原文留在 DOM 文本层、靠 `md-expand` 切源码，本仓库对应物是「装饰画源码、保存仍走序列化」。首屏 **303,043 B**、测试 **41 文件 536 条**。UNVERIFIED：Typora 主题 CSS 里 `.md-meta` 的显隐选择器（参考目录 54 个 CSS 无 `md-meta`，只由类切换推断）；1 MB 移动选区实测比基线慢 216 ms（夹具无公式、无 `==`，无机制证据，只记数值）。

第 75–86 轮（12 轮，首轮 75）是 P2 清理批：先修用户点名的 3 条回归（B-157 取消公式编辑仍露 `$…$`、B-158 `==高亮==` 默认关导致失效、B-159 行间公式排版），再按 3 条一小批把 BACKLOG 的 35 条 P2 全部改成 `fixed`（回滚 0 条）。主要落点：行内语法手打即渲染（B-214）与粘贴也渲染（B-215）、`\=` 保存保真（B-213）、手打链接存真链接（B-124）、HTML 导出带目录锚点与三条行内语法样式（B-134/B-216）、批注卡可聚焦并按 `Enter` 跳句（B-141）、删除撤销入口常驻状态栏（B-142）、替换提示（B-211）、设置分节折叠（B-150）、宿主 `host/bin/www` 镜像脚本（B-126）、CHANGELOG 区间机械门（B-140）。首屏 **306,276 B**、测试 **51 文件 659 条**、差距 39 有 / 6 缺。UNVERIFIED：CDP 9222–9226 全程无监听（真机断言走 ego 浏览器 CDP 54280，沿用第 79 轮口径）；原生打印/另存 PDF、真 WebView2 宿主、真实中文 IME 未跑；`scripts/keyboard-acceptance.mjs` 硬走僵尸 5173、`scripts/draft-acceptance.mjs` 仍按 800 ms 防抖断 T1（现 2,500 ms），两条既有脚本过期未修。

第 87–89 轮（3 轮，首轮 87，18 个代理）收尾最后 3 条路线图 P2，一条一轮、回滚 0 条：图片缩放（B-103，新 `src/lib/imageWidth.ts` + `.sl-image` 右下角手柄，拖动只改 `style.width`、pointerup 才 `setNodeMarkup`，保存成整行 `<img src alt width>`，双击复原）、emoji 快捷输入（B-106 余项，新 `src/lib/emoji.ts` 的 20 枚表 + tiptap `InputRule`，手打即换、一步撤销，围栏与行内代码不转）、自定义快捷键（B-107，新 `src/lib/keybindings.ts` 的 8 条可改键 + 29 条保留键，设置面板录制/冲突拒绝/回默认，`App.tsx` 的 window keydown 先按当前键位分派 8 条命令、旧键停用）。首屏 **309,074 B**、测试 **54 文件 724 条**、差距 42 有 / 3 缺；`BACKLOG.md` 已无 `open` 项（只剩 `deferred`）。UNVERIFIED：CDP 9222–9226 全程无监听（真机断言走 ego 浏览器 CDP 54280）；原生打印/另存 PDF、真 WebView2 宿主与宿主内自定快捷键、真实中文 IME、macOS 快捷键未跑。新踩坑见第 8 节末 5 条。

第 90–91 轮（2 轮，首轮 90，14 个代理）按用户 2026-11-19 反馈的三条把公式与代码块改成就地编辑，回滚 0 条：行内公式就地编辑（B-217，新 `src/lib/mathNodeView.ts` 的 `SidelightInlineMath`，点公式出 `$…$` 输入框，Enter/失焦提交、Esc 取消、`Ctrl+S` 先提交）；插入入口改走就地编辑并删旧浮层死代码（B-218，删 `mathDraft` 链、`MathDraftPreview.tsx` 与 `inlineOptions.onClick`）；行间公式块内编辑（B-219，`createMathEditor` 行内/块级共用 + 新 `SidelightBlockMath`，`.sl-math-block-edit` 是 `textarea` 改 TeX + 实时 KaTeX 预览，无浮层，首行 `↑`/末行 `↓` 送出块；`App.tsx` 删 `mathEdit` 浮层状态、删 `MathInlineEditor.tsx`）；代码块语言标签与切换（B-220，新 `src/lib/codeBlockLang.ts` 的 `SidelightCodeBlock`，`pre` 右上 chip + 透明原生 `<select>`，`setNodeMarkup` 只改该围栏，```js 往返逐字节不变）。首屏 **309,804 B**（余 10,196 / 196）、测试 **55 文件 727 条**、`BACKLOG.md` 仍无 `open` 项（只剩 `deferred`）。UNVERIFIED：真机断言走 ego 浏览器 CDP 57270（9222–9226 无监听）；原生打印/另存 PDF、真 WebView2 宿主、真实中文 IME 未跑；`scripts/diag-math-typing.mjs` 与 `scripts/qa18.mjs` 仍按已删除的 `.math-inline*`（旧脚本，不在门禁）。

第 92–93 轮（2 轮，首轮 92，9 个代理）接着做用户 2026-11-19 反馈的另外两条，回滚 0 条：纯文本 Markdown 粘贴解析（A1，用户缺陷 1；新 `src/lib/markdownPaste.ts` 的 `looksLikeMarkdown` / `pasteCandidate` / `pastePlan`，`App.tsx` 的 `handlePaste` 在图片分支后走与打开文档同一条解析链，一次事务 `uiEvent:'paste'` + `closeHistory`，代码块/行内代码里与表格里的块级交回 PM）；已存定界符对后填（B1，用户缺陷 2；新 `src/lib/delimiterPair.ts` 的 `collectPairs` / `commitPair` / `delimiterPairPlugin`，先打定界符再回头填内容，光标离开 / Enter / blur 三出口收成公式或 `==`·`^`·`~` 三类 mark，载入与粘贴/拖入不 arm，`mathNodeView.ts` 新导出 `isMathEditing()` 让公式编辑期间不抢事务）。首屏 **312,423 B**（超内部预算 2,423 B 只 WARN，距硬线余 7,577 B）、测试 **57 文件 778 条**、`BACKLOG.md` 仍无 `open` 项（只剩 `deferred`）；第 93 轮首次验收 1 条 FAIL（离开出口一次 `Ctrl+Z` 撤光整段）当轮返修后 PASS。UNVERIFIED：真机断言走 ego 浏览器 CDP 57270（9222–9226 无监听）；真实 `Ctrl+V`/系统剪贴板（只派发合成 `ClipboardEvent`）、原生打印/另存 PDF、真 WebView2 宿主、真实中文 IME（含定界符对收尾时机）未跑；多行 `$$\n…\n$$` 跨段不转、表格内块级守卫只有单测；第 92 轮实测未入池：三枚行内语法 mark 的 `parseHTML` 空表让复制粘贴丢样式。新踩坑见第 8 节末 7 条。

第 136–138 轮（3 轮，首轮 136，11 个代理，v4 快车道 + 1 条慢车道）3 条入批、回滚 0 条：测量脚本补「真实首载 = 首屏门 + 常驻 chunk」口径并把搜索 / 图片写盘 / 在审扫描改按需加载（B-229，真实首载 324,130 → 323,449，仍超硬线 3,449 B 故保持 `open`；默认门禁与 CI 三处 `measure-first-screen.mjs` 调用不动，real 超线只 WARN、显式 `--real-max` 才 exit 1）、窄窗抽屉打开时确认框不再被抽屉与背板盖住（B-253，`src/styles.css:1890` 的 `.overlay` z 40 → 46）、联网核对默认自动（B-266，新 `src/lib/autoVerify.ts` 的 `VERIFY_CONCURRENCY = 2` / `verifyQuery` / `autoVerifyTargets` / `runVerifyPool`，分析收尾 `void runVerifyPool(…)` 不 await，成功不留按钮、失败留「重新核对」）。首屏 **315,611 B**（超内部预算 5,611 B 只 WARN，距硬线余 4,389 B）、测试 **70 文件 968 条**；P0/P1 为 0，`BACKLOG.md` 的 `open` 只剩 B-229。UNVERIFIED：真机断言走 ego 浏览器 CDP 57270（9222–9226 无监听）；真实搜索服务与真模型（无 Key，E2E 用页面内假 fetch 与 mock 分析流）、真实中文 IME、真 WebView2 宿主未跑。新踩坑见第 8 节末 4 条。

第 139 轮（1 轮，6 个代理，慢车道 1 条、回滚 0 条）收口 B-229：右侧「对话 / 对比 / 在审」三块常驻面板按开合拆成 lazy chunk（新 `src/components/RailDiffPanel.tsx` / `RailReviewPanel.tsx` / `RailChat.tsx`，`MarginRail.tsx` 只留入口按钮、开关态与就地 `<Suspense>`；`diffOpen` / `reviewActive` / 首开「对话」才挂载，之后 `hidden` 保住对话记录、`key={docKey}` 换篇清空），不砍功能也不改文案；常驻 `MarginRail-*.js` gzip9 **7,838 → 4,190 B**、三个按需 chunk 1,344 / 2,089 / 2,482 B 只在点开时下载。`scripts/measure-first-screen.mjs` 默认口径翻成真实首载：`--max` 就是真实首载硬线（默认 320,000，超线 exit 1），`--target 310,000` 与余量预警只 WARN，`--no-resident` 复旧的首屏口径；新 `src/lib/firstScreenBudget.test.ts` 4 条静态门。首屏门 **315,616 B**（超内部预算 5,616 B 只 WARN，距硬线余 4,384 B）、常驻 **4,190 B**、真实首载 **319,806 B**（硬线内，余 194 B）、测试 **71 文件 975 条**；P0/P1 为 0，`BACKLOG.md` 已无 `open`（B-229 → `fixed`）。UNVERIFIED：真机断言走 ego 浏览器 CDP 57270（9222–9226 无监听）；CI 三处裸调用 `measure-first-screen.mjs` 未跑（不 push）、真实中文 IME、真 WebView2 宿主未跑。新踩坑见第 8 节末 3 条。

第 140 轮（1 轮，3 条、回滚 0 条）按用户 2026-11-21 队列的两条 UI 共用一套布局：右栏改成贴窗口右缘的网格轨（`grid-template-columns:minmax(0,1fr) var(--rail-width,320px)`，可拖宽 **280–520**、栏头可折叠成右缘展开钮、窄窗仍走顶栏「批注」抽屉；批注卡按 `from` 升序，点卡先 `focus()` 再选句），「与打开时相比」从右栏悬浮小窗改成顶栏「对比」切换的全宽模式（面板仍是 lazy chunk，`diffView(…,{maxRows:2000})`，长文只显示改动块 + 2 行上下文、2,000 行截断、`ul` 自己滚；点行剥 Markdown 标记后回正文，空行/removed 行不定位；Esc 退出回「对比」；面板开着时工具栏 `inert`、`Ctrl+Z/S/K/F` 不动作；换篇与切视图都收掉）。体积：删旧 `.rail-diff-open`/浮层网格 CSS 与 `MarginRail` 对比链抵消后净增 **+1,315 B**（真实首载 319,806 → **321,121**），按任务授权把硬线 320,000 → **325,000**（`measure-first-screen.mjs` 默认 `--max`、AGENTS/README/BRIEF 同步；超过 325,000 必须拆批）。门禁：`npm run verify` exit 0 **PASS**（门 **316,648 B** / 常驻 **4,473 B** / 真实首载 **321,121 B**，余 3,879）、`npm test` **71 文件 979 条 0 fail**、`roundtrip` 不跑（未动编辑器/序列化）；自写 E2E `.tmp/e2e-r140-a.mjs` **36/36**、`.tmp/e2e-r140-b.mjs` **39/39**（ego CDP 57270、1440×900 + 1024×700、假 FSA、mock 分析流、`autoSave:false`），0 pageerror；六图在 `shots/round-140/`。UNVERIFIED：真 WebView2 宿主、真实中文 IME、真实 FSA、窄窗抽屉下真人拖拽。

第 141–143 轮（首轮 141，9 个代理；142/143 为一批，回滚 0 条）按用户 2026-11-21 反馈收口「保存/新建走死路」与「无用 UI 多」：第 141 轮把保存失败提示改成中文 + 文件名 + 「另存为」（新 `src/lib/saveError.ts` 的 `describeSaveFailure`），并在打开文件夹时探一次写入（`ensureWorkspaceWritable`），但把探测做成了常驻错误 toast、文案里还漏出 W3C 英文原文；第 142 轮修掉这两个自身缺陷（`BACKLOG` 记 **B-269**）：`saveError.ts` 新 `writeReasonOf(error)` 按 `DOMException.name` 给中文短原因、不拼 `error.message`（`trash.ts` 11 处全换），`ensureWorkspaceWritable` 只记 `trashReason` 不再弹 toast，原因交给文件树那行 `.tree-write-warning`；`FileTree` / `TreeActions` 的「＋ 新建」与「新建文件夹」不再 `disabled`，失败改走 `writeReasonOf` + `startNewDocument()` + 中文提示，用户在死路里仍能「另存为」；第 143 轮按设计语言做减法（**B-270**，用户 2026-11-21「无用 UI 多、要精简，参考 Typora」）：删整行常驻格式栏（11 → 0，格式只留键位与菜单）、顶栏只留 文件▾/分析/保存/插入▾/批注（导出▾、`?`、设置、对比分别进文件菜单与帮助组）、文件菜单分文件/导出/视图/帮助四组（视图 5 项 `role="menuitemradio"` + `aria-checked`，`Ctrl+Alt+E` 开菜单并聚焦导出首项，`F8` 专注并补进快捷键一览）、状态栏只报写作事实（字数含选区、自动保存、草稿恢复、删除撤销、缩放；元数据进字数面板）、右栏 `.rail-head` 并入页签行；新 `docs/design-language.md`（8 条原则 + 44→25 常驻控件计数表 + 19 行等价入口表）。体积：真实首载 321,121 → 141 轮 **321,950**（+829）→ 142 轮 **322,116**（+166）→ 143 轮 **321,273**（−843；门 **316,793** / 常驻 **4,480**，硬线 325,000 余 3,727）。门禁：`npm run verify` exit 0 PASS、`npm test` **72 文件 1003 条 0 fail**、`roundtrip` 不跑（未动编辑器/序列化）；r143 另跑 `keyboard-acceptance` 52/52、`export-acceptance` 7/7、`export-math-acceptance` 10/10、`.tmp/e2e-r140-b.mjs` 38/38；tester 自写 `.tmp/e2e-r143-tester.mjs` 35/35、0 pageerror，并用 `git stash push -- src/` 量到首卡 top 143 → 107。UNVERIFIED：真 WebView2 宿主（`F8` 是否被宿主吞掉）、真实中文 IME、macOS 宿主、真实 FSA、真实 Low IL 桌面双击。

第 144 轮（1 轮，6 个代理，2 条、回滚 0 条）按用户 2026-11-21 的另外两条反馈：① **取消首屏体积硬线**（`BACKLOG` 补 **B-271** 并标 `fixed`）：`scripts/measure-first-screen.mjs` 的 `--max` / `--real-max` 默认 null，`npm run verify` 照旧打印 total / resident / real 与 `headroom=none`、退出码恒 0，显式传值才 exit 1（tester 把 `dist` 副本撑到真实首载 **337,547 B** 仍 exit 0），非体积守卫（katex/lazy/mermaid 禁入、常驻 seed 0 命中、门与常驻重复计数）保留；CI 三处裸调用参数未改，因此不再因体积红；安装包硬线 50,000,000 B（内部 45,000,000 B）不动；AGENTS §3/§4、README、BRIEF、`docs/design-language.md` §5 同步。② **只读工作区 UX + 新建 / 命名 / 另存为闭环**（**B-272** `fixed`）：写入探测只落 `folderReadOnly` 状态、不存原因文本、不弹 toast（晚到结果按代际丢弃，`TypeMismatchError` 不算只读），`FileTree` 删 `.tree-write-warning` / `trashReason`，树头换成 `span.tree-readonly-badge`「只读」（非按钮、不进 Tab 序）；只读里「＋ 新建」不试写、直接 `startNewDocument()` + 标题输入框聚焦 + info 提示；顶栏标题可双击改或走「文件 → 重命名文档…」（`validateDocName`，名字没变算成功），有句柄 + 可写走 `renameFile` 真 move、无落点只改文档名；`saveIntoWorkspace` 用新 `freeRootName(docNameRef.current, …)`，`performSaveAs` 上移并返回 boolean，`performCommit` 在「只读 + 无落点」时直接走另存为。体积：真实首载 321,273 → **323,210**（门 **318,723** / 常驻 **4,487**，只记录不阻塞）。门禁：`npm run verify` exit 0 PASS、`npm test` **73 文件 1013 条 0 fail**（新增 `rename.test.ts` 7 条 + `freeRootName` 3 条）、`roundtrip` 不跑；tester 自写 `.tmp/e2e-r144-tester.mjs` **44/44、0 pageerror**，`keyboard-acceptance` 52/52（菜单插入「重命名文档…」后两条固定项序断言改了脚本）；`newfile-acceptance` 2 条 FAIL 记 P2 **B-273**（外部删除/改名 + 刷新后 `Ctrl+S` 与「只能另存为」提示不一致）。UNVERIFIED：真 WebView2 宿主、真实 Low IL 桌面双击、真实 FSA 的 `move` 与权限三态、真实中文 IME、macOS 宿主。

第 145–146 轮（4 个代理，两轮一批、回滚 0 条）按用户 2026-11-21 队列收口「新建/保存走死路」与「界面可调 + 目录不同步」：第 145 轮（A 轮）**撤掉第 144 轮的只读预探测**（`ensureWorkspaceWritable` / `folderReadOnly` state+ref / `folderProbeEpochRef` / 树头 `.tree-readonly-badge` 与 `aria-describedby` / 对应 CSS 全删）——打开文件夹只读、不试写，写不写得等真要写时再判。新建入口统一到 `newFileInWorkspace()`（菜单「新建」与 `Ctrl+Alt+N` 同一条，旧 `newDocument` 删除）：有文件夹恒先 `getFileHandle(nextNewName(space),{create:true})` 建根目录，失败才 `newDocumentForNaming()` + 中文提示「新建失败：{writeReasonOf}。已打开空白文档；按「另存为」选一个能写的位置。」；`performCommit` 无落点先 `saveIntoWorkspace`，新 `isWriteDenied`（`NoModificationAllowed`/`NotAllowed`/`InvalidState`/`Security`/`NotFound`）自动转 `performSaveAs`（取消＝「已取消保存」），其余错误照旧进 catch；改名不再被「只读」状态拦，直接试一次 `renameFile`。`saveError.ts` 新增 `SANDBOX_HINT`「如果一直失败，请从正常桌面双击启动 Sidelight 再保存：受限账户或沙箱里，应用不能写普通文件夹。」补进四条写类，`InvalidState`/`Security` 不再拼 `error.message`（`saveError.test.ts` 20→29 条，含 `isWriteDenied` 与三条静态门）。第 146 轮（B 轮）左栏可拖宽 **200–480** 并落盘：`settings.sidebarWidth` 默认 218、`clampSidebarWidth`、缺键读 218、越界夹取、**不升 `SETTINGS_VERSION`**；`.sidebar` 内联 `--sidebar-width`，右缘 `.sidebar-resize`（`role=separator`、`aria-valuemin/max/now`、`tabIndex=0`）拖动只改 style、`pointerup` 才 `setSettings`+`saveSettings`，←/→ ±16 立即落盘，收起 44 且不渲染把手，窄窗 40vw 封顶；左右两个拖宽把手常显 2px 竖条。**目录变化自动刷新**（新 `src/lib/autoRefresh.ts`：`POLL_INTERVAL_MS=2500`、`MIN_GAP_MS=800`、`OBSERVER_DEBOUNCE_MS=300`、`treeSignature` / `shouldAutoRefresh` / `observerCtor`，最小本地类型、无新依赖）：`refreshTree` 新 `mode:'background'`（不取消自动保存、不置 `treeRefreshing`、不 announce、不动 `activeFile`/`saveTarget`、失败静默留旧树、`treeSignature` 未变跳过 `setWorkspace`），effect 依赖 `workspace.rootHandle`——有 `FileSystemObserver` 就递归 observe（回调 300 ms 合并），否则仅页面可见时 2.5 s 轮询；`window.focus` 与 `visibilitychange`→visible 立即补一次（共用 800 ms 节流）；`runAutoSave` 撞上在飞的刷新改为重新排队而不是直接 return。体积：真实首载 322,938 → **323,975**（门 **319,489** / 常驻 **4,486**，只记录不阻塞；对第 144 轮 +765）。门禁：`npm run verify` exit 0 PASS、`npm test` **74 文件 1028 条 0 fail**（`autoRefresh.test.ts` 6 条 + `settings.test.ts` +4）、`roundtrip` 不跑（未动编辑器/序列化）；tester 各自独立未读 `impl.md`：`.tmp/e2e-r145-tester.mjs` **33/33**、`.tmp/e2e-r146-tester.mjs` **29/29**、均 0 pageerror，`keyboard-acceptance` 52/52（`theme-acceptance` 因第 143 轮「设置」进文件菜单而过期，与本批无关）。环境：开工时 5175 与 57270 都没监听，两轮各自起 `npx vite --port 5175 --strictPort`，ego Edge 实际调试端口 **60843**（`browser.json` / `DevToolsActivePort`，`reset.mjs` 指它）。UNVERIFIED：真 WebView2/macOS 宿主、真实 Low IL 桌面双击、真实 FSA（假句柄）、真实中文 IME、`FileSystemObserver` 真回调与 `visibilitychange` 分支、`pageZoom≠100%` 拖拽换算。`BACKLOG` 不动（两轮都是用户反馈项与计划新增项，无对应 ID），**B-273 仍 `open`**。

下一步写在 README 末节。改完状态就更新那一节，别另开地方。

## 7. 交接

收工改三处：README 的「现在能做什么」与「现在不能做什么」、CHANGELOG 当次条目、被推翻的 ADR；轮次结束由根代理更新 `docs/iteration/STATE.md`。做不到的事写清楚原因，别留给下一个人猜。

发现池在 `docs/iteration/BACKLOG.md`（P0/P1/P2/deferred）。P2 可以之后一点点完善，不阻塞停止。

## 8. 踩过的坑（改之前先看这里）

- **PowerShell 脚本必须带 UTF-8 BOM**：`host/build.ps1`、`packaging/*.ps1` 含中文；Windows PowerShell 5.1 按 ANSI 读无 BOM 文件，会报 `TerminatorExpectedAtEndOfString` 之类假语法错误。用 `[IO.File]::WriteAllText(path, text, New-Object Text.UTF8Encoding($true))` 保存。
- **版本号不要写死**：`host/build.ps1` 从 `package.json` 生成 `AssemblyVersion`；`packaging/*.ps1` 从 `package.json` 读版本。发版后核对 Release 资产文件名里的版本，v0.32.0 曾发出 0.31.1 的 Windows 包。
- **WebView2 默认吞加速键**：宿主必须设 `core.Settings.AreBrowserAcceleratorKeysEnabled = false`，否则 `Ctrl+K/P/F` 到不了页面。改完跑 `host-smoke` 的「加速键」断言。
- **WinForms 的 `System.Windows.Forms.ApplicationConfigurationSection` 会让宿主启动即报「配置系统未能初始化」**：不要往 `Sidelight.exe.config` 加这个节；高分屏只靠 `app.manifest` 的 `PerMonitorV2`。
- **`/__annotations` 没有缓存时返回 200 空 v2 store，不要 404**：404 会在控制台留错误并让 `host-smoke` 的「0 错误」失败。
- **`host-smoke` 做 FSA 前先关掉快速打开浮层**：`Ctrl+P` 测试后不按 Esc，遮罩会拦截「打开文件夹…」。
- **CDP 9333 会被遗留 Edge 占用**：宿主会连到旧页面（旧文档、pages=3）。跑 `host-smoke` 前确认 9333 无监听，必要时杀掉占用进程。
- **WebView2 数据目录**：优先 `%LOCALAPPDATA%\Sidelight\WebView2`，实际常见 `%LOCALAPPDATA%\Sidelight\EBWebView`；清数据要两个都看。遗留 `侦察-22.md` 这类假失败多来自旧数据。
- **会话恢复不自动要权限**：IndexedDB 只存 FSA 句柄；`queryPermission` 为 `prompt` 时只显示「继续上次」，点击后再 `requestPermission`。宿主文档优先，但要尝试恢复工作区树。
- **批注 v2 迁移先备份**：`.sidelight/annotations` 从数组升 `{v:2,annotations,notes}`，写前留 `.bak-*`；未定位条目不删文件，转 `unresolved`。
- **重跑批注必须整窗替换**：`replaceInWindow` 去重/复用 id；只追加会让卡片翻倍、位置错乱。
- **测试脚本选择器会过期**：DOM 改动后先改脚本再判产品失败；`data-safety` 的 `.editor`、`host-smoke` 的 `/__annotations` 404 都属此类。
- **智能标点会改键盘输入本身**：`handleTextInput` 命中要 `return true`，不命中必须 `return false`（返回 `true` 会截断后面的输入规则，反引号→内联代码、`---`→分隔线都会坏）。新增输入规则后先跑 `keyboard-acceptance`：它会在中文后打 `?`，现在上屏 `？`，断言已改成两种都接受（第 33 轮）。
- **首次启动不要加载示例文档**：示例只要是 dirty 状态，`Ctrl+N` 新建会先弹「切换文档」三选一，用户会以为新建坏了；首启必须是空白 `未命名.md`。
- **长开的 CDP 会话可能执行 App.tsx 的中间版本**：dev server 的 `/src/App.tsx` 已是新版、磁盘也是新版，但页面里跑的还是 HMR 没应用的那一版（第 29 轮就这样：草稿守卫是新版，超大文件提示还是旧版）。判「产品没修」前先 dump 实时 handler：`document.querySelector('.file-tree')` 的 `__reactFiber$*` 向上找 `memoizedProps.onOpenFile.toString()`；与源码不符就重启 dev server，别改产品代码。反过来也会变新：第 30 轮计划写成「dev server 交付旧模块」记了 UNVERIFIED，验收时同一 URL 已是新模块（`tooLargeNote` 2 处 → 3 处）——「测不到」的结论在开测前也要重测一次。
- **`scripts/export-acceptance.mjs` 结尾的 `browser.close()` 会断掉 CDP 连接；删掉它以后 CDP 连接会吊住 Node 进程不退**：改这类脚本时用末尾 `process.exit(...)` 收尾（第 30 轮实测：`connectOverCDP` 下 `browser.close()` 后 9222 的 Edge 进程仍 UP，只是 Playwright 断连）。`keyboard-acceptance.mjs` 仍带 `browser.close()`，安排在最后跑最稳。
- **带中文的手写 e2e 脚本不要用 PowerShell 字符串替换改**：`Get-Content -Raw | -replace | Set-Content` 会把 UTF-8 中文读成 ANSI 再写回，脚本里选择器全变乱码。改 `.tmp/*.mjs` 用 write/edit 工具。
- **在 PowerShell 命令里用中文正则去 `-match` 抓文本会静默假阴**：`$c = (Invoke-WebRequest 'http://localhost:5175/src/components/StatsDetail.tsx').Content; $c -match '中日韩字'` 返回 False，不是模块陈旧——控制台按 ANSI 解码 UTF-8，中文字面量与会话解码不一致。判「dev server 交付旧模块」前先用 ASCII 标记（`panelRef`、`sinkListItem`、`openLinkRef.current = `）或 `-match '\u4e2d\u65e5\u97e9\u5b57'` 复核；读中文用 `read` 工具，不要用 `Get-Content`。
- **`scripts/keyboard-acceptance.mjs` 会覆盖 3 张已跟踪的历史截图 `shots/round-05/`**：它对 `shots/round-05/t1-skip.png` 等路径写盘，跑完 `git status` 会多出改动。按计划跑完立刻 `git checkout -- shots/round-05/` 还原，别把它当本轮证据提交。同类的还有 **`scripts/fidelity-acceptance.mjs` 写 `shots/round-10/`（3 张）**（第 39 轮实测），跑完一样要 `git checkout -- shots/round-10/`。
- **`Select-String -Pattern` 是 .NET 正则，`git grep` 默认 POSIX BRE**：写 `-Pattern '820000\|850000'` 匹配的是字面竖线，恒 0 命中——要写多模式（逗号分隔 = 或，如 `'820,?000','850,?000'`，`?` 同时抓有/无千分位两种写法）；`git grep` 要显式 `-nE` 才有真 `|`。每条「0 命中」验收都必须先贴改前 >0 的正向对照（第 35 轮 P1）。
- **原生命令参数里的 `"` 在 PowerShell 下会被吃掉，单引号也救不了**：`git grep -nF 'RMDir /r "$INSTDIR\www"' -- packaging/installer.nsi` 在改后仍 **0 命中、exit 1**（git 实际收到去掉双引号的模式），会被当成「改动没落地」。含 `"` 的模式改用 PowerShell 原生 `Select-String -Path <文件> -Pattern '…' -SimpleMatch`（无传参层），并用同文件另一行同类模式作正向对照；只有不含 `"` 的模式（如 `'^Icon "'` 之外）才适合交给 `git grep`（第 45 轮）。
- **文档里写死的安装包字节，要在最后一次 `npm run build` 之后量**：第 45 轮先编了 setup（1,304,596 B）后改 CSS 重建 `dist`（+83 B），三个文档里的字节与 `www` 目录字节全部过期；用最终 `dist` 连编两次同值（1,304,634 B）才算数。改完 `src/` 后重量的顺序是 `npm run verify` → `installer.ps1 -AssocDryRun` → 抄数字（第 45 轮）。第 46 轮起 `README.md`/`packaging/README.md` 不再写死字节，只留「以 Release 页 `SHA256SUMS-<版本>.txt` 为准」；同轮给 `installer.ps1` 加了 payload 版本门（`host\bin\Sidelight.exe` 的 FileVersion 必须等于 `package.json`）。
- **PowerShell 的 `param()` 必须是脚本第一条语句**：放到 `$ErrorActionPreference = 'Stop'` 之后是语法错误（不是运行时错误，`Parser::ParseFile` 会报、PowerShell 直接拒绝运行）。第 46 轮给 `verify-installer.ps1` 加 `-Setup`/`-PreflightOnly` 时踩到；注释块在 `param()` 之前是允许的。
- **ProseMirror 插件的 `view` 是插件 spec 的顶层字段，不是 `props.view`**：`props` 只收 EditorProps（`decorations`、`handleKeyDown`…），把 `view` 写进 `props` 会被静默忽略——插件永远不调用它，装饰也就永远不重建（第 46 轮 Mermaid 切主题重绘时必须用 `new Plugin({ view(editorView) {…} })`）。
- **`Decoration.widget` 的 `spec.key` 不变时 ProseMirror 会复用旧 DOM**：改了缓存键但没改 widget key，看起来像「渲染没更新」。key 要带上会变的那一维（第 46 轮用 `mermaid-${renderKey}@${pos}`：只带 hash 时同一文档两个相同代码块会撞 key）。
- **`powershell -NoProfile -Command "…"` 的双引号会先展开变量**：套壳跑 `$e=$null; [Parser]::ParseFile(…, [ref]$null, [ref]$e); $e.Count` 会被展开成 `=; …[ref], [ref]); .Count`，实测 exit 1 加三条假报错。语法解析在当前会话直跑，或外层用**单引号**（第 35 轮）。
- **源码模式里 `.ProseMirror` 不在 DOM**：`focusEditor()` 是空操作，输入框卸载后焦点掉 `body`；预览 pane 是 `contentEditable=false` 且无 `tabindex`，`.focus()` 同样无效。Esc 收尾按模式分派焦点，别一律 `focusEditor()`（第 35 轮）。
- **`FindBar` 的 Esc 必须 `stopPropagation()`**：它先关自己，同一个 Esc 继续冒泡到 window 的 Escape 分支时 `findOpen` 已是 `false`，于是连带退出源码/预览——一次按键两个动作。新增「Esc 关某 UI」时先看 window 分支的闭包快照（第 35 轮）。
- **`scripts/measure-first-screen.mjs` 的位置参数解析会把 `--flag` 的值当目录**：`--target 280000` 曾让 `280000` 当 `--dir` → `readFileSync` ENOENT。新增 flag 时同步改 `positional` 的过滤（跳过 `--` flag 及其后一个值）（第 35 轮）。
- **`Select-String` 数「正文段落里的 `br`」会把表格单元格里的算进去**：`.ProseMirror p br` 也命中 `td`/`th` 内的段落（单元格内容也是 `p`），第 39 轮差一点把 T1 判成「正文 `<br>` 也被换成换行」。要按「正文」口径数就加过滤：`[...document.querySelectorAll('.ProseMirror p br')].filter((b) => !b.closest('td, th'))`。
- **DEV 埋点是 `performance.mark`，dev 下每个 name 两条**：`src/main.tsx` 是 `<StrictMode>`，首次载入的 effect 跑两遍，5 个标签共 **10 条 mark**（第 39 轮 1 MB 实测 `[sl-load-start, sl-parse-done, sl-dispatch-done, sl-serialize-done, sl-sync-done] × 2`）。读数按 name 取**最后一条**（`.at(-1)`）算单遍，先等条数连续两次不变再取；不要 `clearMarks`（同名两条是两遍的物证），也不要拿这 5 个标签测逐键/切模式（会与整篇载入混在一起）。
- **`escapeHtmlForParse` 的围栏判定比 CommonMark 宽**：`mapOutsideCode` 把任意缩进、任意长度的 ``` 都当围栏，marked 只认 ≤3 空格缩进，于是「4 空格缩进的开栏 + 下一行裸 HTML」里那行不再转义、被当 HTML 块（第 41 轮实测丢标签；改前是保留实体文本）。要改就用 CommonMark 严格围栏判定（收尾行不带 info string）；`fenceMap` 同时被 `risk.ts` 的往返/损失判定用，别只改一处。
- **按文本节点整节点 `replaceWith` 做批量替换，会把该节点里的页边批注区间一起映射塌**：第 50 轮实测「全部替换」后 `.annot` 1 → 0、store 被清空，而正文长度与 `Ctrl+Z` 都看不出坏。被批注盖住的文本节点要退回逐条替换（`src/App.tsx` 的 `replaceEvery`）；判「批注没坏」只信真跑批注的脚本（`.tmp/e2e-r50-impl-t2-ann.mjs`），别用静态 grep 代替。
- **`PluginKey` 的 `key` 带 `$` 后缀**：`new PluginKey('sidelightFind')` 实际值是 `sidelightFind$`（`createKey`），用 `spec.key === 'sidelightFind'` 找插件会 0 命中，随后的 `setMeta(undefined, …)` 静默无效——两次读数一样就会错判「装饰不是瓶颈」。要写 `spec.key?.key?.startsWith('sidelightFind')` 并先断言拿到插件，拿不到就记 UNVERIFIED。
- **不要过度设限**：要求"安装包尽可能小"，结果自己设置了上限，反而很多能增加体验的功能没做。记住：**稳定性>核心功能>体积优化>节省Token>工作速度**。
- **marked 的 tokenizer 不能靠 `return false` 关掉单个 `~` 的删除线**：`manager.instance.use({ tokenizer: { del() { return false } } })` 之后 marked 会落回基础 GFM 规则，`H~2~O` 仍是 strike（第 40 轮实现实测）。要改就用行内扩展把「不成对的单个 `~`」当 `text` token（`src/lib/tilde.ts` 的 `loneTildeText`）；`WeakSet` 只按 manager 去重，但同一进程里多个 manager 重复 `use()` 不报错（已测）。单测 + 应用内 E2E 都要跑，别只信 tsc。
- **正文 Tab 缩进的 E2E 断言会被载入期点击假阴**：文档刚载入时先 `page.click(段落)`、再插 `page.evaluate` 读状态、然后才按 `Tab`，ProseMirror 的选中位置会被重置到文首 `1/1`，`Tab` 就落进 `src/App.tsx` 的 skip-link 分支（`from === 1 && to === 1` → `return false`），浏览器默认动作把焦点移走 → 断言读到 `tabDelta:0`、连 `Esc` 也不命中（第 42 轮 tester 实测；产品代码没问题）。点击后停 200–250 ms 再按键；先把基线读完再点、点完立刻按键也行。
- **Tiptap 输入规则里 `\s$` 会把 Enter 也算成空格**：`@tiptap/core` 的 `inputRulesPlugin.handleKeyDown` 在 Enter 上用 `text: "\n"` 调 runner，`/\[ \]\s$/` 这类规则会被回车复用（转换触发、换行被吃）。末尾要匹配真正输入的字符就写字面空格；`src/lib/taskListInput.ts` 的 `TASK_MARKER` 是这么写的（第 44 轮）。
- **E2E 不要点 `.doc-column .ProseMirror` 容器中心**：编辑器底部永远有一个尾随空段落，点容器中心常把光标放进它，后续 `Enter` / 打字都落在列表外，看起来像「任务项按 Enter 不续项」的假红（第 44 轮 tester 实测）。要点段落就点 `.ProseMirror p` 或目标结构里的具体 `p`，点完停 200–250 ms。
- **1 MB 文本挂进 `<textarea>` 本身就是 0.5–1.7 s 的原生排版**：第 53 轮实测同一 1 MB 文本 `<textarea>` 仅布局就要 486–1,527 ms（`wrap=off` 486 ms），同文本 `<pre>` 只 153 ms；`contain` / `spellcheck` / `wrap` 都降不下来。把「1 MB 切源码 ≤300 ms」当目标就必须换源码显示方式（虚拟化或非 textarea），靠优化卸载/隐藏到不了。该轮返修未达门槛已回滚，数值留作下次 B-115 的基线。
- **`hidden` 收起布局后 `scrollTop` 归零，且 `focus()` 引起的滚动排在 rAF 之后**：要把阅读位置还原就得查两次 rAF——只查一次时 100 KB 绿、1 MB 红（第 53 轮实测，易假绿）。
- **预览面板根节点也带 `.ProseMirror` 类**：数「预览里没有编辑器」要写 `.ProseMirror:not(.preview-pane)`，直接数 `.ProseMirror` 会得到 1 条假红（`src/components/PreviewPane.tsx:79`，第 53 轮）。
- **dev server 的 Vite transform cache 对 `/src/styles.css` 不失效**：第 54 轮实测磁盘与 `dist/assets/*.css` 都已是新规则，`GET /src/styles.css`（含旧 `?t=<mtime>`）仍回旧字节，`?x=1` / `?direct` 才是新内容；WS `vite:invalidate` 两种 payload 都无效。判「CSS 改动没生效」前先比 dev server 交付字节；touch 该文件即恢复（不必重启），或 `<link href="/src/styles.css?direct">` 复挂。
- **`requestLoad` 的成功提示必须放在 `await` 之后**：`loadIntoEditor` 会 `setNotice(null)`，先 `show()` 的 toast 立刻被清掉，看起来像「打开没有反馈」（第 54 轮）。
- **`FileSystemHandle` 不能按 `kind` 收窄，合成的 `getAsFileSystemHandle()` 会 reject**：句柄变量要声明成 `FileSystemFileHandle | FileSystemDirectoryHandle | null`（否则 TS2740/TS2739）；合成 `DataTransferItem` 的那次调用返回 reject 的 Promise，取值必须 try/catch 并判 `.then`，`undefined` 与 reject 都当「没有句柄」（第 54 轮）。
- **`@tiptap/markdown` 复用全局 marked 单例，`marked.use()` 的行内 tokenizer 是 unshift**：同进程多个 manager 的 `use()` 会累积（带闸门的 tokenizer 会串味，单测只能一个 manager + 可变闸门）；后注册的排不到先注册的前面，`loneTildeText` 必须和新增 tokenizer 放同一次 `use()`、且数组第一个（第 55 轮）。
- **marked 17 的行内扩展每轮拿到的是「当前位置起的剩余串」**：`start()` 收到 `src.slice(1)`，返回下标要 +1 才是候选位，所以 `^` 锚点落在位置 0 时左向断言恒真——行内定界符的 flanking 只能做右侧，左侧靠「连续符号整段按字面吃」的守卫（第 56 轮）。
- **按「末尾标记」等 1 MB 载入会假阳**：`waitForFunction` 等的那串标记在上一档文档里也存在，立即满足；测载入必须从空白页载入并等 `sl-sync-done`（第 56 轮 perf 脚本实测）。
- **WebView2 初始化失败时 `RunErrorForm` 会挂住宿主进程**，第二次 spawn 被单实例 mutex 转发后即退，CDP 永远连不上；判宿主没起来先看 `host/bin/host.log` 的 `INIT-FAIL`（本机 `0x8000FFFF`），此时 loopback 仍可服务、`/__asset` 之类的端点结论仍有效。另：`$out = & Sidelight.exe --version` 不捕获输出（winexe 无控制台），要用 `| Out-String` 或 `cmd /c "... > file"`（第 57 轮）。
- **`.status-chip-quiet` 开局不存在**：要有选区/元数据/宿主文件名才出现；E2E 要先点段落、打字、`Shift+Home` 造选区，否则断言恒 missing（第 57 轮）。
- **性能门槛写成「≤ 改前基线的 N%」时，先确认改前基线不是 0**：第 61 轮 B-129 的 1 MB 档改前差本来就是 0 ms，「≤ 0 的 60%」字面不可达，tester 只能判门槛退化、记 UNVERIFIED。定门槛前先量改前值，差为 0 就换成「绝对值 + 机制单测」两条证据。
- **TOC 的隐藏不能只靠 CSS 给段落挂类**：第 61 轮用 `Decoration.node` 挂 `toc-source`，再按选区是否落在该段加 `is-revealed`（光标进入露出、可 Backspace 删除）；只隐 `<p>` 而不做 `is-revealed`，光标进那段就没有可见落点，用户改不了标记行。同理，预览面板的目录要另建一份（`tocActive` 由 `hasTocMarker` 给），别指望编辑器装饰跨到预览。
- **`.source-hidden` 要 `display:grid !important` + `min-height:0` + `padding:0` 三件套**：第 64 轮只写 `display:grid` 时被全局 `[hidden]{display:none!important}` 盖过，隐藏块又被 `min-height`/`padding` 撑回 272 px，看起来像「源码态没省时间」；三件套齐了才真收成 0 尺寸。常驻的只有编辑块，退出源码仍整块卸载预览。
- **1 MB 进源码的主力 long task 是卸载编辑器，不是 textarea 排版**：第 63 轮实测每轮第一条 long task 8.6–9.1 s（44,446 块被卸载），`wrap="off"` 只动 textarea 的 ~0.5 s（7 轮 p50 9,883 → 9,867，−0.16%）→ 按规则回滚；第 64 轮改「源码态保留编辑器」才把 p50 压到 1.2 s。判收益先看每轮第一条 long task，别把 ±300 ms 轮间噪声当优化。夹具每行都短时 `scrollWidth` 不会超 `clientWidth`，验横向滚动要另造单行 4,000 字的文档。
- **大纲改成 `role="tree"` 后折叠钮要 `tabIndex=-1` + `aria-hidden`，但 `aria-label` 必须留**：折叠钮进 Tab 序会让「51 条目 = 62 个 Tab 站」重现；删掉 `aria-label` 后 B-137 的 E2E 与鼠标路径按它找钮会 0 命中。折叠隐藏的是子行、被折叠的父行仍在（单测写成整行消失会红）；大纲页签按一次 Tab 就落首条 treeitem（文件树 `inert`），再按一次才离开 `.outline`。
- **Vite 会交付 App.tsx 的「混合版本」**：第 62 轮 `GET /src/App.tsx` 同时含新 import 与旧函数体，页面白屏 `hasTocMarker is not defined`，而磁盘与 `dist` 都是新代码；`(Get-Item src/App.tsx).LastWriteTime = Get-Date` 即恢复，不必重启。另：PowerShell 的 `*>` 在本机写 UTF-16LE（`ff fe`），node 读要 `toString('utf16le')`；`Out-File -Encoding utf8` 才是带 BOM 的 UTF-8。
- **源码态逐键排程不能先 `cancel` 再置 `true`**：那样每键多一帧 App 渲染（1 MB 每帧含 `countText`），1 MB 源码打字必红；要用同步 `autoSaveScheduledRef` 去重（第 66 轮）。
- **1 MB 重解析后编辑块摘掉 `hidden` 还要约 400 ms**：单次 rAF 的 `focusEditor()` 落在 `hidden` 未摘时静默失效（焦点停 `body`），要按帧重试到无 `hidden` 再 `focus()` 并还原 scroll；长任务卡主线程时 CDP `Page.captureScreenshot` 等不到遮罩（实测 4.1 s 超时），改用 `Page.startScreencast` 由合成器发帧（记得 ack）（第 67 轮）。
- **判「源码 textarea 仍在组合输入」只能在 `switchView` 入口读 `sourceComposingRef`**：Esc 链在 `switchView` 后紧跟 `focusEditor()`，textarea 先被 blur；CDP `imeSetComposition` 下 blur 会派 `compositionend`，但提交的是原始串 `zhong`，不能证明真输入法行为（第 69 轮）。切视图后立刻断言旧态也会假绿——先等 `waitForSelector('textarea.source-editor', { state: 'visible' })`（第 68 轮）。
- **提示气泡的类名是 `.toast` / `.toast-text`（`role=status`），不是 `.notice`**：按后者取文案恒空，会把「有提示」判成假红（第 69 轮）。
- **删除文件后的「下一个」候选要取删除前的树快照**：`removeFile` 在 `refreshTree()` 之后现算 `flattenFiles[index-1]` 会落错（被删项已不在树里），必须用删除前快照并排除被删 path；候选要逐个 `readNode`、读不出（>5.5 MiB 或抛错）就跳过，别让一个坏文件吞掉「已移到回收站 + 撤销」（第 70 轮，B-152）。
- **假 FSA 的 `getDirectoryHandle` 要按目录真实存在返回**：fixture 只认 `.sidelight`/`trash` 时，删子目录文件会让 `parentForPath` 抛 `NotFoundError`、toast 成「删除原文件失败」，误判产品删除失败；按 `files` 键前缀 `path + '/'` 判存在。另：列表态 `.tree-file` 不在 DOM，`snapshot().tree` 恒空，核树恢复要先切回树态（第 71 轮）。
- **公式 atom 的 NodeView 带 `contenteditable=false`，纯 `→` 会跳过它**：行内公式要 `Shift+→` 拉出选区、块级公式要 `↑`/`↓` 成 `NodeSelection`，才进得了 `Decoration.node` 的露出判据（第 73 轮）。`Decoration.node` 只对节点有效，对文本无效——`==高亮==` 是 mark，要用 `Decoration.inline` 收文本节点并**合并相邻区间**（`==a**b**c==` 是三个 text 节点，`mathReveal.ts` 的 `collectEqRanges`，第 74 轮）。
- **测「露出」类装饰别拿 `docChanged` 当唯一判据**：同一文档换选区 10 次必须拿到同一个 `DecorationSet`（`mathReveal.test.ts` 有这条），否则每次按键都在重建；`sl-parse-done` 增量只证明没重解析，证不了零重建。对照组重载后要先点进正文再按 `Ctrl+End`——焦点不在编辑器时它不动选区，新字落在文首，字节比较会假红（第 74 轮）；定位带 `==` 的段落别用 `innerText` 找 `==`（解析后是「前 高亮 后」），改按「高亮」定位。
- **tiptap `markInputRule` 的 match 必须带 `replaceWith`**：第 84 轮 B-214 的 `typedMatch` 只回 `{index,text}` 时整条规则空转——不报错、不转换，看起来像「输入规则没挂上」；补 `replaceWith` 才生效。单测要按「光标状态喂前缀」验，只验解析会漏。
- **`markPasteRule` 与输入规则共用同一份守卫**：第 86 轮 B-215 把 `typed` 的守卫复用成 `pasted`（去掉尾锚定），围栏内靠 `spec.code` 提前 return、行内代码内靠 excluded 守卫；两条已知残余别当回归——粘贴段紧邻已有 `=`（`x =` 后粘 `==红==`）看不到前一字符，`Input.insertText` 路径不转。
- **`changelog.test.ts` 是机械门：写第 N 轮小节后必须同步标题上界**：第 85 轮新门断「标题区间上界 = 正文最大轮次」，收尾写新小节却不同步标题会 1 红（报文会同时给出两个轮次）。
- **`npm run build` 链尾挂了 `scripts/host-www.mjs`**：构建会把 `dist` 镜像到 `host/bin/www`（先拷全部、`index.html` 最后，全成功才删多余；任一边缺失则跳过并 exit 0）。别手工编辑 `host/bin/www`，下一次构建会覆盖。
- **导出样式改一处要过两道门**：`export.test.ts` 既断 `STYLES` 里的声明值，又读 `src/styles.css` 做漂移门——只改导出不改 CSS（或反之）会红。
- **tiptap `addNodeView()` 的回调不传 `updateAttributes`**：第 87 轮改图片宽度时拿不到写属性的入口；要写节点属性用 `getPos()` 取位置再 `tr.setNodeMarkup(pos, …, attrs)`。拖拽期间只在 `style.width` 上跟手、`pointerup` 才提交事务，否则每帧一个事务。
- **`git grep` 默认不搜未跟踪文件**：第 87/88 轮新增的 `imageWidth.ts` / `emoji.ts` 还没 add 时，静态门对新文件恒 0 命中，会被误判「改动没落地」；要加 `--untracked`，或 commit 后按文件数复核。
- **判 dev server 死活只信 HTTP**：第 87 轮本机 `Test-NetConnection` / `netstat` 看不到 5175 监听，但 `fetch('http://localhost:5175/')` 返 200；别因端口列表为空就判「dev server 挂了」。
- **E2E 选择器按真实类名取**：第 89 轮全局搜索对话框是 `.global-search-dialog`（没有 `.global-search`，按后者 `waitForSelector` 恒超时）；空白新文档的 `.ProseMirror.innerText` 是 `'\n'`（占位符之外还有尾随换行），判「正文空」要先去掉空白再比。
- **输入规则的 code mark 守卫会挡住 ```` ``` ```` 建围栏**：第 88 轮实测 `Ctrl+E` 后按 Enter，新段仍带 code storedMarks（`<p><code>```</code></p>`），CodeBlock 输入规则被 `@tiptap/core` 的 `nodeBefore.marks` 守卫拦下；E2E 要先离开 code mark 再建围栏。
- **Tiptap 的 `chain().focus()` 会在下一帧再 `view.focus()`，把刚打开的 NodeView 输入框 blur 掉**：第 90 轮行内公式插入入口就这样把输入框弄丢、空 atom 随后按取消被删；行内插入不要 `focus()`，块级仍要（第 90 轮）。
- **对 leaf 节点 `setNodeMarkup` 是 ReplaceStep，撤销只回到「空节点」**：要让新公式一次撤回，提交事务得 `setTime(进入编辑时刻)` 与插入事务并入同一历史组（500 ms + 相邻判据）（第 90 轮，`src/lib/mathNodeView.ts`）。
- **块级公式的 `enter(isNew)` 可能先被 `selectionUpdate` 的 NodeSelection 调成 `enter(false)`**：`onBlockCreated` 再调时已在编辑态，Esc 就删不掉新建空块；要把 `isNew` 提升后覆盖（第 91 轮）。
- **用透明原生 `<select>` 盖在语言标签上最省代码，但别 `preventDefault`**：PM 的 mousedown/keydown 交给 NodeView `stopEvent` 挡掉即可，`preventDefault` 会让下拉打不开；`<select>.textContent` 是全部选项、断言要用 chip 元素文本。另：行内 atom 的 `locator.click()` 会被外层 `<p>` 拦截，按坐标 `mouse.click`；打开文件后 `Ctrl+S` 写回打开时的句柄，只有「另存为」走 picker（第 91 轮）。
- **`Transform.replaceWith(from,to,x)` 的第三参不是 `Slice`**：第 92 轮粘贴解析传 `new Slice(...)` 抛 `RangeError: Can not convert <p…>(1,1) to a Fragment`；要开口的切片必须走 `replaceRange(from,to,slice)`。
- **`Slice` 的 `openStart/openEnd` 决定「段中粘两段」的段数**：第 92 轮实测 0/0 → 4 段、1/1 → 2 段，只有 1/0 是计划的 3 段；`openEnd` 必须是 0，否则光标之后的旧文字会粘进粘贴内容。
- **`parseHTML: () => []` 的自定义 mark 内部复制粘贴必丢**：第 92 轮实测含 `==高亮==` / `^上标^` 的段落真 `Ctrl+C`/`Ctrl+V` 后 mark 归 0（字不丢），PM 的 slice 解析恢复不出来；要还原就得给这些 mark 补 `parseHTML`。
- **`addToHistory:false` 不等于「载入」**：App 每次 React 渲染都用它派发纯选区装饰事务（`src/lib/decorations.ts:35`，`steps:0`）；插件按「见到就清空 armed」会把刚武装的区间清掉，表现是逻辑全对、一次都不转换。判据要带 `tr.docChanged`（第 93 轮）。
- **`appendTransaction` 返回的补丁事务必须 `closeHistory`**：否则被 `newGroup` 判据并进上一段打字（`prosemirror-history/dist/index.js:278-280`），一次 `Ctrl+Z` 把刚打的字一起撤光；另外撤销还原出的字面定界符会被「插入即 arm」重新武装、又被下一条装饰事务收成公式——要按 `isHistoryTransaction(tr)` 只映射旧 armed、不 arm 新对（第 93 轮，`delimiterPair.ts`）。
- **`ResolvedPos.marks()` 在光标挪出 code 片段一位后为空**：行内代码守卫若只判光标就会漏（第 93 轮真机把代码里的 `$x$` 收成了公式）；要按「整对 `from..to` 范围 `rangeHasMark`」判。
- **按 `String(plugin.key)` 过滤探针要带大小写**：第 93 轮实际 key 是 `sidelightDelimiterPair$`，小写匹配恒 0 命中，会误判「插件没注册」。
- **`elementFromPoint` 会骗过「谁盖住谁」**：对话框打开时 `useDialogFocus` 给 overlay 的兄弟（`div.workbench`）加 `inert`，Chrome 命中测试跳过 inert 子树——第 137 轮改前「点确认框 = 命中确认框」也成立，能点但看不见。判绘制顺序只信 computed `z-index` + 截图；压暗确认框的是 `.rail-backdrop`（44、32% 黑）而不是抽屉本体，提到 46 要同时高过抽屉 45 与背板 44。
- **故意 abort 动态 import 时浏览器自己会打一条 `Failed to load resource: net::ERR_FAILED`**：按「0 console error」判会假红，要拆成 pageerror=0 + 只放行这条资源行（第 136 轮）。
- **验「失败留重新核对」不能在同一段落重跑分析**：`replaceInWindow` 复用旧 id 并保留旧 `sources`，失败态被旧出处挡住——要另起一段拿新 id（第 138 轮）。
- **`.tmp/*.json` 是真 UTF-8，但 `Get-Content -Raw | ConvertFrom-Json` 会按 ANSI 读成乱码并报语法错**（pwsh 7 也一样）：用 `[Text.Encoding]::UTF8.GetString([IO.File]::ReadAllBytes(...))`（第 138 轮）。
- **把常驻面板拆成 `React.lazy` 时，面板里的 `document` 级监听要跟着搬走**：第 139 轮先搬 JSX，Esc / blur 的 `document` 监听留在 `MarginRail.tsx`，面板一挂载就多一个全局监听，r101 的 ⑧（Esc 关面板后焦点还原）才红；`document` 监听与 `createPortal` 一起搬进 `RailDiffPanel.tsx` / `RailReviewPanel.tsx`，拆完先跑面板 E2E 再放宽。对话记录用 `hidden` 保 `turns`、`key={docKey}` 换篇清空，别把 `turns` 提回父组件。
- **`measure-first-screen.mjs` 的常驻口径靠手工 seed 名单**：`RESIDENT = [/^MarginRail-.*\.js$/]`，新增「启动即挂载」的 chunk 要手动加，否则真实首载少算成假绿；同一文件既在门里又在常驻时脚本会红（宁可红不出假 real）。第 139 轮起默认判 real，`--max` 就是真实首载硬线：文档/CI 里 `--max 316200` 一类旧门槛调用现在会红，`--no-resident` 才是旧的首屏口径。`index.html` 的 `modulepreload` 只有 entry / runtime / css 三条，懒 chunk 不在其中——判「有没有进首屏」看这三条，不看 `dist/assets` 文件数。
- **拆完组件后既有测试会按旧文件断言**：第 139 轮 `chat.test.ts` 8 处、`railChatReset` / `railDiffA11y` / `railModalGate` / `reviewLabelWording` / `revisionRefresh` 都要改读新文件（断言本身不放宽）；另 r96 的「源码态生成批注 disabled」第 132 轮起已过期（对话 textarea 属 `foreignTyping`，`Ctrl+/` 被吞），先点回正文再按，属脚本过期不是产品回归。
- **「对比」改成全宽模式后，`.rail-diff-overlay` / `.rail-diff-sheet` 仍被「在审」面板复用**：第 140 轮 A2 把 `RailDiffPanel` 从 portal 改成 `main` 的子节点，按「旧浮层没人用了」删这两块 CSS 会把在审面板的浮层外壳一起删掉（面板照旧挂 body、样式没了）。判「某个类没人用」要先在两块面板组件里 grep，不能只看被改的那个文件；`#diff-view` 自己另写 `.diff-view` 规则。
- **折叠右栏会让 `main` 的滚动条消失，`main.clientWidth` 因此 +10 px**：第 140 轮验收「折叠后正文列左移 =(railWidth+28)/2」实测 +179 而不是 +174，差 5 px 全来自滚动条第 1 次出现/消失（`(10)/2`）。断言这类「按轨道宽算的位移」前，先让夹具长到折叠前后都出滚动条；或按实测 `clientWidth` 差修正，别把公式写成常量。
- **ProseMirror 不在焦点时不会把 `state.selection` 同步到 DOM**：第 140 轮「点卡跳句」只调 `setTextSelection` 时滚动对了、`window.getSelection()` 仍空（看得见跳位、看不见选区）。要点卡即选中就先 `editor.commands.focus()` 再选；E2E 判「选区覆盖引文」读的是 DOM 选区，别拿 `.annot` 高亮代替。

- **删掉常驻工具栏后，按 `getByRole('button', {name:'表格'})` 取插入项会超时**：第 143 轮格式栏的「插入 ▾」搬进顶栏后，菜单项是 `role="menuitem"` 而不是 button；脚本要写 `.menu-wrap .menu [role="menuitem"]`，键盘验收同理。
- **全宽对比模式不要给顶栏整体 `inert`**：第 143 轮 CDP 点 `.file-menu-trigger` 报 element is inert（点不到触发器，退出对比只剩 Esc）；只禁用「插入」钮，菜单自己的 Esc / Tab 要 `stopPropagation()`，否则一个 Esc 连带关掉对比面板。
- **假 FSA 的磁盘键是文件名，不是 `工作区名/文件名`**：第 142 轮 `files.get('Main.md')` 才对，按 `工作区名/Main.md` 取到 `undefined`，会把「磁盘没改」误判 FAIL；另外「控件类型」与「可见可点」是两个口径（第 143 轮同一界面 25 vs 20，差 5 全是宽窗 `display:none` 的批注钮与右栏 ×），写计数门先说口径。

- **按固定菜单项序断言会随插入项过期**：第 144 轮「文件」菜单加「重命名文档…」后，`scripts/keyboard-acceptance.mjs` 两条「第 2 项 = 另存为 / ArrowDown×1」立刻红——菜单是数据驱动的，脚本要按文案从菜单 DOM 取项再走，别写死序号。
- **写盘失败原因文本不能当状态用**：第 144 轮只读判定若用 `writeReasonOf(error)` 的文案反推，会把 `.sidelight` 被占成文件（`TypeMismatchError`）也算成「只读」，树头就白挂徽标；判据只认 `error.name`，文案只给人看。

- **环境每批都可能变**：第 145/146 轮开工时 dev 5175 无监听（`node fetch` `ECONNREFUSED`）、ego CDP 57270 也没了（`reset.mjs` `ECONNREFUSED`），实际调试端口要从 `%LOCALAPPDATA%\ego-lite-linux\profile\DevToolsActivePort`（或 `ego_doctor` 的 `browser.json`）读，本批是 **60843**；照抄计划里的端口会白跑一轮。服务真没起就自己 `npx vite --port 5175 --strictPort`（「不要另起」指不要重启已存在的服务）。
- **断言「某字面量在 `src` 归零」时，测试文件自己在 `src/` 下**：第 145 轮把 `tree-readonly-badge` 这类串写进静态门，测试源码本身含该串会让门恒红；字面量要拆开拼（`['tree-readonly','badge'].join('-')`）。
- **Playwright 的 Chromium 自带 `window.FileSystemObserver`**：第 146 轮合成句柄 `observe()` 直接抛错退回轮询——要确定性测「没有 observer → 轮询 + `focus` 补刷」，得在**打开文件夹之前** `delete window.FileSystemObserver`。
- **`FileTree` 目录行的 `textContent` 带折叠字形**：第 146 轮目录行读出来是 `▸ sub`，按 `=== 'sub'` 找行 0 命中；断言前剥掉 `[▸▾]`。
- **`refreshingRef` 是停笔自动保存的隐形闸**：`runAutoSave` 原来见 `refreshingRef.current` 直接 return，新增任何刷新入口（第 146 轮 2.5 s 后台轮询）都会静默吃掉那一次保存；改刷新时要查这个早退是否该改成「重新排队」。
- **Low 标签的 exe 会被 Windows 按 min(用户, 文件) 启动**：在 Low 会话里构建/解压会把 `Sidelight.exe` 标成 Low；Medium 用户双击也变 Low，保存被 Windows 拒。用管理员运行 `packaging/relabel-medium.ps1`（或 `icacls <exe> /setintegritylevel Medium`）修；发布前必须跑 `icacls` 验证没有 `Low Mandatory Level`。2026-11-21 第 147 轮实测：Typora 无 Low 标签所以 Medium；Sidelight 便携 exe 带 Low 所以双击仍 Low。
- **删 `packaging/README.txt` 时必须同步删 `installer.nsi` 的 `File` 行**：第 147 轮只发 setup 时删了便携 README，NSIS 第 135 行仍 `File "..\packaging\README.txt"`；本地 `installer.ps1` 和 Windows release 构建都报 `File: ... no files found`，v0.32.2 第一次 release 因此失败。改 `.nsi` 后必须保持 UTF-8 BOM（无 BOM 会报 `Bad text encoding`），并在本地跑一次 `packaging\installer.ps1`。
- **发布 tag 不能指向失败提交**：v0.32.2 第一次 tag 指向 `db9de49`，release 失败且只有源码资产；修复提交后要把 `v0.32.2` 移到新提交并 force push，让 release 工作流重跑。重跑前先核对 `package.json`、CHANGELOG 标题与 `installer.nsi` 的 `File` 引用。
- **大推送前先看落后多少**：v0.32.2 发版时本地 `main` 落后远程很多，一次推了 4,733 个对象 / 85.05 MiB，网络 100–300 KiB/s，上传约 14 分钟。推送前跑 `git rev-list --count origin/main..main`，数量大就分批，别等发版当天才推。
- **Release 构建失败时 Release 页只有源码资产**：v0.32.2 第一次发布失败后，Release 只有 Source code，没有 setup.exe / SHA256SUMS。宣布发布前在 Release 页核对资产：Windows setup.exe、macOS zip、SHA256SUMS 三样都在。
- **新增的坑写进第 8 节，一行一条**：第 147 轮把三条新坑追加到第 9 节列表末尾，其中两条还挤在同一行；读的人会漏。第 8 节才是踩坑清单。

## 9. 迭代调度（v4，2026-11-20）

v3 的「一条一轮、每条都走 planner+critic+executor+tester、每轮全量门禁」实测 42 轮 / 约 21 小时 / 30 分钟一条；文案、24px、焦点这类小修也走四段，主要开销在这里。v4 分两档：

| 档 | 适用 | 代理 | 门禁 |
| :--- | :--- | :--- | :--- |
| 快车道 | 文案 / CSS / 24px / 焦点 / 单文件小修 | fixer + verifier，3 条一批 | 单条跑目标测试；批量末跑 `npm run verify` + `npm test`；改编辑器或序列化加 roundtrip |
| 慢车道 | P0 / P1、逻辑、序列化、跨文件 | planner → critic → executor → tester | 每条全量 |

- 复查：每 5 条或队列空时派 1 个提案者，只报 P0/P1；P2 进 BACKLOG，不阻塞。
- 定位：先用 CodeGraph CLI（`.tmp/codegraph/node_modules/@colbymchenry/codegraph/npm-shim.js query|node|callers|impact`），找不到再 read/grep；同一符号不重复查。
- 切档判据：改 <2 个文件且不动序列化 / 保存 / 批注模型 → 快车道；否则慢车道。
- 停止：队列空 + 复查 0 个 P0/P1；P2 不阻塞。