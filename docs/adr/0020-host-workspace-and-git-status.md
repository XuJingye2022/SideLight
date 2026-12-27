# 桌面工作区由宿主持有路径，Git 状态显示在状态栏

状态：已接受（2026-12-27，本地测试版）

## 背景

浏览器 File System Access API 不把文件夹的绝对路径交给页面。宿主因此无法在已打开的文件夹里运行 Git。用户还要求状态栏直接显示当前 Git 状态与按钮，并允许对非仓库执行初始化。

## 决定

- 桌面端「打开文件夹」由宿主原生文件夹选择器完成；宿主保存随机 token 到绝对路径的映射，页面只拿 token 和显示名。
- 工作区文件操作通过宿主 token 完成。页面用 `HostDirectoryHandle` / `HostFileHandle` 适配现有 FSA 调用；浏览器和开发环境保留 FSA 回退。
- Git 的目标始终是当前工作区。页面不传路径、命令、远程地址、分支或 force 参数。Git 面板不再要求选择仓库。
- 状态栏显示 Git 状态标签、按当前状态决定的主按钮和「Git…」入口。状态机由 App 层唯一控制器提供，状态栏和面板共用。
- 非仓库可执行 `git init`；遵循 `init.defaultBranch`，不自动提交、不添加远程、不改 `.gitignore`，只把 `.sidelight/` 写入 `info/exclude`。
- 保留手动模式：不自动 fetch、不自动提交/推送、不 force、不 reset、不自动 merge/rebase。`pull` 只用 `--ff-only`。
- 首次发布只允许在无 upstream 且能确定远程时执行 `git push -u <remote> <branch>`；不猜多个远程。
- 本机没有 Git 时只提示安装并加入 `PATH`；不打包、不下载、不安装 Git，不保存凭据。

## 后果

- 桌面工作区依赖宿主文件 API；macOS 宿主需在真机验证。
- 旧版通过 FSA 恢复的工作区仍可读写，但没有宿主 token；需重新打开一次文件夹才显示 Git 操作。
- 状态栏在主按钮之外多了少量控件；窄窗只隐藏次要标签。
- 工作区路径和 token 存在宿主状态目录；页面存储不含绝对路径。
