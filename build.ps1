param(
  [ValidateSet("menu", "dev", "check", "release")]
  [string]$Mode = "menu"
)

Set-Location $PSScriptRoot

function Invoke-Dev {
  npm run tauri dev
}

function Invoke-Check {
  Push-Location "$PSScriptRoot\src-tauri"
  cargo clippy --all-targets -- -D warnings; if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
  cargo test --lib; if ($LASTEXITCODE -ne 0) { Pop-Location; exit $LASTEXITCODE }
  Pop-Location
  npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  npm test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

function Invoke-Release {
  Invoke-Check
  npm run tauri build
}

switch ($Mode) {
  "dev"     { Invoke-Dev }
  "check"   { Invoke-Check }
  "release" { Invoke-Release }
  default {
    Write-Host "=== CutCore Studio ===" -ForegroundColor Cyan
    Write-Host "1) Gelistirme (tauri dev)"
    Write-Host "2) Dogrulama (clippy + test + build)"
    Write-Host "3) Release (NSIS .exe)"
    $sel = Read-Host "Secim (1-3)"
    if ($sel -eq "1") { Invoke-Dev }
    elseif ($sel -eq "2") { Invoke-Check }
    elseif ($sel -eq "3") { Invoke-Release }
  }
}
