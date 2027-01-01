@echo off
setlocal DisableDelayedExpansion
node.exe --no-warnings "%~dp0scripts\local.mjs" --start
if errorlevel 1 (
    echo PrepDeck needs Node.js 24 and the adjacent Mock Test Bank folder.
    pause
    exit /b 1
)
start "" "http://127.0.0.1:8773/"
