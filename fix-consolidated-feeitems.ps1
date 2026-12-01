<#
  fix-consolidated-feeitems.ps1
  Repairs the broken consolidated PAYMENT_RECEIPT block in StudentPortal.tsx
  that pass-2 mangled via PowerShell template-literal consumption.
  Idempotent (guarded by FINALPASS marker).
#>

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'src\views\StudentPortal.tsx'
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

if ($content -match 'PATCH-FEEITEM:consolidated-FINALPASS') {
    Write-Host "Already repaired. No changes." -ForegroundColor Yellow
    return
}

# Locate the broken block from the consolidated marker through `student,`.
$brokenStart = $content.IndexOf('/* PATCH-FEEITEM:consolidated */')
if ($brokenStart -lt 0) { throw "consolidated marker not found." }

# Find the terminating `student,` line that comes after the broken block.
$studentAfter = $content.IndexOf("            student,`n          });", $brokenStart)
if ($studentAfter -lt 0) { throw "consolidated terminator not found." }

$brokenEnd = $studentAfter  # exclusive; we leave `            student,` and after untouched.

# Extract the broken text for confirmation.
$brokenText = $content.Substring($brokenStart, $brokenEnd - $brokenStart)
Write-Host "Broken block length: $($brokenText.Length)" -ForegroundColor DarkYellow

# Build the correct replacement.
$bt   = [char]96   # backtick
$dolr = '$'

$newBlock = @()
$newBlock += '/* PATCH-FEEITEM:consolidated-FINALPASS */'
$newBlock += "            feeName: ${bt}Consolidated Settlement (${dolr}{res.paidItemCount} items)${bt},"
$newBlock += '            feeItems: (feeSummary?.outstandingItems || []).map((it) => ({'
$newBlock += '              feeCode: it.id,'
$newBlock += '              feeName: it.title,'
$newBlock += "              description: ${bt}${dolr}{it.category} · ${dolr}{it.session} · ${dolr}{it.level}${bt},"
$newBlock += '              amount: Number(it.balanceRemaining || 0),'
$newBlock += '            })),'
$replacement = ($newBlock -join "`r`n") + "`r`n"

$content = $content.Substring(0, $brokenStart) + $replacement + $content.Substring($brokenEnd)

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $content, $utf8NoBom)

Write-Host "Repaired consolidated block." -ForegroundColor Green