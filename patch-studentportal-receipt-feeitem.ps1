<#
  patch-studentportal-receipt-feeitem.ps1
  Adds fee-item data to every PAYMENT_RECEIPT trigger in StudentPortal.tsx
  so the new "Fee Item / Payment Description" section on the official
  bursary receipt always has data to display.
  Idempotent per-edit; safe to re-run.
#>

$ErrorActionPreference = 'Stop'
$file = Join-Path $PSScriptRoot 'src\views\StudentPortal.tsx'
if (-not (Test-Path $file)) { throw "File not found: $file" }

$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)
$original = $content
$applied = @()

function Apply-Edit {
    param([string]$Name, [string]$Anchor, [string]$Replacement)
    if ($script:content -match [regex]::Escape("/* PATCH-FEEITEM:$Name */")) {
        Write-Host "  SKIP  [$Name] already applied" -ForegroundColor DarkYellow
        return
    }
    if ($script:content -notmatch [regex]::Escape($Anchor)) {
        Write-Host "  WARN  [$Name] anchor not found; skipping" -ForegroundColor Yellow
        return
    }
    $script:content = $script:content.Replace($Anchor, $Replacement)
    $script:applied += $Name
    Write-Host "  OK    [$Name]" -ForegroundColor Green
}

Write-Host "Patching StudentPortal.tsx ..." -ForegroundColor Cyan

# ---------------------------------------------------------------------------
# EDIT 1: handlePayIndividualFee - forward the fee item name & code
# ---------------------------------------------------------------------------
Apply-Edit -Name 'individual-fee' `
    -Anchor  'onOpenPrintModal(''PAYMENT_RECEIPT'', { ...res.payment, student });' `
    -Replacement @'
/* PATCH-FEEITEM:individual-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.payment,
            feeName: feeItem.title,
            feeCode: feeItem.id,
            student,
          });
'@

# ---------------------------------------------------------------------------
# EDIT 2: handlePayAcceptanceFee - label the acceptance fee explicitly
# ---------------------------------------------------------------------------
Apply-Edit -Name 'acceptance-fee' `
    -Anchor  'onOpenPrintModal(''PAYMENT_RECEIPT'', res.transaction);' `
    -Replacement @'
/* PATCH-FEEITEM:acceptance-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.transaction,
            feeName: 'Admission Acceptance Fee',
            feeCode: 'ACCEPTANCE_FEE',
          });
'@

# ---------------------------------------------------------------------------
# EDIT 3: handlePayInvoice - derive fee name from the invoice title
# (two occurrences: handlePayInvoice itself + the invoice-card Pay Invoice path
#  share the same `onOpenPrintModal('PAYMENT_RECEIPT', res.transaction)` line,
#  so the Edit-2 replacement above covers BOTH because `.Replace` replaces all
#  occurrences. We only need to enrich the invoice-path call separately.)
# ---------------------------------------------------------------------------
# The invoice-path call is the one AFTER `await loadStudentData();` in
# handlePayInvoice. Since our Edit-2 already replaced every occurrence of
# `onOpenPrintModal('PAYMENT_RECEIPT', res.transaction);`, we now do a
# second pass to inject the invoice title only where the surrounding
# context is `handlePayInvoice`. We detect it via a unique nearby token.
$invoiceAnchor = @'
        await loadStudentData();
        if (openReceipt) {
/* PATCH-FEEITEM:acceptance-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.transaction,
            feeName: 'Admission Acceptance Fee',
            feeCode: 'ACCEPTANCE_FEE',
          });
        }
'@
$invoiceReplacement = @'
        await loadStudentData();
        if (openReceipt) {
          const invoiceForReceipt = invoices.find((inv) => inv.id === invoiceId);
/* PATCH-FEEITEM:invoice-fee */
          onOpenPrintModal('PAYMENT_RECEIPT', {
            ...res.transaction,
            feeName: invoiceForReceipt?.title || 'Document / Invoice Payment',
            feeCode: invoiceForReceipt?.invoiceNumber || invoiceId,
          });
        }
'@
if ($content -match [regex]::Escape('/* PATCH-FEEITEM:invoice-fee */')) {
    Write-Host "  SKIP  [invoice-fee] already applied" -ForegroundColor DarkYellow
} elseif ($content -match [regex]::Escape($invoiceAnchor)) {
    $content = $content.Replace($invoiceAnchor, $invoiceReplacement)
    $applied += 'invoice-fee'
    Write-Host "  OK    [invoice-fee]" -ForegroundColor Green
} else {
    Write-Host "  WARN  [invoice-fee] context anchor not found; skipping" -ForegroundColor Yellow
}

# ---------------------------------------------------------------------------
# EDIT 4: handlePayConsolidated - attach per-item feeItems array
# ---------------------------------------------------------------------------
Apply-Edit -Name 'consolidated' `
    -Anchor  @'
            providerReference: res.payments.map((p: any) => p.reference).join(', '),
            feeTitle: `Consolidated Settlement (${res.paidItemCount} items)`,
            student,
          });
'@ `
    -Replacement @'
            providerReference: res.payments.map((p: any) => p.reference).join(', '),
            feeTitle: `Consolidated Settlement (${res.paidItemCount} items)`,
            feeName: `Consolidated Settlement (${res.paidItemCount} items)`,
            feeItems: (feeSummary?.outstandingItems || []).map((it) => ({
              feeCode: it.id,
              feeName: it.title,
              description: `${it.category} · ${it.session} · ${it.level}`,
              amount: Number(it.balanceRemaining || 0),
            })),
            student,
          });
'@

# ---------------------------------------------------------------------------
# EDIT 5: payment-history Receipt button - forward tx.feeTitle
# ---------------------------------------------------------------------------
Apply-Edit -Name 'history-receipt' `
    -Anchor  'onClick={() => onOpenPrintModal(''PAYMENT_RECEIPT'', { ...tx, student })}' `
    -Replacement @'
onClick={() => onOpenPrintModal('PAYMENT_RECEIPT', {
                              ...tx,
                              feeName: tx.feeTitle || 'Bursary Fee Settlement',
                              student,
                            })}
'@

# ---------------------------------------------------------------------------
# EDIT 6: legacy paid-invoice Print Receipt button - forward inv.title
# ---------------------------------------------------------------------------
Apply-Edit -Name 'legacy-invoice-receipt' `
    -Anchor  @'
                              providerReference: inv.invoiceNumber,
                              student,
                            })
'@ `
    -Replacement @'
                              providerReference: inv.invoiceNumber,
                              feeName: inv.title || 'Invoice Payment',
                              feeCode: inv.invoiceNumber,
                              student,
                            })
'@

# ---------------------------------------------------------------------------
# Write back
# ---------------------------------------------------------------------------
if ($content -eq $original) {
    Write-Host "No changes were made." -ForegroundColor Yellow
    return
}

$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $content, $utf8NoBom)

Write-Host ""
Write-Host "Patched: $file" -ForegroundColor Green
Write-Host ("Edits applied: " + ($applied -join ', ')) -ForegroundColor Green