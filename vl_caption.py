#!/usr/bin/env python3
# vl_caption.py - 本地反推提示词（图生文 / reverse prompt）
#
# 调用 llama.cpp 的 llama-mtmd-cli（多模态 CLI），用 Qwen2.5-VL 在本地看图、写出提示词。
# 设计要点（见仓库 README「反推提示词」一节）：
#   - GPU 优先：反推与生图是串行操作，显存此刻空闲，故默认 --gpu-layers 全量卸载到 Vulkan，
#     速度远快于 CPU（3B 模型 CPU ~10-30s，GPU 估 ~2-5s）。
#   - 子进程用完即退：每次反推启动子进程，出完结果立即退出、释放整块显存，
#     不影响随后点「生成」时 sd.cpp 独占 GPU。
#   - CPU 兜底：config.json 设 "vlMode":"cpu" 或传 --gpu-layers 0 时退回纯 CPU，绝不抢显存。
#
# 用法（由 server.js 调用，一般无需手动跑）：
#   python vl_caption.py --image <图片> --format <zh-natural|en-tags|en-natural> [--gpu-layers N]
#
# 成功：把提示词打印到 stdout（纯文本）。
# 失败：把错误打到 stderr 并以非 0 退出（server 会回传 500）。
import os
import sys
import json
import argparse
import subprocess

HERE = os.path.dirname(os.path.abspath(__file__))


def load_config():
    try:
        with open(os.path.join(HERE, 'config.json'), 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return {}


def resolve(p):
    # 绝对路径原样返回；相对路径相对仓库根（本脚本所在目录）
    return p if os.path.isabs(p) else os.path.join(HERE, p)


def find_binary(vl_engine_dir):
    # 在 vl-engine 目录下递归查找 llama-mtmd-cli（多模态 CLI）
    names = ['llama-mtmd-cli.exe', 'llama-mtmd-cli']
    for root, _dirs, files in os.walk(vl_engine_dir):
        for fn in files:
            if fn in names:
                return os.path.join(root, fn)
    return None


# 不同目标生图引擎对应的反推提示词模板
#   zh-natural：中文自然语言长描述 -> 喂 Z-Image Turbo（原生中文）最搭
#   en-tags   ：英文逗号分隔标签 -> 喂 SD1.5 / SDXL（偏好标签式 prompt）
#   en-natural：英文自然语言 -> 喂 FLUX（官方推荐自然语言）
PROMPTS = {
    'zh-natural': (
        "请用中文详细描述这张图片，用作 AI 绘画的正向提示词。"
        "请覆盖以下维度：主体与数量、动作与姿态、服饰与发型、表情与情绪、"
        "场景与环境、光线与氛围、构图与镜头、画面风格与质感。"
        "直接输出描述文字，不要解释、不要公式、不要使用逗号分隔的标签格式。"
    ),
    'en-tags': (
        "Write a Stable Diffusion prompt for this image as a comma-separated list of short English tags only "
        "(subject, age/gender, clothing, pose, setting, lighting, style, quality). "
        "Output ONLY the comma-separated tags, no sentence, no explanation."
    ),
    'en-natural': (
        "Describe this image in English as a natural-language prompt for FLUX image generation. "
        "Cover subject, action, clothing, setting, lighting, mood, style, composition. "
        "Output only the description, no explanation."
    ),
}


def fail(msg):
    sys.stderr.write(str(msg) + "\n")
    sys.exit(2)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--image', required=True, help='输入图片路径')
    ap.add_argument('--format', default='zh-natural', choices=list(PROMPTS.keys()))
    ap.add_argument('--gpu-layers', type=int, default=None,
                    help='显存卸载层数；不传则按 config.vlMode 决定（gpu=999 全量, cpu=0）')
    args = ap.parse_args()

    cfg = load_config()
    vl_engine_rel = cfg.get('vlEngine', 'vl-engine')
    vl_engine_dir = vl_engine_rel if os.path.isabs(vl_engine_rel) else os.path.join(HERE, vl_engine_rel)
    model = resolve(cfg.get('vlModel', 'Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf'))
    mmproj = resolve(cfg.get('vlMmproj', 'mmproj-f16.gguf'))

    binary = find_binary(vl_engine_dir)
    if not binary:
        fail(f"未找到 llama-mtmd-cli，请先运行 download_vl.bat 下载 llava 引擎到 {vl_engine_dir}")
    if not os.path.exists(model):
        fail(f"未找到视觉语言模型：{model}，请先运行 download_vl.bat")
    if not os.path.exists(mmproj):
        fail(f"未找到 mmproj 投影器：{mmproj}，请先运行 download_vl.bat")
    if not os.path.exists(args.image):
        fail(f"图片不存在：{args.image}")

    # GPU 层数：显式参数优先；否则按 vlMode
    gl = args.gpu_layers
    if gl is None:
        gl = 999 if (cfg.get('vlMode', 'gpu') == 'gpu') else 0

    prompt = PROMPTS[args.format]
    cmd = [
        binary,
        '-m', model,
        '--mmproj', mmproj,
        '--image', args.image,
        '-p', prompt,
        '--gpu-layers', str(gl),
        '-ngl', str(gl),
        '--no-display-prompt',
    ]

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
    except FileNotFoundError:
        fail(f"无法启动：{binary}")
    except Exception as e:
        fail(f"运行异常：{e}")

    out = (proc.stdout or '').strip()
    err = (proc.stderr or '').strip()

    if proc.returncode != 0 or not out:
        # 把 llama.cpp 的关键报错（缺 DLL / 参数错 / OOM）透传给前端
        fail(err or out or f"llama-mtmd-cli 退出码 {proc.returncode}")

    # llama.cpp 可能仍回显了 prompt；若 stdout 以 prompt 开头则裁掉，保留纯描述
    if out.startswith(prompt):
        out = out[len(prompt):].strip()

    # 兜底：清掉常见的提示符残留
    for head in ('Prompt:', '>'):
        if out.startswith(head):
            out = out[len(head):].strip()

    print(out)


if __name__ == '__main__':
    main()
