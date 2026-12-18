# Downloads the whisper.cpp program (Windows, CPU) into engines\whisper. Run through get-whisper.bat.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = 'SilentlyContinue'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$dest = Join-Path $here 'engines\whisper'
$tmpZip = Join-Path $env:TEMP 'whisper-bin-x64.zip'
$tmpDir = Join-Path $env:TEMP 'whisper-bin-extract'

function Install-FromZip($zip) {
  if (Test-Path $tmpDir) { Remove-Item $tmpDir -Recurse -Force }
  Expand-Archive $zip -DestinationPath $tmpDir -Force
  $srv = Get-ChildItem $tmpDir -Recurse -Filter 'whisper-server.exe' | Select-Object -First 1
  if (-not $srv) { return $false }
  New-Item -ItemType Directory -Force $dest | Out-Null
  Copy-Item (Join-Path $srv.DirectoryName '*') $dest -Recurse -Force
  return $true
}

try {
  $manual = Join-Path $here 'whisper-bin-x64.zip'
  if (Test-Path $manual) {
    Write-Host 'Using the zip file found next to this script...'
    if (-not (Install-FromZip $manual)) { throw 'That zip does not contain whisper-server.exe' }
  } else {
    Write-Host 'Looking for the Windows download on GitHub...'
    $rels = Invoke-RestMethod 'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=60' -Headers @{ 'User-Agent' = 'speech-word-bank' }
    $cands = @()
    foreach ($r in $rels) { foreach ($a in $r.assets) { if ($a.name -eq 'whisper-bin-x64.zip') { $cands += [pscustomobject]@{ url = $a.browser_download_url; tag = $r.tag_name } } } }
    if (-not $cands) { throw 'NOASSET' }
    $ok = $false
    foreach ($c in ($cands | Select-Object -First 4)) {
      Write-Host ('Downloading ' + $c.tag + ' ...')
      Invoke-WebRequest $c.url -OutFile $tmpZip -UseBasicParsing
      if (Install-FromZip $tmpZip) { $ok = $true; Write-Host ('Installed ' + $c.tag); break }
      Write-Host 'That build has no whisper-server.exe, trying an older one...'
    }
    if (-not $ok) { throw 'NOSERVER' }
  }
  Remove-Item $tmpZip, $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
  Write-Host ''
  Write-Host 'Done. whisper.cpp is ready.'
  exit 0
} catch {
  Write-Host ''
  Write-Host ('Automatic download did not work: ' + $_.Exception.Message) -ForegroundColor Yellow
  Write-Host ''
  Write-Host 'Do it by hand (2 minutes):'
  Write-Host '  1. Open  https://github.com/ggml-org/whisper.cpp/releases  in your browser.'
  Write-Host '  2. Under Assets of a recent release, download  whisper-bin-x64.zip  (if you do not see it, open an older release).'
  Write-Host '  3. Put that zip file in this folder (next to get-whisper.bat) and run get-whisper.bat again.'
  exit 1
}
