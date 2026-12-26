@echo off
rem Build packet.dll with the installed Visual Studio C++ tools.
rem   build.cmd <x64|arm64> <output folder>
setlocal
set "arch=%~1"
set "out=%~f2"
set "vswhere=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
for /f "usebackq delims=" %%i in (`"%vswhere%" -latest -products * -property installationPath`) do set "vs=%%i"
if not defined vs echo Visual Studio C++ tools not found 1>&2 & exit /b 1
set "target=x64"
if "%arch%"=="arm64" set "target=x64_arm64"
call "%vs%\VC\Auxiliary\Build\vcvarsall.bat" %target% >nul || exit /b 1
cl /nologo /O1 /GS- /W4 /WX /LD /Fo"%out%\packet.obj" "%~dp0packet.c" /link /NOLOGO /NOENTRY /NODEFAULTLIB /OUT:"%out%\packet.dll" || exit /b 1
del "%out%\packet.obj" "%out%\packet.lib" "%out%\packet.exp" 2>nul
exit /b 0
