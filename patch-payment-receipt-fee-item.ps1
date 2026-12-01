<#
  patch-payment-receipt-fee-item.ps1
  Adds a "Fee Item / Payment Description" section to the
  Official Bursary Electronic Payment Receipt inside PrintSlipModal.tsx.
  Idempotent: re-running will not duplicate the section.
#>

$ErrorActionPreference = 'Stop'

$file = Join-Path $PSScriptRoot 'src\components\PrintSlipModal.tsx'

if (-not (Test-Path $file)) {
    throw "File not found: $file"
}

# Read as UTF-8 (file is plain ASCII, so no BOM issues)
$content = [System.IO.File]::ReadAllText($file, [System.Text.Encoding]::UTF8)

# Guard: if already patched, stop
if ($content -match 'data-fee-item-section') {
    Write-Host "Already patched. No changes made." -ForegroundColor Yellow
    return
}

# The unique anchor that exists ONLY inside the PAYMENT_RECEIPT branch
$anchor = '              <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-lg border border-slate-200">'

if ($content -notmatch [regex]::Escape($anchor)) {
    throw "Anchor not found. The file may have changed since review. Aborting."
}

# Build the new block.
# NOTE: This is inserted IMMEDIATELY BEFORE the channel/provider/date grid.
# It reads:
#   1. data.feeItems (array)                     -> itemised table + total
#   2. data.feeName | data.feeItem | data.description -> single-line fee label
#   3. fallback                                  -> "Unallocated payment – see Bursary"
$newBlock = @'
              {/* Fee Item / Payment Description (required for official receipt clarity) */}
              <div data-fee-item-section className="text-xs">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-900 mb-1">
                  Fee Item / Payment Description
                </div>
                {Array.isArray(data.feeItems) && data.feeItems.length > 0 ? (
                  <div className="border border-slate-200 rounded-lg overflow-hidden">
                    <table className="w-full text-left">
                      <thead className="bg-emerald-900 text-white uppercase text-[10px]">
                        <tr>
                          <th className="p-2">Fee Item</th>
                          <th className="p-2">Description</th>
                          <th className="p-2 text-right">Amount (₦)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200 tabular-nums">
                        {data.feeItems.map((item: any, idx: number) => (
                          <tr key={item.feeCode || item.id || idx} className={idx % 2 === 0 ? 'bg-white' : 'bg-slate-50'}>
                            <td className="p-2 font-semibold text-slate-900">{item.feeName || 'Unallocated payment – see Bursary'}</td>
                            <td className="p-2 text-slate-600">{item.description || '—'}</td>
                            <td className="p-2 text-right font-bold text-slate-900">
                              ₦{Number(item.amount || 0).toLocaleString('en-NG')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                      {data.feeItems.length > 1 && (
                        <tfoot>
                          <tr className="bg-emerald-50 border-t-2 border-emerald-800">
                            <td className="p-2 font-bold text-emerald-900" colSpan={2}>Total</td>
                            <td className="p-2 text-right font-black text-emerald-900 tabular-nums">
                              ₦{Number(
                                data.feeItems.reduce((sum: number, it: any) => sum + Number(it.amount || 0), 0)
                              ).toLocaleString('en-NG')}
                            </td>
                          </tr>
                        </tfoot>
                      )}
                    </table>
                  </div>
                ) : (
                  <div className="border border-slate-200 rounded-lg bg-slate-50 px-3 py-2 flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-slate-900">
                        {data.feeName || data.feeItem || data.description || 'Unallocated payment – see Bursary'}
                      </div>
                      {data.feeCode && (
                        <div className="text-[10px] font-mono text-slate-500 mt-0.5">Code: {data.feeCode}</div>
                      )}
                    </div>
                    <div className="text-right">
                      <div className="text-[10px] uppercase text-slate-500">Amount</div>
                      <div className="font-black text-slate-900 tabular-nums">
                        ₦{Number(data.amount || 0).toLocaleString('en-NG')}
                      </div>
                    </div>
                  </div>
                )}
              </div>

'@

# Insert the block immediately before the anchor line.
$patched = $content.Replace($anchor, $newBlock + $anchor)

if ($patched -eq $content) {
    throw "Replacement did not apply (anchor may be non-unique). Aborting; file untouched."
}

# Write back as UTF-8 without BOM
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($file, $patched, $utf8NoBom)

Write-Host "Patched: $file" -ForegroundColor Green
Write-Host "Added 'Fee Item / Payment Description' section to PAYMENT_RECEIPT." -ForegroundColor Green