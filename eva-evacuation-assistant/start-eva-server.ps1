# E.V.A Local HTTP Server & ESP32 Telemetry Bridge (Zero-Dependency PowerShell)
param(
  [int]$Port = 8080
)

$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$Listener = New-Object System.Net.HttpListener
$Listener.Prefixes.Add("http://localhost:$Port/")
$Listener.Start()

Write-Host "====================================================" -ForegroundColor Cyan
Write-Host " E.V.A — Evacuation Vigilance Assistant Server" -ForegroundColor Cyan
Write-Host " URL: http://localhost:$Port/" -ForegroundColor Green
Write-Host " Press Ctrl+C to stop." -ForegroundColor Yellow
Write-Host "====================================================" -ForegroundColor Cyan

$LatestTelemetry = '{"board":"esp32","rssi":-55,"rooms":[0,0,0,0],"lastRfid":"","lastReader":0}'

$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
}

try {
  while ($Listener.IsListening) {
    $Context = $Listener.GetContext()
    $Req = $Context.Request
    $Res = $Context.Response
    $Path = $Req.Url.AbsolutePath

    $Res.Headers.Add("Access-Control-Allow-Origin", "*")
    $Res.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    $Res.Headers.Add("Access-Control-Allow-Headers", "Content-Type")

    if ($Req.HttpMethod -eq "OPTIONS") {
      $Res.StatusCode = 204
      $Res.Close()
      continue
    }

    if ($Path -eq "/api/telemetry" -and $Req.HttpMethod -eq "POST") {
      $Reader = New-Object System.IO.StreamReader($Req.InputStream, $Req.ContentEncoding)
      $LatestTelemetry = $Reader.ReadToEnd()
      $Reader.Close()
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes('{"ok":true}')
      $Res.ContentType = "application/json; charset=utf-8"
      $Res.OutputStream.Write($Bytes, 0, $Bytes.Length)
      $Res.Close()
      continue
    }

    if ($Path -eq "/api/telemetry" -and $Req.HttpMethod -eq "GET") {
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes($LatestTelemetry)
      $Res.ContentType = "application/json; charset=utf-8"
      $Res.OutputStream.Write($Bytes, 0, $Bytes.Length)
      $Res.Close()
      continue
    }

    if ($Path -eq "/") { $Path = "/index.html" }
    $SafeRel = $Path.TrimStart("/").Replace("/", "\")
    $FilePath = Join-Path $Root $SafeRel

    if ((Test-Path $FilePath) -and -not (Get-Item $FilePath).PSIsContainer) {
      $Ext = [System.IO.Path]::GetExtension($FilePath).ToLower()
      $Res.ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
      $Bytes = [System.IO.File]::ReadAllBytes($FilePath)
      $Res.OutputStream.Write($Bytes, 0, $Bytes.Length)
    } else {
      $Res.StatusCode = 404
      $Bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
      $Res.OutputStream.Write($Bytes, 0, $Bytes.Length)
    }
    $Res.Close()
  }
} finally {
  $Listener.Stop()
}
