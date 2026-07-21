// Local AI image generation web UI - backend
// Zero dependencies (Node built-ins only). Drives stable-diffusion.cpp (sd-cli.exe, Vulkan backend).
// All paths resolve from config.json / environment - see README.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, exec, spawnSync } = require('child_process');
const crypto = require('crypto');

// ---- 配置（config.json 或环境变量；路径全部相对仓库根，便于迁移/开源） ----
const CONFIG_PATH = process.env.ZIMAGE_CONFIG || path.join(__dirname, 'config.json');
let CONFIG = {};
try { CONFIG = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (e) { CONFIG = {}; }

const ROOT = CONFIG.root ? path.resolve(CONFIG.root) : __dirname;
const ENGINE_DIR = CONFIG.engineDir ? path.resolve(ROOT, CONFIG.engineDir) : path.join(ROOT, 'engine');
const SD_CLI = path.join(ENGINE_DIR, 'sd-cli.exe');
const MODELS_DIR = CONFIG.modelsDir ? path.resolve(ROOT, CONFIG.modelsDir) : path.join(ROOT, 'models');
// 解析模型路径：相对 -> 拼到 MODELS_DIR；绝对 -> 原样
const M = (p) => (path.isAbsolute(p) ? p : path.join(MODELS_DIR, p));

// Python 解释器：优先用 config.json，否则找仓库内 venv
const PYTHON = CONFIG.python
  || (process.platform === 'win32'
      ? path.join(ROOT, 'venv', 'Scripts', 'python.exe')
      : path.join(ROOT, 'venv', 'bin', 'python'));
const CLOTH_MASK = path.join(ROOT, 'clothmask.py'); // 人体语义分割一键衣服遮罩 (schp-atr-18)
const MASK_FEATHER = path.join(ROOT, 'maskfeather.py');
// 反推提示词（图生文）：Qwen2.5-VL 经 llama.cpp 多模态 CLI 本地运行
const VL_CAPTION = path.join(ROOT, 'vl_caption.py');
const VL_ENGINE_DIR = CONFIG.vlEngine ? path.resolve(ROOT, CONFIG.vlEngine) : path.join(ROOT, 'vl-engine');

// Z-Image Turbo（DiT，默认模型）：Q6_K 扩散 + Qwen3-4B LLM + ae VAE
const MODELS = {
  diffusion: M('z_image_turbo-Q6_K.gguf'),
  llm: M('Qwen3-4B-Instruct-2507-Q4_K_M.gguf'),
  vae: M('ae.safetensors'),
};
// SDXL 写实人脸微调（UNet-only GGUF，复用 SDXL 的 clip_l/clip_g/sdxl_vae）
const MODELS_SDXL_JUG = {
  diffusion: M('juggernaut-xl-v9-Q8_0.gguf'),
  clipL: M('clip_l.safetensors'),
  clipG: M('clip_g.safetensors'),
  vae: M('sdxl_vae.safetensors'),
};
const MODELS_SDXL_REALVIS = {
  diffusion: M('realvisxl-v5.0-Q8_0.gguf'),
  clipL: M('clip_l.safetensors'),
  clipG: M('clip_g.safetensors'),
  vae: M('sdxl_vae.safetensors'),
};
const MODELS_SDXL_JUG_INPAINT = {
  model: M('juggernaut_xl_inpaint_Q8_0.gguf'),
};
const MODELS_FLUX = {
  diffusion: M('flux1-schnell-q3_k.gguf'),
  vae: M('ae.safetensors'),
  clip_l: M('clip_l.safetensors'),
  t5xxl: M('t5xxl_fp8_e4m3fn.safetensors'),
};
// SD1.5 完整检查点（UNet+VAE+CLIP 自包含）。换装场景需 inpaint 版（9 通道）。
const SD15_CHECKPOINTS = {
  cyber: M('CyberRealistic_V9_FP16.safetensors'),
  chillout: M('ChilloutMix_NiPrunedFp16Fix.safetensors'),
  bra: M('braBeautifulRealistic_brav5.safetensors'),
  majicinpaint: M('majicmixRealistic_v7_inpaint.safetensors'),
  rvinpaint: M('RealisticVision_V6.0_inpaint.safetensors'),
};
const WEB_ROOT = __dirname;
const OUTPUT_DIR = path.join(WEB_ROOT, 'outputs');
const TRASH_DIR = path.join(WEB_ROOT, 'trash'); // 软删除回收站（可撤销）
const PORT = process.env.PORT || 7866;
// 启动参数：--open-browser 让服务就绪后自动打开默认浏览器（供一键 bat 使用）
const OPEN_BROWSER = process.argv.includes('--open-browser');
// SD1.5 增强：LoRA / 负向嵌入目录（可选）
const LORA_DIR = M('loras');
const EMBD_DIR = M('embeddings');
// SD1.5 ControlNet 模型表（可选）。sd.cpp 仅内置 canny 预处理器，
// 其余类型需用户上传已处理好的控制图；tile 直接拿原图当控制图。
const CONTROLNET_MODELS = {
  canny:    M('controlnet/control_v11p_sd15_canny_fp16.safetensors'),
  openpose: M('controlnet/control_v11p_sd15_openpose_fp16.safetensors'),
  depth:    M('controlnet/control_v11f1p_sd15_depth_fp16.safetensors'),
  tile:     M('controlnet/control_v11f1e_sd15_tile_fp16.safetensors'),
  lineart: M('controlnet/control_v11p_sd15_lineart_fp16.safetensors'),
  softedge: M('controlnet/control_v11p_sd15_softedge_fp16.safetensors'),
};
const CONTROLNET_BUILTIN_PREPROCESS = { canny: true };

fs.mkdirSync(OUTPUT_DIR, { recursive: true });
fs.mkdirSync(TRASH_DIR, { recursive: true });

const jobs = new Map();      // id -> job
const queue = [];            // 待处理任务
let processing = false;

function phaseFromLog(text, job) {
  // 对累积的完整日志文本做关键词扫描，推断阶段（buffering 分片不影响）
  if (/loading .* tensors|model_loader/.test(text) && !job.phases.model) {
    job.phases.model = true; job.progress = 15; job.stage = '加载模型到显卡 (Vulkan)';
  }
  if (/get_learned_condition completed|computing condition graph completed/.test(text) && !job.phases.encode) {
    job.phases.encode = true; job.progress = 40; job.stage = '文本编码 (CPU)';
  }
  if (/sampling/.test(text) && !job.phases.sample) {
    job.phases.sample = true; job.progress = 55; job.stage = '扩散采样中 (GPU 加速)';
  }
  if (/decod/.test(text) && !job.phases.decode) {
    job.phases.decode = true; job.progress = 90; job.stage = 'VAE 解码 (GPU)';
  }
  if (/generate_image completed|save result image/.test(text) && !job.phases.gen) {
    job.phases.gen = true; job.progress = 98; job.stage = '收尾…';
  }
}

function appendLog(job, buf) {
  const text = buf.toString('utf8');
  job.log.push(text);
  if (job.log.length > 400) job.log.shift();
  job._full = (job._full || '') + text; // 累积完整日志，每次整体重扫
  phaseFromLog(job._full, job);
}

function runGeneration(job, params) {
  const engine = params.engine || 'zimage';
  const args = [];
  if (engine === 'flux') {
    // FLUX.1-schnell：T5 文本编码器走 CPU（太大放不下显存），扩散模型常驻 GPU（Vulkan）
    // Q3_K 量化 5.07GB + 768² 激活值 ≈ 6.5GB < 8GB 显存 → 纯 GPU 放得下，去掉 offload 避免每步搬权重
    // VAE 也上 GPU（仅 320MB，GPU 解码比老 CPU 快数倍）；te 留 CPU
    const fw = Number(params.width) || 768;
    const fh = Number(params.height) || 768;
    const fluxPureGPU = fw <= 768 && fh <= 768; // 768² 及更小纯 GPU；1024² 激活值更大→回退 offload 防 OOM
    args.push(
      '--diffusion-model', MODELS_FLUX.diffusion,
      '--vae', MODELS_FLUX.vae,
      '--clip_l', MODELS_FLUX.clip_l,
      '--t5xxl', MODELS_FLUX.t5xxl,
      '--backend', fluxPureGPU ? 'diffusion=vulkan0,vae=vulkan0,te=cpu' : 'diffusion=vulkan0,vae=cpu,te=cpu',
      '--vae-tiling',
      // ⚠️ 不用 --diffusion-fa：RX 5500 XT 的 Vulkan 不支持 flash attention，
      // 加了反而把整个 FLUX DiT 静默回退 CPU（1024² 4 步跑到 27 分钟）。
      // 768² 纯 GPU（无 offload）：权重常驻 VRAM，每步只算激活值，约 225s/张（对比 offload 600s+，提速 ~2.7×）。
      // 1024² 激活值更大可能 OOM，故回退 offload-to-cpu（权重留内存、流式送显存）。
    );
    if (!fluxPureGPU) args.push('--offload-to-cpu');
    job.engine = 'flux';
  } else if (engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') {
    // SD1.5 完整检查点（UNet+VAE+CLIP 全含，自包含，最轻量）
    const ckptKey = engine === 'sd15bra' ? 'bra' : engine;
    const useControl = !!job.controlPath; // 有控制图 → 启用 ControlNet
    // ControlNet 也走 Vulkan（fp16 ≈700MB，8GB 卡够用）
    const sd15Backend = useControl
      ? 'diffusion=vulkan0,vae=vulkan0,te=cpu,controlnet=vulkan0'
      : 'diffusion=vulkan0,vae=vulkan0,te=cpu';
    args.push(
      '-m', SD15_CHECKPOINTS[ckptKey],
      '--backend', sd15Backend,
      '--clip-skip', '2',
      '--vae-tiling',   // VAE 分块解码：768²+ 不 OOM（VAE 自身 buffer 在 768² 超显存）
      '--lora-model-dir', LORA_DIR,
      '--embd-dir', EMBD_DIR,
    );
    // ⚠️ 不用 --diffusion-fa：本机 RX 5500 XT 的 Vulkan 不支持 flash attention，
    // 加了反而让整个 UNet 静默回退 CPU 采样（512×768 从 ~30s 退化到 10 分钟级）。
    // ControlNet（仅 SD1.5）：按类型选模型 + --control-image 控制图 + 强度；仅 canny 走内置 --canny 预处理器
    if (useControl) {
      const ctrlType = CONTROLNET_MODELS[params.controlType] ? params.controlType : 'canny';
      const ctrlModel = CONTROLNET_MODELS[ctrlType];
      args.push(
        '--control-net', ctrlModel,
        '--control-image', job.controlPath,
        '--control-strength', String(params.controlStrength ?? 0.9),
      );
      if (CONTROLNET_BUILTIN_PREPROCESS[ctrlType]) args.push('--canny'); // canny 类型自动提边缘
    }
    job.engine = engine; // 记录实际引擎名供画廊回显
  } else if (engine === 'sdxljug' || engine === 'sdxlrealvis' || engine === 'sdxljuginpaint') {
    // SDXL 系列（UNet）：Juggernaut XL v9 / RealVis XL V5.0 / Inpaint / Juggernaut Inpaint
    // （clip_l + clip_g 双文本编码器 + sdxl_vae + --force-sdxl-vae-conv-scale 防 Vulkan FP16 NaN）。
    // 按引擎选不同 diffusion 权重；均为全步数微调，需 ~18-30 步、CFG 7.5。Inpaint 额外吃 --mask 做遮罩重绘。
    // sdxljuginpaint 用完整 checkpoint 单文件（含内嵌 VAE/CLIP），走 -m 加载。
    if (engine === 'sdxljuginpaint') {
      args.push(
        '-m', MODELS_SDXL_JUG_INPAINT.model,
        '--backend', 'diffusion=vulkan0,vae=vulkan0,te=cpu',
        '--force-sdxl-vae-conv-scale',
        '--vae-tiling',
      );
    } else {
      const sdxlM = engine === 'sdxljug' ? MODELS_SDXL_JUG : MODELS_SDXL_REALVIS;
      args.push(
        '--diffusion-model', sdxlM.diffusion,
        '--clip_l', sdxlM.clipL,
        '--clip_g', sdxlM.clipG,
        '--vae', sdxlM.vae,
        '--backend', 'diffusion=vulkan0,vae=vulkan0,te=cpu',
        '--force-sdxl-vae-conv-scale',
        '--vae-tiling',
      );
    }
    job.engine = engine;
  } else {
    // Z-Image Turbo：扩散 + VAE 全程 GPU（Vulkan），仅 Qwen3-4B 文本编码器走 CPU
    // VAE 仅 ~160MB，512²/1024² 都塞得进 8GB 显存；VAE 放 GPU 解码比放 CPU（老 Xeon）快数十秒。
    args.push(
      '--diffusion-model', MODELS.diffusion,
      '--llm', MODELS.llm,
      '--vae', MODELS.vae,
      '--backend', 'diffusion=vulkan0,vae=vulkan0,te=cpu',
      '--vae-tiling',
      // ⚠️ 不用 --diffusion-fa：RX 5500 XT 的 Vulkan 不支持 flash attention，
      // 加了反而把整个 Z-Image DiT 静默回退 CPU（退化到数分钟级）。
      // ⚠️ 也不用 --offload-to-cpu：本机 PCIe/老 CPU 下每步把 5GB 权重在
      // 内存↔显存间反复搬运，反而比纯 GPU 慢数倍（512² 实测 ~7 分钟）。
      // 纯 GPU 扩散 + GPU VAE 解码 + CPU 文本编码 是此卡最快路径（512² 约 1 分钟）。
      // vae-tiling 保 1024² 也不 OOM。
    );
    job.engine = 'zimage';
  }
  // LoRA 注入（仅 SD1.5）：把 "name:weight,..." 转成 <lora:name:weight> 追加到正向提示词
  let finalPrompt = params.prompt || '';
  if ((engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') && params.lora && params.lora.trim()) {
    const loraTokens = params.lora.split(',')
      .map(s => s.trim()).filter(Boolean)
      .map(t => {
        const idx = t.lastIndexOf(':');
        if (idx > 0) {
          const nm = t.slice(0, idx), wt = t.slice(idx + 1);
          return `<lora:${nm}:${wt || '1.0'}>`;
        }
        return `<lora:${t}:1.0>`;
      });
    if (loraTokens.length) finalPrompt = (finalPrompt + ' ' + loraTokens.join(' ')).trim();
  }
  // 负向提示词 + EasyNegative 嵌入（仅 SD1.5；EasyNegative 来自 --embd-dir）
  let finalNeg = params.negativePrompt || '';
  if ((engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') && params.useEasyNegative) {
    finalNeg = (finalNeg ? finalNeg + ' ' : '') + 'EasyNegative';
  }
  args.push(
    '-p', finalPrompt,
    '--cfg-scale', String(params.cfg ?? ((engine === 'sdxljug' || engine === 'sdxlrealvis' || engine === 'sdxljuginpaint' || engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') ? 7.5 : 1.0)),
    // Z-Image Turbo 是蒸馏模型（distilled_guidance=3.5），4 步即可出图；8 步是浪费。
    // 默认 4 步让 5500 XT 上单图从 ~150s 降到 ~65s（画质几乎无损）。用户仍可在 UI 调高。
    '--steps', String(params.steps ?? ((engine === 'sdxljug' || engine === 'sdxlrealvis' || engine === 'sdxljuginpaint') ? 30 : ((engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') ? 25 : 4))),
    '--sampling-method', params.sampler || ((engine === 'sdxljug' || engine === 'sdxlrealvis' || engine === 'sdxljuginpaint' || engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') ? 'dpm++2m' : 'euler'),
    // 调度器 scheduler：不传则让 sd.cpp 用模型自带调度（model-specific），避免覆盖 Z-Image/FLUX 的最佳默认
    ...(params.scheduler ? ['--scheduler', params.scheduler] : []),
    '-W', String(params.width ?? 512), '-H', String(params.height ?? 512),
    '-s', String(params.seed ?? 42),
    '-o', job.outPath,
    '-v',
  );
  // 负向提示词（CFG=1.0 时基本无效，但仍透传）
  if (finalNeg && finalNeg.trim()) {
    args.push('-n', finalNeg.trim());
  }
  // 图生图参考图
  if (job.initPath) {
    args.push('-i', job.initPath);
    args.push('--strength', String(params.strength ?? 0.75));
  }
  // 局部重绘遮罩（白=重绘区域，黑=保留区域）：标准 img2img/inpaint 引擎支持 --mask
  if (job.maskPath) {
    args.push('--mask', job.maskPath);
    // 有遮罩时 strength 通常设较高以充分利用遮罩控制
    if (!params.strength) args.push('--strength', '1.0');
    // img-cfg-scale：inpaint/图像编辑模型的「图像引导」，控制模型多忠实于未被遮罩的原图上下文
    if (typeof params.imgCfg === 'number' && !isNaN(params.imgCfg)) {
      args.push('--img-cfg-scale', String(params.imgCfg));
    }
  }
  // 高清修复 Hires Fix（仅 SD1.5：先出小图再放大+二次去噪，显著提升精细度）
  if ((engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') && params.hires) {
    args.push(
      '--hires',
      '--hires-scale', String(params.hiresScale ?? 2),
      '--hires-denoising-strength', String(params.hiresDenoise ?? 0.5),
      '--hires-steps', String(params.hiresSteps ?? 20),
    );
    if (params.hiresUpscaler) args.push('--hires-upscaler', params.hiresUpscaler);
  }
  // Z-Image 分支已在上面无条件加 --vae-tiling；此处仅作为历史兜底，不重复添加
  if (params.vaeTiling && engine !== 'zimage') args.push('--vae-tiling');

  job.status = 'running';
  job.stage = '启动引擎…';
  job.phases = {};
  job.canceled = false;
  job.startedAt = Date.now();

  const child = spawn(SD_CLI, args, { cwd: ENGINE_DIR, windowsHide: true });
  console.log(`[zimage-web] spawn sd-cli args: ${args.join(' ')}`);
  job.pid = child.pid;
  job.child = child;

  child.stdout.on('data', (d) => appendLog(job, d));
  child.stderr.on('data', (d) => appendLog(job, d));
  child.on('error', (err) => {
    job.status = 'error';
    job.error = String(err);
  });
  child.on('close', (code) => {
    job.pid = null;
    job.child = null;
    // 清理临时输入图（img2img）
    if (job.initPath) { try { fs.unlinkSync(job.initPath); } catch (e) {} }
    // 清理临时遮罩图（inpaint）
    if (job.maskPath) { try { fs.unlinkSync(job.maskPath); } catch (e) {} }
    // 清理临时控制图（ControlNet）
    if (job.controlPath) { try { fs.unlinkSync(job.controlPath); } catch (e) {} }
    // 用户主动终止：不当作错误，也不写侧车/不算出图；删除可能的半成品
    if (job.canceled) {
      job.status = 'canceled';
      job.stage = '已终止';
      job.error = null;
      job.elapsed = Date.now() - job.startedAt;
      try { if (fs.existsSync(job.outPath)) fs.unlinkSync(job.outPath); } catch (e) {}
      processing = false;
      pump();
      return;
    }
    if (code === 0 && fs.existsSync(job.outPath)) {
      if (!job.phases.sample) { // 未完成采样阶段但直接出图（容错）
        job.progress = 100; job.stage = '完成';
      } else {
        job.progress = 100; job.stage = '完成';
      }
      job.status = 'done';
      job.elapsed = Date.now() - job.startedAt;
      // 写侧车元数据（供历史画廊持久化显示，重启不丢）
      try {
        const meta = {
          outName: job.outName,
          prompt: job.params.prompt || '',
          negativePrompt: job.params.negativePrompt || '',
          lora: params.lora || '',
          hires: !!params.hires,
          controlNet: job.controlPath ? (params.controlType || 'canny') : '',
          mode: job.params.mode || 'txt2img',
          engine: job.engine || 'zimage',
          width: job.params.width ?? 512,
          height: job.params.height ?? 512,
          steps: job.params.steps ?? 8,
          seed: job.params.seed ?? 42,
          sampler: params.sampler || ((engine === 'cyber' || engine === 'chillout' || engine === 'sd15bra' || engine === 'majicinpaint' || engine === 'rvinpaint') ? 'dpm++2m' : 'euler'),
          scheduler: params.scheduler || null,
          cfg: job.params.cfg ?? 1.0,
          elapsed: job.elapsed,
          createdAt: Date.now(),
        };
        fs.writeFileSync(job.outPath.replace(/\.(png|jpe?g|webp)$/i, '.json'), JSON.stringify(meta, null, 2));
      } catch (e) { console.error('写侧车失败:', e.message); }
    } else {
      job.status = 'error';
      job.error = job.error || `sd-cli 退出码 ${code}`;
    }
    processing = false;
    pump();
  });
}

function pump() {
  if (processing) return;
  const next = queue.shift();
  if (!next) return;
  processing = true;
  runGeneration(next.job, next.params);
}

function saveInitImage(id, dataUrl) {
  // dataUrl 形如 data:image/png;base64,xxxx
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(dataUrl || '');
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const initPath = path.join(OUTPUT_DIR, `init_${id.slice(0, 8)}.${ext}`);
  fs.writeFileSync(initPath, Buffer.from(m[2], 'base64'));
  return initPath;
}

function saveControlImage(id, dataUrl) {
  // ControlNet 控制图（线稿/原图），落盘供 --control-image 使用
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(dataUrl || '');
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const ctrlPath = path.join(OUTPUT_DIR, `ctrl_${id.slice(0, 8)}.${ext}`);
  fs.writeFileSync(ctrlPath, Buffer.from(m[2], 'base64'));
  return ctrlPath;
}

function saveMaskFile(id, dataUrl) {
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(dataUrl || '');
  if (!m) return null;
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : 'png';
  const maskPath = path.join(OUTPUT_DIR, `mask_${id.slice(0, 8)}.${ext}`);
  fs.writeFileSync(maskPath, Buffer.from(m[2], 'base64'));
  // 校验文件
  try {
    const stat = fs.statSync(maskPath);
    console.log(`[DEBUG] mask file saved: ${maskPath} size=${stat.size}`);
  } catch (e) {
    console.error(`[ERROR] mask file verify failed: ${e.message}`);
  }
  return maskPath;
}

function createJob(params) {
  const id = crypto.randomUUID();
  const outName = `gen_${id.slice(0, 8)}.png`;
  const outPath = path.join(OUTPUT_DIR, outName);
  let initPath = null;
  let maskPath = null;
  let controlPath = null;
  if (params.initImage) {
    try { initPath = saveInitImage(id, params.initImage); } catch (e) { initPath = null; }
  }
  if (params.maskImage) {
    try { maskPath = saveMaskFile(id, params.maskImage); } catch (e) { maskPath = null; }
  }
  // 羽化 + 外扩 + 反相：软化硬边遮罩 / 涂反了互换黑白（仅当请求了 feather/expand/invertMask）
  if (maskPath && (params.feather || params.expand || params.invertMask)) {
    const feathered = path.join(OUTPUT_DIR, `mask_${id.slice(0, 8)}_f.png`);
    const r = spawnSync(
      PYTHON,
      [MASK_FEATHER, maskPath, feathered, String(params.feather || 0), String(params.expand || 0), params.invertMask ? '1' : '0'],
      { windowsHide: true }
    );
    if (r.status === 0 && fs.existsSync(feathered)) {
      try { fs.unlinkSync(maskPath); } catch (e) {} // 删掉未羽化的原始遮罩，避免残留
      maskPath = feathered;
      console.log(`[DEBUG] mask feathered -> ${feathered} (feather=${params.feather || 0}, expand=${params.expand || 0})`);
    } else {
      console.error(`[WARN] feather failed, use raw mask: ${r.stderr ? r.stderr.toString() : (r.error || 'unknown')}`);
    }
  }
  if (params.controlImage) {
    try { controlPath = saveControlImage(id, params.controlImage); } catch (e) { controlPath = null; }
  }
  // 存进 job 的 params 不保留超大的 base64（避免历史接口返回巨大响应）
  const cleanParams = { ...params };
  delete cleanParams.initImage;
  delete cleanParams.maskImage;
  delete cleanParams.controlImage;
  if (maskPath && initPath) cleanParams.mode = 'inpaint';
  else if (initPath) cleanParams.mode = 'img2img';
  else cleanParams.mode = 'txt2img';
  const job = {
    id, outName, outPath, initPath, maskPath, controlPath,
    status: 'queued', progress: 0, stage: '排队中',
    error: null, startedAt: Date.now(), elapsed: null,
    params: cleanParams,
    log: [], phases: {},
  };
  jobs.set(id, job);
  queue.push({ job, params });
  pump();
  return job;
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

// 把图片及其元数据侧车从 src 安全移动到 dst（同卷用 rename，跨卷回退 copy+unlink）
function safeMove(src, dst) {
  const move = (a, b) => {
    try { fs.renameSync(a, b); }
    catch (e) {
      fs.copyFileSync(a, b);
      try { fs.unlinkSync(a); } catch (e2) {}
    }
  };
  move(src, dst);
  const js = src.replace(/\.(png|jpe?g|webp)$/i, '.json');
  const jd = dst.replace(/\.(png|jpe?g|webp)$/i, '.json');
  try { move(js, jd); } catch (e) {}
}

// 软删除：移入回收站（文件名冲突则加时间戳后缀，避免覆盖）
function moveToTrash(name) {
  const src = path.join(OUTPUT_DIR, name);
  if (!fs.existsSync(src)) return false;
  let dst = path.join(TRASH_DIR, name);
  if (fs.existsSync(dst)) {
    const ext = path.extname(name);
    const base = name.slice(0, -ext.length);
    dst = path.join(TRASH_DIR, `${base}_${Date.now()}${ext}`);
  }
  safeMove(src, dst);
  return true;
}

// 撤销软删除：从回收站移回 outputs
function restoreFromTrash(name) {
  const src = path.join(TRASH_DIR, name);
  if (!fs.existsSync(src)) return false;
  safeMove(src, path.join(OUTPUT_DIR, name));
  return true;
}

function serveStatic(req, res, filePath) {
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    const ext = path.extname(filePath).toLowerCase();
    const mime = ext === '.html' ? 'text/html; charset=utf-8'
      : ext === '.png' ? 'image/png'
      : ext === '.css' ? 'text/css; charset=utf-8'
      : ext === '.js' ? 'text/javascript; charset=utf-8'
      : 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': mime });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
    return serveStatic(req, res, path.join(WEB_ROOT, 'index.html'));
  }

  if (req.method === 'GET' && url.pathname.startsWith('/outputs/')) {
    const fname = path.basename(url.pathname);
    return serveStatic(req, res, path.join(OUTPUT_DIR, fname));
  }

  if (req.method === 'POST' && url.pathname === '/api/generate') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let params;
      try { params = JSON.parse(body); } catch (e) {
        return sendJSON(res, 400, { error: '请求体不是合法 JSON' });
      }
      const job = createJob(params);
      return sendJSON(res, 200, { jobId: job.id, status: job.status });
    });
    return;
  }


  // 终止生成任务：正在跑的杀子进程；排队中的直接出队
  if (req.method === 'POST' && url.pathname === '/api/cancel') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let id;
      try { id = JSON.parse(body).jobId; } catch (e) { return sendJSON(res, 400, { error: '请求体不是合法 JSON' }); }
      const job = jobs.get(id);
      if (!job) return sendJSON(res, 404, { error: '任务不存在' });
      if (job.status === 'done' || job.status === 'error' || job.status === 'canceled') {
        return sendJSON(res, 200, { ok: true, status: job.status, note: '任务已结束' });
      }
      job.canceled = true;
      // 情况一：还在队列里没开始 → 直接出队并标记
      const qi = queue.findIndex((q) => q.job.id === id);
      if (qi >= 0) {
        queue.splice(qi, 1);
        job.status = 'canceled';
        job.stage = '已终止';
        job.error = null;
        return sendJSON(res, 200, { ok: true, status: 'canceled', note: '已从队列移除' });
      }
      // 情况二：正在运行 → 杀子进程树（Windows 用 taskkill /T /F 最可靠）；close 事件会收尾
      const pid = job.pid;
      if (pid) {
        exec(`taskkill /PID ${pid} /T /F`, (err) => {
          if (err) {
            try { if (job.child) job.child.kill('SIGKILL'); } catch (e) {}
          }
        });
        return sendJSON(res, 200, { ok: true, status: 'canceling', note: '正在终止运行中的任务' });
      }
      // 兜底：没有 pid 也没在队列（极少见）
      job.status = 'canceled';
      job.stage = '已终止';
      processing = false;
      pump();
      return sendJSON(res, 200, { ok: true, status: 'canceled' });
    });
    return;
  }

  if (req.method === 'GET' && url.pathname.startsWith('/api/job/')) {
    const id = url.pathname.split('/').pop();
    const job = jobs.get(id);
    if (!job) return sendJSON(res, 404, { error: '任务不存在' });
    return sendJSON(res, 200, {
      jobId: job.id, status: job.status, progress: job.progress,
      stage: job.stage, outName: job.outName, outUrl: `/outputs/${job.outName}`,
      startedAt: job.startedAt, elapsed: job.elapsed, params: job.params, error: job.error,
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/jobs') {
    const list = [...jobs.values()].map((j) => ({
      jobId: j.id, status: j.status, outName: j.outName,
      outUrl: `/outputs/${j.outName}`, params: j.params, elapsed: j.elapsed,
    })).reverse().slice(0, 30);
    return sendJSON(res, 200, { jobs: list });
  }


  // 人体语义分割 → 一键提取衣服遮罩 (schp-atr-18 INT8 ONNX)
  if (req.method === 'POST' && url.pathname === '/api/cloth-mask') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let params;
      try { params = JSON.parse(body); } catch (e) {
        return sendJSON(res, 400, { error: '请求体不是合法 JSON' });
      }
      if (!params.image) return sendJSON(res, 400, { error: '缺少 image 字段(base64)' });
      const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(params.image);
      if (!m) return sendJSON(res, 400, { error: 'image 格式错误，需 data:image/...;base64,...' });
      const tmpId = crypto.randomUUID();
      const tmpExt = m[1].toLowerCase() === 'jpeg' ? 'jpg' : 'png';
      const tmpIn = path.join(OUTPUT_DIR, `cloth_in_${tmpId}.${tmpExt}`);
      const tmpOut = path.join(OUTPUT_DIR, `cloth_out_${tmpId}.png`);
      fs.writeFileSync(tmpIn, Buffer.from(m[2], 'base64'));
      const regions = params.regions || 'all';
      const feather = params.feather != null ? String(params.feather) : '4';
      const expand = params.expand != null ? String(params.expand) : '6';
      const child = spawn(PYTHON, [CLOTH_MASK, tmpIn, tmpOut, regions, feather, expand], { windowsHide: true });
      let errOut = '';
      child.stderr.on('data', (d) => (errOut += d.toString()));
      child.on('close', (code) => {
        try { fs.unlinkSync(tmpIn); } catch (e) {}
        if (code !== 0 || !fs.existsSync(tmpOut)) {
          try { fs.unlinkSync(tmpOut); } catch (e) {}
          return sendJSON(res, 500, { error: '衣服遮罩生成失败: ' + (errOut || `exit ${code}`) });
        }
        const maskBuf = fs.readFileSync(tmpOut);
        const maskBase64 = maskBuf.toString('base64');
        try { fs.unlinkSync(tmpOut); } catch (e) {}
        return sendJSON(res, 200, { mask: `data:image/png;base64,${maskBase64}` });
      });
      child.on('error', (err) => {
        return sendJSON(res, 500, { error: 'Python 执行失败: ' + String(err) });
      });
    });
    return;
  }

  // 反推提示词（图生文）：上传一张图 → Qwen2.5-VL 本地写出提示词文字
  // 反推与生图串行，显存此刻空闲；VLM 子进程用完即退，不长期占用 GPU。
  if (req.method === 'POST' && url.pathname === '/api/reverse-prompt') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let params;
      try { params = JSON.parse(body); } catch (e) {
        return sendJSON(res, 400, { error: '请求体不是合法 JSON' });
      }
      if (!params.image) return sendJSON(res, 400, { error: '缺少 image 字段(base64)' });
      const m = /^data:image\/(png|jpeg|jpg|webp);base64,(.+)$/i.exec(params.image);
      if (!m) return sendJSON(res, 400, { error: 'image 格式错误，需 data:image/...;base64,...' });
      const tmpId = crypto.randomUUID();
      const tmpExt = m[1].toLowerCase() === 'jpeg' ? 'jpg' : 'png';
      const tmpIn = path.join(OUTPUT_DIR, `vl_in_${tmpId}.${tmpExt}`);
      fs.writeFileSync(tmpIn, Buffer.from(m[2], 'base64'));
      // 目标格式：zimage→中文自然语言；flux→英文自然语言；其余(SD 系)→英文标签
      const engine = params.engine || 'zimage';
      const fmt = engine === 'zimage' ? 'zh-natural'
        : (engine === 'flux' ? 'en-natural' : 'en-tags');
      const gl = CONFIG.vlMode === 'cpu' ? 0 : 999; // GPU 优先，全量卸载；cpu 模式则 0
      const child = spawn(PYTHON, [VL_CAPTION, '--image', tmpIn, '--format', fmt, '--gpu-layers', String(gl)], { windowsHide: true });
      let out = '';
      let errOut = '';
      child.stdout.on('data', (d) => (out += d.toString()));
      child.stderr.on('data', (d) => (errOut += d.toString()));
      child.on('close', (code) => {
        try { fs.unlinkSync(tmpIn); } catch (e) {}
        if (code !== 0 || !out.trim()) {
          return sendJSON(res, 500, { error: '反推失败: ' + (errOut.trim() || out.trim() || `exit ${code}`) });
        }
        // vl_caption.py 成功时只打印纯文本提示词（可能含 prompt 回显，已在脚本内裁掉）
        return sendJSON(res, 200, { prompt: out.trim() });
      });
      child.on('error', (err) => {
        try { fs.unlinkSync(tmpIn); } catch (e) {}
        return sendJSON(res, 500, { error: 'Python 执行失败: ' + String(err) });
      });
    });
    return;
  }

  // 历史画廊：基于 OUTPUT_DIR 实际图片文件（持久化，重启不丢）
  if (req.method === 'GET' && url.pathname === '/api/history') {
    try {
      const files = fs.readdirSync(OUTPUT_DIR).filter(f =>
        /\.(png|jpe?g|webp)$/i.test(f) && !/^mask_(in|out)_/.test(f));
      const items = files.map((f) => {
        const fp = path.join(OUTPUT_DIR, f);
        const st = fs.statSync(fp);
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(fp.replace(/\.(png|jpe?g|webp)$/i, '.json'), 'utf8')); } catch (e) {}
        return {
          name: f,
          url: `/outputs/${f}`,
          size: st.size,
          createdAt: meta.createdAt || st.mtimeMs,
          prompt: meta.prompt || '',
          mode: meta.mode || '',
          engine: meta.engine || '',
          width: meta.width || 0,
          height: meta.height || 0,
          elapsed: meta.elapsed || 0,
        };
      }).sort((a, b) => b.createdAt - a.createdAt);
      return sendJSON(res, 200, { items });
    } catch (e) { return sendJSON(res, 500, { error: String(e) }); }
  }

  // 删除单张历史记录（软删除 → 进回收站，可撤销）
  if (req.method === 'POST' && url.pathname === '/api/delete') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let p;
      try { p = JSON.parse(body); } catch (e) { return sendJSON(res, 400, { error: 'JSON 错误' }); }
      const name = path.basename(String(p.name || ''));
      if (!name || /[\\/]/.test(name)) return sendJSON(res, 400, { error: '非法文件名' });
      const fp = path.join(OUTPUT_DIR, name);
      if (!fs.existsSync(fp)) return sendJSON(res, 404, { error: '文件不存在' });
      try {
        moveToTrash(name);
        return sendJSON(res, 200, { ok: true, trashed: true });
      } catch (e) { return sendJSON(res, 500, { error: String(e) }); }
    });
    return;
  }

  // 撤销软删除：从回收站移回 outputs
  if (req.method === 'POST' && url.pathname === '/api/restore') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let p;
      try { p = JSON.parse(body); } catch (e) { return sendJSON(res, 400, { error: 'JSON 错误' }); }
      const name = path.basename(String(p.name || ''));
      if (!name || /[\\/]/.test(name)) return sendJSON(res, 400, { error: '非法文件名' });
      try {
        const ok = restoreFromTrash(name);
        if (!ok) return sendJSON(res, 404, { error: '回收站中无此文件' });
        return sendJSON(res, 200, { ok: true });
      } catch (e) { return sendJSON(res, 500, { error: String(e) }); }
    });
    return;
  }

  // 清空全部历史记录（软删除 → 全部进回收站，可撤销）
  if (req.method === 'POST' && url.pathname === '/api/clear') {
    try {
      const files = fs.readdirSync(OUTPUT_DIR).filter(f =>
        /\.(png|jpe?g|webp)$/i.test(f) && !/^mask_(in|out)_/.test(f));
      const names = [];
      for (const f of files) { moveToTrash(f); names.push(f); }
      return sendJSON(res, 200, { ok: true, removed: files.length, names });
    } catch (e) { return sendJSON(res, 500, { error: String(e) }); }
  }

  res.writeHead(404); res.end('Not found');
});

server.listen(PORT, () => {
  console.log(`[zimage-web] 服务已启动: http://localhost:${PORT}`);
  console.log(`[zimage-web] 引擎: ${SD_CLI}`);
  console.log(`[zimage-web] 输出目录: ${OUTPUT_DIR}`);
  // 若带 --open-browser，服务就绪后自动打开默认浏览器（容错：失败仅提示，不影响服务）
  if (OPEN_BROWSER) {
    setTimeout(() => {
      const url = `http://localhost:${PORT}`;
      exec(`cmd /c start "" "${url}"`, (err) => {
        if (err) console.log(`[zimage-web] 自动打开浏览器失败，请手动访问 ${url}`);
      });
    }, 1200);
  }
});
