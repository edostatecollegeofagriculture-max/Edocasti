$ErrorActionPreference = "Stop"
$ProjectPath = "C:\Users\EDSG-JOOPSA\Documents\Apps\ecastintdmon"

Set-Location $ProjectPath

Write-Host "Installing frontend dependencies..." -ForegroundColor Yellow
npm install

if ($LASTEXITCODE -ne 0) {
    Write-Host "Frontend installation failed!" -ForegroundColor Red
    exit
}

Write-Host "Installing Python dependencies..." -ForegroundColor Yellow
python -m pip install -r requirements.txt

if ($LASTEXITCODE -ne 0) {
    Write-Host "Python installation failed!" -ForegroundColor Red
    exit
}

Write-Host "Starting backend..." -ForegroundColor Green

Start-Process powershell.exe -ArgumentList @(
    "-NoExit",
    "-Command",
    "Set-Location '$ProjectPath'; python app.py"
)

Start-Process "http://localhost:3000"

Write-Host "Starting frontend..." -ForegroundColor Green
npm run dev -- --host 0.0.0.0 --port 3000
