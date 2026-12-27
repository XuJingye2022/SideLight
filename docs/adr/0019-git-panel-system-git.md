# 应用内 Git 面板，调用本机 Git

状态：已接受（2026-12-27）；Git 目标、状态栏与工作区路径由 [ADR 0020](0020-host-workspace-and-git-status.md) 补充。

## 背景

issue #5 想要应用里的 commit / push 按钮。用户进一步澄清：担心的是把 Git 软件打包进安装包，不是不要界面。上一版 ADR 0018 把二者一起否掉，范围过大。

## 决定

- Sidelight 提供手动的 Git 面板：选择仓库、查看状态、提交、拉取、刷新。
- 只调用用户本机安装并在 `PATH` 中的 `git`。应用不打包 Git 二进制、MinGit、libgit2 或 Git 安装器，也不修改系统 `PATH`。
- 找不到 Git 时提示用户安装 Git 并加入 `PATH`；终端运行 `git --version` 能显示版本即可。
- 应用不保存 Git 凭据，不自动提交、自动推送或自动解决冲突；仓库路径只存在宿主内存，页面不发送路径或任意命令。
- 提交前要求页面没有未保存修改；`.sidelight/` 写入仓库 `.git/info/exclude`，不改 `.gitignore`；已跟踪 `.sidelight` 时拒绝提交。拉取只用 `--ff-only`，不 force、不 reset。

## 后果

- 版本管理依赖系统 Git；没有安装 Git 的机器只能看到安装提示，不能提交或推送。
- 认证由系统 Git/SSH 处理；真实远程认证需要用户自己的凭据配置。
- 自动同步不在本轮范围；以后另写 ADR。
