@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
cd /d "%~dp0importer"
echo 補舊賽季 2023-24、2024-25（一季約 2~3 小時；2025-26 已抓過很快）。中途關掉再點一次會續抓
py update.py --backfill all %*
echo.
pause
