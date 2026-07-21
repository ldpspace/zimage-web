@echo off
REM === download_vl.bat ===
REM Download the "reverse prompt" (image-to-text) pieces:
REM   1) llama.cpp Vulkan engine  -> vl-engine\llama-mtmd-cli.exe
REM   2) Qwen2.5-VL-3B GGUF       -> models\Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf
REM   3) mmproj projector         -> models\mmproj-f16.gguf
REM Pure ASCII (Windows codepage 936 / GBK safe).
REM Optional: only needed if you want the "reverse prompt" button.

setlocal
cd /d "%~dp0"

set "VL_ENGINE=vl-engine"
set "MODELS=models"
if not exist "%VL_ENGINE%" mkdir "%VL_ENGINE%"
if not exist "%MODELS%" mkdir "%MODELS%"

REM ---- 1) llama.cpp Vulkan engine (contains llama-mtmd-cli.exe) ----
set "LLAMA_TAG=b10075"
set "LLAMA_ZIP=llama-%LLAMA_TAG%-bin-win-vulkan-x64.zip"
set "LLAMA_URL=https://github.com/ggml-org/llama.cpp/releases/download/%LLAMA_TAG%/%LLAMA_ZIP%"

echo [1/3] Downloading llama.cpp Vulkan engine ...
curl -L -o "%TEMP%\%LLAMA_ZIP%" "%LLAMA_URL%"
if errorlevel 1 (
  echo [X] Failed to download llama.cpp engine. Check your network.
  pause
  exit /b 1
)
echo Extracting ...
powershell -NoProfile -Command "Expand-Archive -Force '%TEMP%\%LLAMA_ZIP%' '%TEMP%\llama_vl'"
powershell -NoProfile -Command "$f=Get-ChildItem '%TEMP%\llama_vl' -Recurse -Filter 'llama-mtmd-cli.exe' | Select-Object -First 1; if($f){Copy-Item $f.FullName '%VL_ENGINE%\llama-mtmd-cli.exe' -Force; Write-Host 'copied' $f.FullName} else {Write-Host 'llama-mtmd-cli.exe NOT FOUND'}"

REM ---- 2) Qwen2.5-VL-3B GGUF (vision-language model, Q4 ~2GB) ----
set "MIRROR=https://hf-mirror.com"
set "MODEL_REPO=Qwen/Qwen2.5-VL-3B-Instruct-GGUF"
set "MODEL_FILE=Qwen2.5-VL-3B-Instruct-Q4_K_M.gguf"
echo [2/3] Downloading %MODEL_FILE% ...
curl -L -o "%MODELS%\%MODEL_FILE%" "%MIRROR%/%MODEL_REPO%/resolve/main/%MODEL_FILE%"
if errorlevel 1 (
  echo [X] Failed to download language model.
  pause
  exit /b 1
)

REM ---- 3) mmproj projector (vision tower) ----
set "MMPROJ_REPO=Qwen/Qwen2.5-VL-3B-Instruct"
set "MMPROJ_FILE=mmproj-f16.gguf"
echo [3/3] Downloading mmproj ...
curl -L -o "%MODELS%\%MMPROJ_FILE%" "%MIRROR%/%MMPROJ_REPO%/resolve/main/%MMPROJ_FILE%"
if errorlevel 1 (
  echo mmproj-f16.gguf not found, trying mmproj-f32.gguf ...
  curl -L -o "%MODELS%\%MMPROJ_FILE%" "%MIRROR%/%MMPROJ_REPO%/resolve/main/mmproj-f32.gguf"
)

echo.
echo [OK] Done. Files are in %VL_ENGINE%\ and %MODELS%\.
echo The "reverse prompt" button is now ready.
echo.
pause
