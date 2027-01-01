@echo off
setlocal DisableDelayedExpansion
node.exe --no-warnings "%~dp0scripts\local.mjs" --stop
if errorlevel 1 (
    echo Could not stop the local PrepDeck server.
    pause
    exit /b 1
)
