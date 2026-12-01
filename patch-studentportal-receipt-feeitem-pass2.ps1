<#
  patch-studentportal-receipt-feeitem-pass2.ps1
  Second pass: apply the three fee-item edits that failed the first
  pass (invoice-fee, consolidated, legacy-invoice-receipt).
  Uses whitespace-tolerant regex anchors. Idempotent per marker.
#>

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'src\views\StudentPortal.tsx'
if (-not (Test-Path $file)) { throw "File not found: $file" }

$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
$original = $content
$applied = @()

function Marker-Present([string]$name) {
    return $content -match [regex]::Escape("/* PATCH-FEEITEM:$name */")
}

function Save-IfChanged {
    if ($script:content -ne $script:original) {
        $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
        [System.IO.File]::WriteAllText($script:file, $script:content, $utf8NoBom)
        Write-Host ""
        Write-Host "Patched: $script:file" -ForegroundColor Green
        Write-Host ("Edits applied: " + ($script:applied -join ', ')) -ForegroundColor Green
    } else {
        Write-Host "No changes were made." -ForegroundColor Yellow
    }
}

Write-Host "Second-pass patch: StudentPortal.tsx ..." -ForegroundColor Cyan

# ---------------------------------------------------------------------------
# EDIT 3 (retry): invoice-fee
# Locate the block that edit 2 injected inside handlePayInvoice (the one
# whose surrounding code has `const invoiceForReceipt` ABSENT) and rewrite it.
# We identify it by: the acceptance-fee marker comment followed by the
# `...res.transaction, feeName: 'Admission Acceptance Fee'` block, AND
# the enclosing function is handlePayInvoice (which is the occurrence
# immediately BEFORE `const handlePayAcceptanceFee`).
# ---------------------------------------------------------------------------

if (Marker-Present 'invoice-fee') {
    Write-Host "  SKIP  [invoice-fee] already applied" -ForegroundColor DarkYellow
} else {
    # Split the file at the start of handlePayAcceptanceFee.
    $splitToken = 'const handlePayAcceptanceFee'
    $splitIdx = $content.IndexOf($splitToken)
    if ($splitIdx -lt 0) {
        Write-Host "  WARN  [invoice-fee] could not locate handlePayAcceptanceFee; skipping" -ForegroundColor Yellow
    } else {
        $beforeSplit = $content.Substring(0, $splitIdx)
        $afterSplit  = $content.Substring($splitIdx)

        # Inside $beforeSplit, find the last occurrence of the acceptance-fee
        # block that edit 2 injected.
        $acceptBlock = @'
/* PATCH-FEEITEM:acceptance-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.transaction,
            feeName: 'Admission Acceptance Fee',
            feeCode: 'ACCEPTANCE_FEE',
          });
'@
        $lastIdx = $beforeSplit.LastIndexOf($acceptBlock)
        if ($lastIdx -lt 0) {
            Write-Host "  WARN  [invoice-fee] acceptance-fee block not found before handlePayAcceptanceFee; skipping" -ForegroundColor Yellow
        } else {
            $invoiceReplacement = @'
          const invoiceForReceipt = invoices.find((inv) => inv.id === invoiceId);
/* PATCH-FEEITEM:invoice-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.transaction,
            feeName: invoiceForReceipt?.title || 'Document / Invoice Payment',
            feeCode: invoiceForReceipt?.invoiceNumber || invoiceId,
          });
'@
            $beforeSplit = $beforeSplit.Substring(0, $lastIdx) + $invoiceReplacement + $beforeSplit.Substring($lastIdx + $acceptBlock.Length)
            $content = $beforeSplit + $afterSplit
            $applied += 'invoice-fee'
            Write-Host "  OK    [invoice-fee]" -ForegroundColor Green
        }
    }
}

# ---------------------------------------------------------------------------
# EDIT 4 (retry): consolidated - inject feeName + feeItems array
# Match on the unique `feeTitle: \`Consolidated Settlement (` substring and
# insert the new fields immediately AFTER that line (before `student,`).
# ---------------------------------------------------------------------------
if (Marker-Present 'consolidated') {
    Write-Host "  SKIP  [consolidated] already applied" -ForegroundColor DarkYellow
} else {
    # Regex: capture the feeTitle line (with any indentation) and inject after it.
    $pattern = '(?m)^(?<indent>[ \t]*)feeTitle:\s*`Consolidated Settlement \(.*?\)`,\s*$'
    $m = [regex]::Match($content, $pattern)
    if (-not $m.Success) {
        Write-Host "  WARN  [consolidated] feeTitle line not found; skipping" -ForegroundColor Yellow
    } else {
        $indent = $m.Groups['indent'].Value
        $insertion = @"

$indent/* PATCH-FEEITEM:consolidated */
$indent feeName: `Consolidated Settlement (` + '${res.paidItemCount}' + ` items)`,
$indent feeItems: (feeSummary?.outstandingItems || []).map((it) => ({
$indent   feeCode: it.id,
$indent   feeName: it.title,
$indent   description: ` + '`${it.category} · ${it.session} · ${it.level}`' + `,
$indent   amount: Number(it.balanceRemaining || 0),
$indent })),
"@
        # Build replacement: original matched line + the injected block.
        $matchedLine = $m.Value
        $replacement = $matchedLine + $insertion
        $content = $content.Substring(0, $m.Index) + $replacement + $content.Substring($m.Index + $m.Length)
        $applied += 'consolidated'
        Write-Host "  OK    [consolidated]" -ForegroundColor Green
    }
}

# ---------------------------------------------------------------------------
# EDIT 6 (retry): legacy-invoice-receipt - inject feeName + feeCode after
# `providerReference: inv.invoiceNumber,`
# ---------------------------------------------------------------------------
if (Marker-Present 'legacy-invoice-receipt') {
    Write-Host "  SKIP  [legacy-invoice-receipt] already applied" -ForegroundColor DarkYellow
} else {
    $anchor = 'providerReference: inv.invoiceNumber,'
    if ($content -notmatch [regex]::Escape($anchor)) {
        Write-Host "  WARN  [legacy-invoice-receipt] anchor not found; skipping" -ForegroundColor Yellow
    } else {
        # Determine the indentation of the anchor line.
        $anchorPattern = '(?m)^(?<indent>[ \t]*)' + [regex]::Escape($anchor) + '\s*$'
        $m2 = [regex]::Match($content, $anchorPattern)
        $indent2 = if ($m2.Success) { $m2.Groups['indent'].Value } else { '                              ' }
        $injection = @"

$indent2/* PATCH-FEEITEM:legacy-invoice-receipt */
$indent2 feeName: inv.title || 'Invoice Payment',
$indent2 feeCode: inv.invoiceNumber,
"@
        $content = $content.Replace($anchor, $anchor + $injection)
        $applied += 'legacy-invoice-receipt'
        Write-Host "  OK    [legacy-invoice-receipt]" -ForegroundColor Green
    }
}

Save-IfChanged