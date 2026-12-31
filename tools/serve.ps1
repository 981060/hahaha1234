param([int]$Port = 8765, [string]$Root = "")
# Minimal static file server for 狼人杀·法官助手 (PowerShell, no Node/Python needed).
# 电脑上双击可运行：把本目录当静态站点开在 0.0.0.0:$Port，手机连同一个 Wi-Fi 即可访问。
$ErrorActionPreference = "Stop"
if (-not $Root) { $Root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path) }
$Root = (Resolve-Path $Root).Path
$mime = @{ ".html" = "text/html; charset=utf-8"; ".css" = "text/css; charset=utf-8"; ".js" = "application/javascript; charset=utf-8"; ".wav" = "audio/wav"; ".json" = "application/json; charset=utf-8"; ".png" = "image/png"; ".ico" = "image/x-icon"; ".svg" = "image/svg+xml"; ".webmanifest" = "application/manifest+json" }

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Any, $Port)
$listener.Start()
Write-Host "Serving $Root"
Write-Host "Local:  http://localhost:$Port/"
try {
  Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop |
    Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" } |
    ForEach-Object { Write-Host "Phone:  http://$($_.IPAddress):$Port/   ($($_.InterfaceAlias))" }
} catch {}
Write-Host "Press Ctrl+C to stop."

function Send-Response($stream, [int]$code, [string]$status, [string]$type, [byte[]]$body) {
  $head = "HTTP/1.1 $code $status`r`nContent-Type: $type`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nConnection: close`r`n`r`n"
  $hb = [Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($hb, 0, $hb.Length)
  if ($body.Length) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}

while ($true) {
  $client = $listener.AcceptTcpClient()
  try {
    $client.ReceiveTimeout = 5000
    $client.SendTimeout = 15000
    $stream = $client.GetStream()
    $reader = New-Object System.IO.StreamReader($stream, [Text.Encoding]::ASCII, $false, 8192, $true)
    $line = $reader.ReadLine()
    if (-not $line) { $client.Close(); continue }
    while ($true) { $h = $reader.ReadLine(); if ([string]::IsNullOrEmpty($h)) { break } }
    $parts = $line.Split(" ")
    $method = $parts[0]; $target = $parts[1]
    $q = $target.IndexOf("?"); if ($q -ge 0) { $target = $target.Substring(0, $q) }
    $rel = [Uri]::UnescapeDataString($target).TrimStart("/")
    if ([string]::IsNullOrEmpty($rel)) { $rel = "index.html" }
    $full = [IO.Path]::GetFullPath((Join-Path $Root $rel))
    if (-not $full.StartsWith($Root, [StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $full -PathType Leaf)) {
      Send-Response $stream 404 "Not Found" "text/plain; charset=utf-8" ([Text.Encoding]::UTF8.GetBytes("404"))
      $client.Close(); continue
    }
    $ext = [IO.Path]::GetExtension($full).ToLower()
    $ct = $mime[$ext]; if (-not $ct) { $ct = "application/octet-stream" }
    if ($method -eq "HEAD") {
      $len = (Get-Item $full).Length
      $head = "HTTP/1.1 200 OK`r`nContent-Type: $ct`r`nContent-Length: $len`r`nConnection: close`r`n`r`n"
      $hb = [Text.Encoding]::ASCII.GetBytes($head); $stream.Write($hb, 0, $hb.Length); $stream.Flush()
    } else {
      Send-Response $stream 200 "OK" $ct ([IO.File]::ReadAllBytes($full))
    }
    $client.Close()
  } catch {
    try { $client.Close() } catch {}
  }
}
