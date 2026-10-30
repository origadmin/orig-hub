@echo off
rem OrigHub unified control - ONE script for dev + release (two isolated worlds).
rem Keep this file pure ASCII (cmd.exe reads it as ANSI).
rem
rem Double-click with no arguments -> interactive menu (the normal way in).
rem With arguments the subcommand is passed straight through, e.g.:
rem   hub.cmd dev build
rem   hub.cmd release build
rem   hub.cmd release run
rem   hub.cmd status

setlocal enabledelayedexpansion
cd /d "%~dp0.."
set "REPO=%CD%"
set "HUB=%~dp0hub.py"
set "DELIVER=%~dp0deliver.sh"

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] python not found in PATH.
    pause
    exit /b 2
)

if not "%~1"=="" (
    python "%HUB%" %*
    exit /b %ERRORLEVEL%
)

:menu
cls
echo ============================================================
echo  OrigHub - control panel
echo ============================================================
echo.
python "%HUB%" status
echo.
echo ------------------------------------------------------------
echo   1  Start app            release: orig-hub.exe  (19786/19787)
echo   2  Start dev stack      daemon 29786 + tg 29787 + vite 5180
echo   3  Stop dev stack
echo   4  Stop app
echo   5  Deliver (shell)      tsc + vite + tauri build -^> bin/
echo   6  Deliver (with engine) rebuild orig-daemon + orig-tg too
echo   7  Refresh status
echo   0  Exit
echo ------------------------------------------------------------
set "CHOICE="
set /p "CHOICE=Select: "
echo.

if "%CHOICE%"=="1" goto do_run
if "%CHOICE%"=="2" goto do_dev_start
if "%CHOICE%"=="3" goto do_dev_stop
if "%CHOICE%"=="4" goto do_release_stop
if "%CHOICE%"=="5" goto do_deliver
if "%CHOICE%"=="6" goto do_deliver_engine
if "%CHOICE%"=="7" goto menu
if "%CHOICE%"=="0" exit /b 0
echo Unknown choice.
pause
goto menu

:do_run
python "%HUB%" release run
goto done

:do_dev_start
python "%HUB%" dev start
goto done

:do_dev_stop
python "%HUB%" dev stop
goto done

:do_release_stop
python "%HUB%" release stop
goto done

:do_deliver
call :run_deliver
goto done

:do_deliver_engine
call :run_deliver --engine
goto done

:run_deliver
where bash >nul 2>nul
if errorlevel 1 (
    echo [ERROR] bash not found. deliver.sh needs Git Bash / WSL.
    exit /b 2
)
bash "%DELIVER%" %*
exit /b %ERRORLEVEL%

:done
echo.
echo ------------------------------------------------------------
echo  Done. Press any key to go back to the menu.
echo ------------------------------------------------------------
pause >nul
goto menu
