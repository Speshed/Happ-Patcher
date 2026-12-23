@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ============================================================
echo   1. Патч файла или папки с JSON-профилями Happ / Xray
echo ============================================================
echo.

where node >nul 2>&1
if errorlevel 1 goto :no_node

set "TARGET_PATH=%~1"
if not "%TARGET_PATH%"=="" goto :run_patch

echo Перетащите JSON-файл или папку на этот батник
echo либо вставьте путь ниже и нажмите Enter:
echo.
set /p TARGET_PATH=Путь: 

:run_patch
if not defined TARGET_PATH goto :empty
set "TARGET_PATH=%TARGET_PATH:"=%"
if "%TARGET_PATH%"=="" goto :empty
echo.
node fix_happ_json.js "%TARGET_PATH%"
echo.
pause
exit /b 0

:empty
echo [ERROR] Путь не указан.
echo.
pause
exit /b 1

:no_node
echo [ERROR] Node.js не найден! Установите Node.js 18+ или откройте 3_open_ui.bat.
echo.
pause
exit /b 1
