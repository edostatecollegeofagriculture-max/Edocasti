<#
  fix-consolidated-middle-dots.ps1
  Replaces the corrupted `Ã‚Â·` sequence on the consolidated feeItems
  description line with a plain ASCII hyphen separator, avoiding any
  further encoding concerns.
  Idempotent.
#>

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'src\views\StudentPortal.tsx'
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

if ($content -match 'MIDDOT-FIXED') {
    Write-Host "Already fixed. No changes." -ForegroundColor Yellow
    return
}

# Find the mojibake string (any of the variants produced by double-encoding).
# Replace the whole description line with a clean ASCII version.
$pattern = '(?m)^[ \t]*description:\s*`\$\{it\.category\}[^`]*\$\{it\.session\}[^`]*\$\{it\.level\}`,'
if ($content -notmatch $pattern) {
    throw "description line not found; aborting."
}

$indent = '              '  # 14 spaces, matching feeCode/feeName lines
$replacement = "${indent}description: `${it.category} - `${it.session} - `${it.level}`,"
# (Fix the accidental double-backtick above by string assembly instead)
$bt = [char]96
$d  = '$'
$replacement = $indent + "description: " + $bt + $d + "{it.category} - " + $d + "{it.session} - " + $d + "{it.level}" + $bt + ", /* MIDDOT-FIXED */"

$content = [regex]::Replace($content, $pattern, $replacement)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $content, $utf8NoBom)
Write-Host "Replaced mojibake with ASCII hyphens." -ForegroundColor Green