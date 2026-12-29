@echo off
chcp 65001 >nul
rem 執行一次就好：建立每天 17:00 的自動更新；重複執行會覆蓋舊設定
set "NBA_DIR=%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $d=$env:NBA_DIR; $a=New-ScheduledTaskAction -Execute ($d+'update_auto.bat') -WorkingDirectory $d.TrimEnd('\'); $t=New-ScheduledTaskTrigger -Daily -At '17:00'; $s=New-ScheduledTaskSettingsSet -StartWhenAvailable -RunOnlyIfNetworkAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 3); Register-ScheduledTask -TaskName 'NBA_daily_update' -Action $a -Trigger $t -Settings $s -Force | Out-Null; $n=(Get-ScheduledTaskInfo -TaskName 'NBA_daily_update').NextRunTime; Write-Host ('NEXT RUN: '+$n.ToString('yyyy-MM-dd HH:mm'))"
if errorlevel 1 goto :fail
echo.
echo 設定完成：每天 17:00 自動更新。上面 NEXT RUN 是下次執行時間。
echo 要取消：在 PowerShell 執行 schtasks /Delete /TN NBA_daily_update /F
pause
exit /b 0

:fail
echo.
echo 設定失敗：把上面的訊息貼給 Claude。
pause
exit /b 1
