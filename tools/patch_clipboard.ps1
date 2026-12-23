$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $PSScriptRoot
$jsScript = Join-Path $scriptDir 'fix_happ_json.js'

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host "[ERROR] Node.js не найден в системе! Установите Node.js 18+." -ForegroundColor Red
    Read-Host "Нажмите Enter для закрытия"
    exit 1
}

$raw = Get-Clipboard -Raw
if ([string]::IsNullOrWhiteSpace($raw)) {
    Write-Host "[ERROR] Буфер обмена пуст. Сначала скопируйте JSON профиля в Happ (Ctrl+A, Ctrl+C)." -ForegroundColor Yellow
    Read-Host "Нажмите Enter для закрытия"
    exit 1
}

$tmpIn = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "happ_in_$([guid]::NewGuid().ToString('N')).json")
$tmpOut = [System.IO.Path]::Combine([System.IO.Path]::GetTempPath(), "happ_out_$([guid]::NewGuid().ToString('N')).json")

try {
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($tmpIn, $raw, $utf8NoBom)

    Write-Host "============================================================"
    Write-Host "  Патч Happ / Xray JSON из буфера обмена"
    Write-Host "============================================================"
    Write-Host ""

    & node $jsScript $tmpIn --out $tmpOut
    if ($LASTEXITCODE -ne 0) {
        Write-Host ""
        Write-Host "[ERROR] Не удалось пропатчить JSON из буфера обмена." -ForegroundColor Red
        Read-Host "Нажмите Enter для закрытия"
        exit $LASTEXITCODE
    }

    $fixed = [System.IO.File]::ReadAllText($tmpOut, $utf8NoBom)
    Set-Clipboard -Value $fixed

    Write-Host ""
    Write-Host "[OK] Готовый JSON скопирован обратно в буфер обмена!" -ForegroundColor Green
    Write-Host "     Вернитесь в Happ, выделите всё в поле JSON (Ctrl+A) и вставьте (Ctrl+V)." -ForegroundColor Cyan
}
finally {
    if (Test-Path $tmpIn) { Remove-Item $tmpIn -Force -ErrorAction SilentlyContinue }
    if (Test-Path $tmpOut) { Remove-Item $tmpOut -Force -ErrorAction SilentlyContinue }
}

Write-Host ""
Read-Host "Нажмите Enter для закрытия"
