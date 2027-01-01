[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\local-codex"),
    [string]$DataDir = (Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\local-codex"),
    [switch]$PurgeData
)

$ErrorActionPreference = "Stop"

$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)
$DataDir = [System.IO.Path]::GetFullPath($DataDir)

if (Test-Path $TargetDir) {
    Remove-Item -Path $TargetDir -Recurse -Force
    Write-Host "[antigravity-codex-workbench] Removed plugin directory: $TargetDir"
} else {
    Write-Host "[antigravity-codex-workbench] Plugin directory not found: $TargetDir"
}

if ($PurgeData) {
    if (Test-Path $DataDir) {
        Remove-Item -Path $DataDir -Recurse -Force
        Write-Host "[antigravity-codex-workbench] Purged plugin data directory: $DataDir"
    } else {
        Write-Host "[antigravity-codex-workbench] Data directory not found: $DataDir"
    }
} else {
    Write-Host "[antigravity-codex-workbench] Preserved plugin data directory: $DataDir (use -PurgeData to remove)"
}

Write-Host "[antigravity-codex-workbench] Uninstall complete. Restart Antigravity to refresh plugin list."
