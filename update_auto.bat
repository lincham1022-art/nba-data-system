@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
title NBA 每日自動更新
rem 由工作排程器每天 17:00 執行；手動更新請用 update.bat
rem 關機錯過 17:00 時，開機後會補跑；15:00 以前可能有比賽還在打，不抓，等當天 17:00
powershell -NoProfile -Command "exit (Get-Date).Hour"
if %errorlevel% LSS 15 exit /b 0

cd /d "%~dp0importer"
echo NBA 每日自動更新，跑完會自己關閉，請不要點視窗裡面
py update.py
if errorlevel 1 goto :fail
exit /b 0

:fail
echo.
echo ************ 更新失敗，資料沒有上傳 ************
echo 把上面最後幾行貼給 Claude，或直接執行 update.bat 再試一次。
pause
exit /b 1
