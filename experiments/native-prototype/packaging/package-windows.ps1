param([string]$OutputDirectory = (Join-Path $PSScriptRoot '..\build\package-windows'))
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$binary = Join-Path $project 'build-gui\release\svgx-native-prototype.exe'
$stage = Join-Path $OutputDirectory 'SVG-X Native Development'
if (Test-Path $stage) { throw "Package already exists: $stage" }
New-Item -ItemType Directory -Path $stage -Force | Out-Null
Copy-Item $binary $stage
Copy-Item (Join-Path $project '..\..\LICENSE') $stage
& windeployqt --release --qmldir $project (Join-Path $stage 'svgx-native-prototype.exe')
if ($LASTEXITCODE -ne 0) { throw "windeployqt failed with exit code $LASTEXITCODE" }
# Exercise the deployed copy without inheriting Qt's development environment.
$oldPath = $env:PATH
$oldPlugin = $env:QT_PLUGIN_PATH
$oldQml2 = $env:QML2_IMPORT_PATH
$oldQml = $env:QML_IMPORT_PATH
$oldTestPlatform = $env:SVGX_TEST_PLATFORM
try {
  $env:PATH = "$env:SystemRoot\system32;$env:SystemRoot"
  $env:SVGX_TEST_PLATFORM = 'windows'
  Remove-Item Env:QT_PLUGIN_PATH, Env:QML2_IMPORT_PATH, Env:QML_IMPORT_PATH -ErrorAction SilentlyContinue
  $process = Start-Process -FilePath (Join-Path $stage 'svgx-native-prototype.exe') -ArgumentList '--ui-test' -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Deployed UI test failed with exit code $($process.ExitCode)" }
  $fixture = (Resolve-Path (Join-Path $project '..\..\tests\fixtures\review\color-bicycle.png')).Path
  $process = Start-Process -FilePath (Join-Path $stage 'svgx-native-prototype.exe') -ArgumentList @('--self-test', "`"$fixture`"") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Deployed self-test failed with exit code $($process.ExitCode)" }
} finally {
  $env:PATH = $oldPath
  $env:QT_PLUGIN_PATH = $oldPlugin
  $env:QML2_IMPORT_PATH = $oldQml2
  $env:QML_IMPORT_PATH = $oldQml
  $env:SVGX_TEST_PLATFORM = $oldTestPlatform
}
Compress-Archive -Path $stage -DestinationPath (Join-Path $OutputDirectory 'svgx-native-windows-development.zip')
$iscc = Get-Command ISCC.exe -ErrorAction SilentlyContinue
$defaultIscc = Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'
$compiler = if ($iscc) { $iscc.Source } elseif (Test-Path $defaultIscc) { $defaultIscc } else { $null }
if ($compiler) {
  $resolvedStage = (Resolve-Path $stage).Path
  $resolvedOutput = (Resolve-Path $OutputDirectory).Path
  & $compiler "/DAppStage=$resolvedStage" "/O$resolvedOutput" '/Fsvgx-native-windows-development-setup' (Join-Path $PSScriptRoot 'windows-installer.iss')
  if ($LASTEXITCODE -ne 0) { throw "Inno Setup failed with exit code $LASTEXITCODE" }
} else {
  Write-Warning 'Inno Setup 6 was not found; only the portable zip was created.'
}
Write-Output "Created unsigned Windows development bundle in $OutputDirectory"
