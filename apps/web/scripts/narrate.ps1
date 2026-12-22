param([Parameter(Mandatory=$true)][string]$Encoder)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Speech
$root=(Resolve-Path "$PSScriptRoot/../../..").Path
$media=Join-Path $root '.turbo/launch-media'
$lines=Get-Content "$media/voice.json" -Encoding UTF8 -Raw | ConvertFrom-Json
$voice=New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoice('Microsoft Zira Desktop')
$voice.Rate=1
$segments=@()
try{
 for($i=0;$i -lt $lines.Count;$i++){
  $voice.SetOutputToWaveFile("$media/$i.wav")
  $voice.Speak($lines[$i])
  $voice.SetOutputToNull()
  $segments+="file '$i.mp4'"
  $length=if($i -eq 0){8}else{14}
  $wav=[IO.File]::ReadAllBytes("$media/$i.wav")
  $duration=$wav.Length/[BitConverter]::ToInt32($wav,28)
  $speed=[Math]::Max(1.0,$duration/($length-0.65)).ToString("0.000",[cultureinfo]::InvariantCulture)
  if([double]$speed -gt 1.55){throw "Narration too long for slide $i"}
  & $Encoder -nostdin -loglevel error -y -loop 1 -framerate 12 -i "$media/$i.png" -i "$media/$i.wav" -vf "fade=in:st=0:d=0.25,format=yuv420p" -af "atempo=$speed,adelay=250,apad" -t $length -threads 2 -c:v libx264 -preset veryfast -tune stillimage -crf 17 -c:a aac -ar 48000 -b:a 128k "$media/$i.mp4"
  if($LASTEXITCODE){throw "Video segment $i failed"}
 }
}finally{$voice.Dispose()}
$segments|Set-Content -Encoding ascii "$media/sequence.txt"
& $Encoder -nostdin -loglevel error -y -f concat -safe 1 -i "$media/sequence.txt" -i "$root/docs/launch/demo.en.vtt" -map 0:v -map 0:a -map 1:s -c copy -c:s mov_text -metadata:s:s:0 language=eng -t 120 -movflags +faststart "$root/docs/launch/demo.mp4"
if($LASTEXITCODE){throw 'Concatenation failed'}
& $Encoder -nostdin -hide_banner -i "$root/docs/launch/demo.mp4" -v error -f null -
if($LASTEXITCODE){throw 'Playback failed'}
Write-Output "Demo decoded successfully"
