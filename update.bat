@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
cd /d "%~dp0importer"
echo NBA 每日更新：抓進行中賽季的新比賽 -^> 轉換 -^> 檢查 -^> 上傳
py update.py %*
echo.
pause
