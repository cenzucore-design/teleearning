param(
  [ValidateRange(1, 65535)]
  [int]$Port = 8000
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path -LiteralPath $PSScriptRoot).Path
$prefix = "http://127.0.0.1:$Port/"
$files = @{
  "" = @{ File = "index.html"; ContentType = "text/html; charset=utf-8" }
  "index.html" = @{ File = "index.html"; ContentType = "text/html; charset=utf-8" }
  "app.js" = @{ File = "app.js"; ContentType = "application/javascript; charset=utf-8" }
  "styles.css" = @{ File = "styles.css"; ContentType = "text/css; charset=utf-8" }
  "supabase-config.js" = @{ File = "supabase-config.js"; ContentType = "application/javascript; charset=utf-8" }
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($prefix)
Write-Output "Starting BitPay static server on $prefix"

try {
  $listener.Start()
  Write-Output "Serving BitPay at $prefix"

  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response

    try {
      if ($context.Request.HttpMethod -ne "GET" -and $context.Request.HttpMethod -ne "HEAD") {
        $response.StatusCode = 405
        continue
      }

      $relativePath = [Uri]::UnescapeDataString($context.Request.Url.AbsolutePath.TrimStart("/"))
      if (-not $files.ContainsKey($relativePath)) {
        $response.StatusCode = 404
        continue
      }

      $file = $files[$relativePath]
      $filePath = Join-Path $root $file.File
      $content = [IO.File]::ReadAllBytes($filePath)
      $response.StatusCode = 200
      $response.ContentType = $file.ContentType
      $response.ContentLength64 = $content.Length
      $response.Headers["Cache-Control"] = "no-store"
      $response.Headers["X-Content-Type-Options"] = "nosniff"

      if ($context.Request.HttpMethod -eq "GET") {
        $response.OutputStream.Write($content, 0, $content.Length)
      }
    } finally {
      $response.Close()
    }
  }
} finally {
  if ($listener.IsListening) {
    $listener.Stop()
  }
  $listener.Close()
}
