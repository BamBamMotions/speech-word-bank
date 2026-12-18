# Plays the newest phrase the app saved and runs whisper-cli.exe on it, with the model chosen in the app.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$wdir = Join-Path $here 'engines\whisper'
$cli  = Get-ChildItem $wdir -Recurse -Filter 'whisper-cli.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
$wav  = Get-ChildItem (Join-Path $wdir 'debug') -Filter '*.wav' -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $cli) { Write-Host 'whisper-cli.exe not found. Run get-whisper.bat first.'; exit 1 }
if (-not $wav) { Write-Host 'No saved phrase yet. Start the app, say a sentence, wait for it to finish, then run this again.'; exit 1 }

$cfg = $null; try { $cfg = Get-Content (Join-Path $here 'settings.json') -Raw | ConvertFrom-Json } catch {}
$mdir = Join-Path $here 'models'
if ($cfg -and $cfg.modelsDir -and (Test-Path $cfg.modelsDir)) { $mdir = $cfg.modelsDir }
$models = @(Get-ChildItem $mdir -Recurse -Filter 'ggml-*.bin' -ErrorAction SilentlyContinue)
if (-not $models) { Write-Host ('No ggml-*.bin model found in ' + $mdir); exit 1 }
$want = ''; if ($cfg -and $cfg.model) { $want = [string]$cfg.model }
$model = $models | Where-Object { $want -ne '' -and $want.EndsWith($_.Name) } | Select-Object -First 1
if (-not $model) { $model = $models | Select-Object -First 1 }

Write-Host ''
Write-Host ('Phrase : ' + $wav.Name + '  (playing it now - does your voice sound clear?)')
Write-Host ('Model  : ' + $model.Name)
Write-Host ''
Start-Process $wav.FullName
$t0 = Get-Date
$out = & $cli.FullName -m $model.FullName -f $wav.FullName -t 4 -l en -nt 2>&1
$secs = [math]::Round(((Get-Date) - $t0).TotalSeconds, 1)
$text = ($out | Where-Object { $_ -notmatch '^(whisper_|system_info|main:|load_backend|ggml_|output_)' -and $_ -match '\S' }) -join "`n"
Write-Host 'Whisper heard:'
Write-Host $text -ForegroundColor Green
Write-Host ''
Write-Host ('Took ' + $secs + ' seconds.')
Set-Content (Join-Path $here 'test-result.txt') ("Model: " + $model.Name + "`nPhrase: " + $wav.Name + "`nSeconds: " + $secs + "`nText:`n" + $text)
Write-Host 'Saved to test-result.txt'
