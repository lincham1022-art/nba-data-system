@echo off
chcp 65001 >nul
set PYTHONIOENCODING=utf-8
cd /d "%~dp0importer"
echo NBA 隨身碟版更新（目前在 %~d0）：抓進行中賽季新比賽 -^> 轉換 -^> 檢查 -^> 上傳
echo.

rem ---- 找 Python：先 py，再 python（排除 Microsoft Store 假捷徑）----
set "PYEXE="
py -3 -c "import sys" >nul 2>nul
if not errorlevel 1 set "PYEXE=py -3"
if defined PYEXE goto :havepy
python -c "import sys" >nul 2>nul
if not errorlevel 1 set "PYEXE=python"
if defined PYEXE goto :havepy
echo 這台電腦找不到 Python。請先到 python.org 安裝 3.10 以上版本，安裝時勾選 Add python.exe to PATH，再重跑這個檔。
echo.
pause
exit /b 1

:havepy
echo 使用 Python：%PYEXE%

rem ---- 檢查套件，缺了就裝到這台電腦的使用者目錄（只需要第一次）----
%PYEXE% -c "import nba_api, gspread, openpyxl, requests, pandas, lxml, pdfplumber" >nul 2>nul
if not errorlevel 1 goto :run
echo 這台電腦缺少需要的套件，正在安裝，第一次約需 1~3 分鐘...
%PYEXE% -m pip install --user -r requirements.txt
if not errorlevel 1 goto :run
echo.
echo 套件安裝失敗：把上面的訊息貼給 Claude。
pause
exit /b 1

:run
echo.
%PYEXE% update.py %*
echo.
pause
