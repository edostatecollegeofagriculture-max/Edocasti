$Root = "C:\Users\EDSG-JOOPSA\Documents\Apps\ecastintdmon_staging"

Write-Host "=================================================="
Write-Host " EDOCASTI CMS-CONTROL AUDIT (READ-ONLY)"
Write-Host "=================================================="

Write-Host "`n=== 1. BACKEND RUNTIME FALLBACKS ==="
Get-ChildItem "$Root\server" -Recurse -File -Include *.ts,*.js |
    Where-Object { $_.FullName -notmatch '\\(node_modules|dist|build)\\' } |
    Select-String -Pattern 'settings\?\.[A-Za-z0-9_]+.*(\|\||\?\?)|settings\.[A-Za-z0-9_]+.*(\|\||\?\?)' -Context 1,1 |
    Select-Object -First 80 Path, LineNumber, Line |
    Format-Table -AutoSize -Wrap

Write-Host "`n=== 2. HARDCODED INSTITUTIONAL VALUES ==="
$patterns = @(
    '202[0-9]/202[0-9]',
    '15000',
    '7500',
    '10000',
    '1229030737',
    'caMaxMarks\s*[:=]\s*40',
    'examMaxMarks\s*[:=]\s*60',
    'minJambScore\s*[:=]\s*100'
)
foreach ($p in $patterns) {
    Write-Host "`n--- Pattern: $p ---"
    Get-ChildItem "$Root\server" -Recurse -File -Include *.ts,*.js |
        Where-Object { $_.FullName -notmatch '\\(node_modules|dist|build)\\' } |
        Select-String -Pattern $p -SimpleMatch:$false |
        Select-Object -First 15 Path, LineNumber, Line |
        Format-Table -AutoSize -Wrap
}

Write-Host "`n=== 3. CMS & ADMIN ROUTES ==="
Select-String -Path "$Root\server\routes\api.ts" `
    -Pattern 'apiRouter\.(get|put|post|patch)\(''/(settings|cms|page-content)|settings\s*=\s*' `
    -Context 1,2 |
    Select-Object -First 40 Path, LineNumber, Line |
    Format-Table -AutoSize -Wrap

Write-Host "`n=== 4. CLIENT-SIDE ADMIN UI (Settings & CMS) ==="
Get-ChildItem "$Root\src" -Recurse -File -Include *.tsx,*.ts |
    Where-Object { $_.FullName -notmatch '\\(node_modules|dist|build)\\' } |
    Select-String -Pattern 'acceptanceFee|ndApplicationFee|currentSession|minJambScore|caMaxMarks|bankAccountNumber|admissionLetterTemplate' |
    Select-Object -First 60 Path, LineNumber, Line |
    Format-Table -AutoSize -Wrap

Write-Host "`n=== 5. SETTINGS DATA MODEL & DEFAULTS ==="
Select-String -Path "$Root\server\db.ts" `
    -Pattern 'settingsDefaults|acceptanceFee|currentSession|caMaxMarks|examMaxMarks' `
    -Context 2,2 |
    Select-Object -First 60 Path, LineNumber, Line |
    Format-Table -AutoSize -Wrap

Write-Host "`n=================================================="
Write-Host " AUDIT COMPLETE"
Write-Host "=================================================="
