# Run in a Visual Studio x64 Native Tools prompt with Qt and Node on PATH.
$ErrorActionPreference = 'Stop'
$project = $PSScriptRoot
$repo = (Resolve-Path (Join-Path $project '..\..')).Path
function Invoke-Checked([string]$Command, [string[]]$Arguments) {
  & $Command @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Command failed with exit code $LASTEXITCODE" }
}
Push-Location $repo
try {
  Invoke-Checked npm @('run', 'build')
  Invoke-Checked npx @('vite', 'build', '--config', 'experiments/native-prototype/vite.core.config.mjs')
  Invoke-Checked node @('experiments/native-prototype/build-core.mjs')
  Invoke-Checked npx @('vite', 'build', '--config', 'experiments/native-prototype/vite.svgo.config.mjs')
  Invoke-Checked node @('experiments/native-prototype/build-svgo.mjs')
  Invoke-Checked node @('experiments/native-prototype/build-lan.mjs')
  foreach ($build in @(@{Name='build'; Config='CONFIG+=console'}, @{Name='build-gui'; Config='CONFIG-=console'})) {
    $directory = Join-Path $project $build.Name
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
    Push-Location $directory
    try {
      Invoke-Checked qmake @((Join-Path $project 'native.pro'), $build.Config)
      Invoke-Checked nmake @()
    } finally { Pop-Location }
  }
} finally { Pop-Location }
