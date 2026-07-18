# 发布到 GitHub 的详细步骤（一步步来）

本文件是给维护者（你）看的发布清单，不是给使用者的 README。跟着点就行。

---

## 当前状态（发布前已就绪）

- 仓库已 `git init`，分支 `master`，首个提交 `451a777`，13 个源文件入库。
- 引擎二进制在本机：`E:/sdcpp/engine/sd-cli.exe`（commit b5d8120，Vulkan 预编译，已验证可跑 Z-Image Turbo）。
- `download_engine.bat` 里 `ENGINE_REPO` 还是占位 `YOUR_GITHUB_USERNAME/zimage-web`，需要改成你的仓库名。

---

## 第一步：在 GitHub 网页建一个「空」仓库

1. 打开 https://github.com 并登录。
2. 右上角头像左边点 **`+`** → 选 **`New repository`**。
3. **Repository name** 填：`zimage-web`
4. **Description**（可选）：`本地 AI 生图网页界面，专为老 AMD 显卡（Vulkan）设计`
5. 选 **Public**（公开，朋友才能免登录直接下 Release 里的 `sd-cli.exe`）。
6. ⚠️ **下面三个勾都不要勾**：
   - ☐ Add a README file
   - ☐ Add .gitignore
   - ☐ Choose a license
   
   > 原因：本地已经有 README.md / .gitignore / LICENSE。如果这里勾了，GitHub 会初始化出一份，
   > 你本地提交推上去时会因为「两边都有初始提交」而冲突（non-fast-forward）。保持空仓库最干净。
7. 点 **`Create repository`**。

---

## 第二步：把 `sd-cli.exe` 作为 Release 附件上传

> 这个文件**不进 git**（.gitignore 已忽略 engine/），只作为 Release 附件托管，朋友用 `download_engine.bat` 一键拉。

1. 建完仓库后，进仓库页面 → 右侧栏点 **`Releases`**（或地址栏直接访问
   `https://github.com/你的用户名/zimage-web/releases/new`）。
2. **Choose a tag**：输入 `v1.0-engine`（回车确认）。
3. **Release title**：`sd-cli.exe (Vulkan, b5d8120)`。
4. **Describe**（可选）：`Windows Vulkan 预编译引擎，commit b5d8120，已验证可跑 Z-Image Turbo。`
5. 把本机 `E:/sdcpp/engine/sd-cli.exe` **拖进 Assets 区域**（或点 `Attach binaries...` 选择它）。
6. 点 **`Publish release`**。

上传成功后，这个文件的直链就是：
`https://github.com/你的用户名/zimage-web/releases/latest/download/sd-cli.exe`
（正是 `download_engine.bat` 要下载的地址。）

> ⚠️ 注意：`download_engine.bat` 用的是 `releases/latest/...`。只要你以后**最新的那个 Release 里都带着 `sd-cli.exe` 附件**，链接就一直有效。
> 如果将来发一个不含该附件的新 Release，`latest` 会指向它导致下载失败——那时把 `download_engine.bat` 里的 `latest` 改成固定 tag（如 `v1.0-engine`）即可。

---

## 第三步：本地改 `download_engine.bat` 的 ENGINE_REPO

用记事本（或任意编辑器）打开 `zimage-web/download_engine.bat`，找到这一行：

```bat
set ENGINE_REPO=YOUR_GITHUB_USERNAME/zimage-web
```

把 `YOUR_GITHUB_USERNAME` 换成你的 GitHub 用户名，例如你用户名是 `xiaoshuijiao`：

```bat
set ENGINE_REPO=xiaoshuijiao/zimage-web
```

保存。

---

## 第四步：本地提交这个改动

在仓库目录下打开终端（Git Bash / PowerShell / CMD 都行），执行：

```bat
cd C:\Users\hezid\WorkBuddy\2026-07-12-13-15-36\zimage-web
git add download_engine.bat
git commit -m "docs: set ENGINE_REPO to my repo"
```

---

## 第五步：关联远程仓库并推送

```bat
git remote add origin https://github.com/你的用户名/zimage-web.git
git push -u origin master
```

- 如果推送时报「branch is currently named 'master'」之类，正常，直接 `git push -u origin master` 即可。
- 想让 GitHub 主分支叫 `main`（和 GitHub 默认一致），先执行：
  ```bat
  git branch -M main
  git push -u origin main
  ```

### 🔐 关于认证（最容易卡的一步）

GitHub **已经不支持用账号密码推送**。推送时如果弹窗/提示要输入用户名密码：
- **推荐**：装 [GitHub CLI](https://cli.github.com/)，执行 `gh auth login`（浏览器登录一次，之后推送免密）。
- 或：去 GitHub → `Settings` → `Developer settings` → `Personal access tokens` → 生成一个 token（勾 `repo` 权限），
  推送时 **用户名填你的 GitHub 用户名，密码处粘贴这个 token**（不是你的登录密码）。

如果本机装了 Git Credential Manager，首次推送会弹浏览器让你登录，登录后就会记住，之后免密。

---

## 第六步：验证

1. 刷新 `https://github.com/你的用户名/zimage-web`，应看到 README、server.js、bat 等 13 个文件。
2. 点 `Releases`，应能看到 `v1.0-engine` 及其附件 `sd-cli.exe`。
3. （可选）在另一台 AMD 机器上：`git clone` 你的仓库 → 双击 `setup.bat` → 双击 `start.bat`，验证端到端可用。

---

## 以后怎么更新

- **改代码**：正常 `git add` / `git commit` / `git push`。
- **换/更新引擎**：重新生成或拿到新的 `sd-cli.exe`，去 `Releases` 编辑 `v1.0-engine` 把附件换成新的（或发新 tag 并记得带附件）。
- **加模型**：改 `models.json` 后提交推送；使用者的 `download_models.bat` 会自动按新清单下载。
