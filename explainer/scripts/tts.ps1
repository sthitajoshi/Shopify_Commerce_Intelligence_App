# Generates one WAV per narration beat with the built-in Windows speech engine (System.Speech, offline).
# Usage: powershell -File scripts/tts.ps1   (run from the explainer folder)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$root = Split-Path -Parent $PSScriptRoot
$narration = Get-Content (Join-Path $root "narration.json") -Raw | ConvertFrom-Json
$outDir = Join-Path $root "out/voice"
New-Item -ItemType Directory -Force $outDir | Out-Null
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$synth.SelectVoice($narration.voice)
$synth.Rate = [int]$narration.rate
$format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
foreach ($beat in $narration.beats) {
  $file = Join-Path $outDir ($beat.id + ".wav")
  $synth.SetOutputToWaveFile($file, $format)
  $synth.Speak($beat.say)
  $synth.SetOutputToNull()
  Write-Output "$($beat.id) -> $file"
}
$synth.Dispose()
