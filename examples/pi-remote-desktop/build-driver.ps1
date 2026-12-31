# Use the pinned release by default. With a checkout, build that same revision from source, as the npm package does.
param([string] $Checkout)
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$commit = (Get-Content -Raw ./driver-commit).Trim()
$repo = 'https://github.com/badlogic/pi-roam-computer-use'
$build = Join-Path $PSScriptRoot 'node_modules/.cache/desktop'
$bin = Join-Path $PSScriptRoot 'bin'

function Invoke-Checked($program, [string[]] $arguments) {
    & $program @arguments
    if ($LASTEXITCODE -ne 0) { throw "$program exited with $LASTEXITCODE" }
}

New-Item -ItemType Directory -Force $build, $bin | Out-Null
if ($Checkout) {
    $source = (Resolve-Path $Checkout).Path
} else {
    $source = Join-Path $build 'upstream'
    if (!(Test-Path "$source/.git")) { Invoke-Checked git @('init', '-q', $source) }
    if (!(Test-Path "$source/driver.json") -or (git -C $source rev-parse HEAD) -ne $commit) {
        Invoke-Checked git @('-C', $source, 'fetch', '--depth', '1', $repo, $commit)
        Invoke-Checked git @('-C', $source, 'checkout', '--detach', $commit)
    }
}
if ((git -C $source rev-parse HEAD) -ne $commit) { throw "Expected revision $commit" }
$driver = (git -C $source show "${commit}:driver.json" | ConvertFrom-Json).windows
$file = Join-Path "$source/driver-windows/bin" $driver.asset
if ($Checkout) {
    Invoke-Checked powershell.exe @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$source/scripts/build-driver-windows.ps1")
    Invoke-Checked node @('windows/licenses.mjs', "$source/driver-windows", "$bin/driver-LICENSES")
} else {
    New-Item -ItemType Directory -Force "$source/driver-windows/bin" | Out-Null
    if (!(Test-Path $file) -or (Get-FileHash $file -Algorithm SHA256).Hash -ne $driver.sha256) {
        Invoke-WebRequest -UseBasicParsing "$repo/releases/download/$($driver.version)/$($driver.asset)" -OutFile $file
    }
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $driver.sha256) { throw 'Unexpected driver SHA-256' }
}
Invoke-Checked node @('check-driver.mjs', $file, $driver.version)
Copy-Item -Force $file "$bin/computer-use-driver.exe"

$cmake = 'cmake.exe'
if (!(Get-Command $cmake -ErrorAction SilentlyContinue)) {
    $vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
    $cmake = & $vswhere -latest -products * -find 'Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
    if (!$cmake) { throw 'Install CMake or the Visual Studio C++ CMake tools for Windows.' }
}
Invoke-Checked $cmake @('-S', 'windows', '-B', $build, '-A', 'x64')
Invoke-Checked $cmake @('--build', $build, '--config', 'Release', '--parallel')
Invoke-Checked "$build/Release/check-sound.exe" @()
Invoke-Checked $cmake @('--install', $build, '--config', 'Release', '--prefix', $bin)
