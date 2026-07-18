@echo off
REM === download_engine.bat ===
REM Download a Vulkan-enabled sd-cli.exe for Windows (AMD / Intel GPUs).
REM Pure ASCII only (Windows codepage 936 / GBK safe).
REM
REM WHY THIS IS SPECIAL:
REM Official leejet/stable-diffusion.cpp releases ship Windows builds as
REM   win-cpu, win-cuda12, win-rocm  -- but NO Windows Vulkan build.
REM (Vulkan prebuilt exists only for Linux in those releases.)
REM For AMD + Windows you NEED a Vulkan build. Two ways to get one:
REM   1) Use the maintainer's known-good Vulkan sd-cli.exe, attached as a
REM      release asset on THIS repo (recommended - just works with Z-Image).
REM   2) Build from source yourself (see README "Engine" section) and copy
REM      bin\Release\sd-cli.exe into engine\.
REM
REM OPTION 1: set ENGINE_REPO below to "your-username/zimage-web" (the repo
REM where you uploaded sd-cli.exe as a release asset), then run this script.
REM Or skip this script entirely: just drop your Vulkan sd-cli.exe into engine\.

setlocal
cd /d "%~dp0"

if not exist engine mkdir engine

set ENGINE_REPO=YOUR_GITHUB_USERNAME/zimage-web
set ENGINE_URL=https://github.com/%ENGINE_REPO%/releases/latest/download/sd-cli.exe

if "%ENGINE_REPO%"=="YOUR_GITHUB_USERNAME/zimage-web" (
  echo.
  echo [!] ENGINE_REPO is still the placeholder.
  echo.
  echo To auto-download, edit this file and set ENGINE_REPO to the GitHub
  echo repo where you attached sd-cli.exe (Vulkan) as a release asset.
  echo.
  echo Otherwise, just copy a Vulkan-enabled sd-cli.exe into:
  echo     engine\sd-cli.exe
  echo then run setup.bat (models + venv) and start.bat.
  echo.
  echo Need to build it yourself? See README "Engine / sd-cli.exe" section.
  echo.
  pause
  exit /b 0
)

echo [*] Downloading sd-cli.exe (Vulkan) from:
echo     %ENGINE_URL%
curl -L -o engine/sd-cli.exe "%ENGINE_URL%"

if exist engine/sd-cli.exe (
  echo [OK] engine/sd-cli.exe downloaded. Next: run setup.bat
) else (
  echo [X] Download failed. Check ENGINE_REPO, or build from source (README).
  pause
  exit /b 1
)
pause
