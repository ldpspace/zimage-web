# zimage-web · 老显卡也能跑的本地 AI 生图网页

一个**零依赖**（仅 Node.js 内置模块）的本地文生图 / 图生图 / 局部重绘网页界面，
后端驱动 [`stable-diffusion.cpp`](https://github.com/leejet/stable-diffusion.cpp) 的 **Vulkan** 预编译引擎。

> 专为 **AMD 老显卡（无 CUDA）+ Windows + 8GB 显存** 这类机器设计。
> 网上教程默认 N 卡 / ComfyUI，这套机器缺开箱即用的轻量方案——本项目就是它。

## 界面预览

| 文生图（默认引擎 Z-Image Turbo） | 图生图 | 局部重绘（一键识别衣服 + 换装） |
|:---:|:---:|:---:|
| ![文生图](screenshots/txt2img.png) | ![图生图](screenshots/img2img.png) | ![局部重绘](screenshots/inpaint.png) |

---

## 功能

- **文生图 / 图生图**：默认引擎 `Z-Image Turbo`（DiT，Q6_K 量化），原生支持中文提示词，~2 分钟出一张 512²。
- **局部重绘 + 一键换装**：`SD1.5 · majicMIX Realistic v7 Inpaint` 引擎，配合「🎽 一键识别衣服」按钮——
  用人体语义分割（SCHP-ATR-18 ONNX）自动生成衣服遮罩，画笔只作微调。遮罩支持羽化 / 外扩 / 反转。
- **可选能力（代码已就位，按需加模型）**：ControlNet（SD1.5，canny 内置边缘提取）、LoRA / Embedding 增强、SDXL / FLUX 引擎分支。

---

## 硬件与软件要求

| 项目 | 要求 |
|------|------|
| GPU | AMD 显卡（RX 5000 / 500 系列等），**需开启 Vulkan** |
| 显存 | **8GB 推荐**（Z-Image Turbo Q6_K 约占用 6GB；换装 inpaint 更省） |
| 驱动 | 安装 **最新 AMD Adrenalin 驱动**（含 Vulkan runtime） |
| 系统 | Windows 10/11（本仓库脚本为 Windows 设计；macOS/Linux 可手动跑 `node server.js`） |
| 运行时 | [Node.js](https://nodejs.org) 18+（仅用于跑网页服务，不需要 Python 也能生图） |
| Python | **仅换装功能需要**：Python 3.10+ 建 venv 装 `onnxruntime`（CPU 推理，~0.5s/张） |

> 验证环境：RX 5500 XT 8GB + 24GB 内存 + Win11 24H2。

---

## 三步安装

```text
1) 装好 Vulkan 驱动 + Node.js（上面链接）。
2) 准备引擎 sd-cli.exe（二选一，详见下方「引擎」一节）：
     A. 双击 download_engine.bat   —— 先把文件里的 ENGINE_REPO 改成你的仓库名
        （你已把 Vulkan 版 sd-cli.exe 作为 Release 附件传上去了）；或
     B. 直接把已有的 Vulkan 版 sd-cli.exe 放进 engine\ 目录。
   然后双击 setup.bat（下默认模型 + 建 Python venv）。
3) 双击 start.bat    → 浏览器自动打开 http://localhost:7866
```

> 没有 `setup.bat` 也能用：模型清单见 `models.json`，引擎见下方「引擎」一节。
> 全部就绪后直接 `start.bat`。

---

## 引擎（sd-cli.exe / Vulkan）—— 重要

本项目跑在 **AMD + Windows + Vulkan** 上。但有个坑要先说清楚：

**官方 `leejet/stable-diffusion.cpp` 的 Release 没有 Windows 版 Vulkan 预编译。**
最新 Release（如 `master-782-b290693`）Windows 只有三种包：

| 包名 | 后端 | 适合 |
|------|------|------|
| `sd-master-*-bin-win-cpu-x64.zip` | CPU | 无独显 / 兜底 |
| `sd-master-*-bin-win-cuda12-x64.zip` | CUDA | **N 卡** |
| `sd-master-*-bin-win-rocm-*-x64.zip` | ROCm | **Linux** 上的 AMD 卡（不是 Windows） |

Vulkan 预编译目前只出现在 **Linux** 包里（`*-bin-Linux-*-vulkan.zip`）。
老 fork `stduhpf/stable-diffusion.cpp` 曾出过 `win-vulkan` 包，但那是 2025-02 的版本，
**还不支持 Z-Image**（Z-Image 于 2025-12 才加入），所以不能用在本项目默认引擎上。

**因此，要拿到「Windows + Vulkan + 支持 Z-Image」的 `sd-cli.exe`，有两条路：**

**路径 A（推荐，最简单）**：用维护者（也就是本仓库作者）已知的可用 Vulkan 构建。
把这份 `sd-cli.exe`（commit b5d8120，Vulkan 预编译，已验证可跑 Z-Image Turbo）作为
**Release 附件**上传到你自己的 GitHub 仓库，命名为 `sd-cli.exe`。然后：
- 编辑 `download_engine.bat`，把 `ENGINE_REPO` 改成 `你的用户名/zimage-web`；
- 双击 `download_engine.bat` 即可自动下载到 `engine\`。

**路径 B（自己编译，保证最新）**：从源码编译出 Vulkan 版。需要
[Visual Studio 2022 生成工具](https://visualstudio.microsoft.com/downloads/)（含 MSVC + CMake）+ [Vulkan SDK](https://vulkan.lunarg.com/sdk/home) + Git：

```bat
git clone --recursive https://github.com/leejet/stable-diffusion.cpp.git
cd stable-diffusion.cpp
cmake -B build -DGGML_USE_VULKAN=ON
cmake --build build --config Release
REM 产物在 build\bin\Release\sd-cli.exe ，复制到本仓库的 engine\ 即可
```

> 路径 B 编译出的版本只要 ≥ 2025-12（含 Z-Image 支持）就能用。想锁定本项目验证过的
> 行为，可用 commit `b5d8120`。

无论哪条路，最终 `engine\sd-cli.exe` 存在即可，`start.bat` 才能启动。

---

## 目录结构

```text
zimage-web/
├─ server.js            # 后端（零依赖），所有路径从 config.json 解析
├─ index.html           # 前端界面
├─ clothmask.py         # 一键识别衣服（人体语义分割 ONNX 推理）
├─ maskfeather.py       # 遮罩羽化 / 反转工具
├─ config.json          # 唯一要改的配置文件（默认无需改）
├─ models.json          # 模型下载清单 + 许可证
├─ start.bat            # 启动（清 7866 端口 + node server.js --open-browser）
├─ download_engine.bat  # 从本仓库 Release 下载 Vulkan 版 sd-cli.exe（需先填 ENGINE_REPO）
├─ download_models.bat  # 按 models.json 下载默认模型
├─ setup.bat            # 一键：引擎 + 模型 + venv
├─ README.md / LICENSE / .gitignore
├─ engine/              # sd-cli.exe（下载，不入库）
├─ models/              # 模型权重（下载，不入库）
└─ outputs/             # 生成结果
```

## 配置（config.json）

路径全部相对仓库根，换机器 / 换目录都不用改代码：

```json
{ "root": ".", "engineDir": "engine", "modelsDir": "models", "python": "" }
```

- `python` 留空 → 自动找 `venv/Scripts/python.exe`（Windows）/ `venv/bin/python`。
- 想用系统 Python：填绝对路径，如 `"C:\\Python311\\python.exe"`。

---

## 已知坑（这群机器必踩，已替你避开）

1. **Vulkan 不支持 `--diffusion-fa`（flash attention）**：加了会把整个 UNet 静默回退 CPU，
   512×768 从 ~30s 退化到 10 分钟级。本项目已默认不加。显存不够用 `--vae-tiling`，别加 fa。
2. **Hires Fix 上限 scale 1.5**（→768²）稳定；scale 2（→1024²）本机构建会栈溢出崩溃。
3. **`.bat` 必须纯 ASCII**：Windows 系统代码页 936(GBK)，中文名 bat 双击会乱码闪退。本仓库所有 bat 均为纯英文。
4. **下载用镜像**：HuggingFace 走 `hf-mirror.com`，GitHub 走 `ghfast.top`，大模型满速。

---

## 模型许可证

模型权重**不随仓库分发**，各自许可证见 `models.json`。常见为 OpenRAIL / Apache-2.0，
下载与使用请遵守对应许可证。本仓库代码本身为 **MIT**。

---

## 扩展更多引擎

代码已保留 SDXL（Juggernaut / RealVis）、FLUX.1-Schnell、CyberRealistic / ChilloutMix / BRA 等
引擎分支与 ControlNet / LoRA 逻辑。要启用：

1. 把对应权重放进 `models/`（文件名见 `server.js` 的 `M(...)` 调用）；
2. 在 `index.html` 的引擎 `<select>` 里按 `server.js` 的引擎键补一个 `<option>`；
3. 重启 `start.bat`。

---

## 许可证

代码 MIT（见 `LICENSE`）。模型权重各自许可证，用户自行负责合规。
