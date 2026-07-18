@echo off
REM One-click setup: engine + default models + python venv (for cloth-mask).
REM Pure ASCII.
setlocal
cd /d "%~dp0"

echo === [1/3] engine (sd-cli.exe, Vulkan) ===
call download_engine.bat

echo === [2/3] default models ===
call download_models.bat

echo === [3/3] python venv for cloth-mask ===
where python >nul 2>&1
if errorlevel 1 (
  echo Python not found - cloth-mask (one-click clothing) will be unavailable.
  echo Install Python 3.10+ later, then: python -m venv venv && venv\Scripts\pip install onnxruntime
  goto done
)
if not exist venv (
  echo Creating venv + installing onnxruntime (CPU)...
  python -m venv venv
)
call venv\Scripts\activate.bat
python -m pip install --upgrade pip >nul 2>&1
pip install onnxruntime
echo venv ready.

:done
echo.
echo Setup finished. Double-click start.bat to launch the web UI.
pause
