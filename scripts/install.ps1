[CmdletBinding()]
param(
    [string]$TargetDir = (Join-Path $env:USERPROFILE ".gemini\config\plugins\local-codex"),
    [string]$DataDir = (Join-Path $env:USERPROFILE ".gemini\antigravity\plugin_data\local-codex"),
    [switch]$SkipVenv
)

$ErrorActionPreference = "Stop"

function Write-Utf8NoBom {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Content
    )
    $parent = Split-Path -Parent $Path
    if ($parent -and -not (Test-Path $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    [System.IO.File]::WriteAllText($Path, $Content, $utf8NoBom)
}

function Resolve-Exe {
    param([Parameter(Mandatory = $true)][string[]]$Names)
    foreach ($name in $Names) {
        $cmd = Get-Command $name -ErrorAction SilentlyContinue
        if ($cmd -and $cmd.Source -and (Test-Path $cmd.Source)) {
            return $cmd.Source
        }
    }
    return $null
}

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$TargetDir = [System.IO.Path]::GetFullPath($TargetDir)
$DataDir = [System.IO.Path]::GetFullPath($DataDir)

Write-Host "[antigravity-codex-workbench] Source : $RepoRoot"
Write-Host "[antigravity-codex-workbench] Target : $TargetDir"
Write-Host "[antigravity-codex-workbench] Data   : $DataDir"

$NodeExe = Resolve-Exe @("node.exe", "node")
if (-not $NodeExe) {
    throw "Node.js 20+ is required on PATH. Please install Node.js and retry."
}

$BasePython = Resolve-Exe @("python.exe", "python", "py.exe")
if (-not $BasePython) {
    throw "Python 3.10+ is required on PATH. Please install Python and retry."
}

# 1. Copy runtime plugin files into $TargetDir
if (-not (Test-Path $TargetDir)) {
    New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null
}

$CopyItems = @(
    "plugin.json",
    "hooks.json",
    "mcp_config.json",
    "README.md",
    "LICENSE",
    "THIRD-PARTY-NOTICES.md",
    "requirements.txt",
    "agents",
    "assets",
    "hooks",
    "mcp",
    "rules",
    "server",
    "sidecars",
    "skills",
    "upstream"
)

foreach ($item in $CopyItems) {
    $srcPath = Join-Path $RepoRoot $item
    if (-not (Test-Path $srcPath)) {
        continue
    }
    $dstPath = Join-Path $TargetDir $item
    if (Test-Path $dstPath) {
        Remove-Item -Path $dstPath -Recurse -Force
    }
    Copy-Item -Path $srcPath -Destination $dstPath -Recurse -Force
}

# 2. Provision isolated Python runtime (preserving existing user data/settings)
if (-not (Test-Path $DataDir)) {
    New-Item -ItemType Directory -Path $DataDir -Force | Out-Null
}

$VenvDir = Join-Path $DataDir "runtime-2.4.1"
$VenvPython = Join-Path $VenvDir "Scripts\python.exe"
$RuntimePython = $BasePython

if (-not $SkipVenv) {
    if (-not (Test-Path $VenvPython)) {
        Write-Host "[antigravity-codex-workbench] Creating isolated Python runtime at $VenvDir ..."
        & $BasePython -m venv $VenvDir
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to create Python virtual environment at $VenvDir"
        }
    }
    $ReqFile = Join-Path $RepoRoot "requirements.txt"
    Write-Host "[antigravity-codex-workbench] Installing Python dependencies (mcp>=1.9.0) ..."
    & $VenvPython -m pip install --upgrade --quiet -r $ReqFile
    if ($LASTEXITCODE -ne 0) {
        throw "Failed to install Python dependencies from $ReqFile"
    }
    $RuntimePython = $VenvPython
} elseif (Test-Path $VenvPython) {
    $RuntimePython = $VenvPython
}

# 3. Render resolved host paths for hooks.json, mcp_config.json, and sidecar.json
$HooksObj = @{
    "codex-state-injector" = @{
        "PreInvocation" = @(
            @{
                "type"    = "command"
                "command" = "`"$RuntimePython`" -I -X utf8 `"$(Join-Path $TargetDir 'hooks\inject_codex_state.py')`""
                "timeout" = 5
            }
        )
    }
}
Write-Utf8NoBom -Path (Join-Path $TargetDir "hooks.json") -Content (($HooksObj | ConvertTo-Json -Depth 6) + "`n")

$McpObj = @{
    "mcpServers" = @{
        "bridge" = @{
            "command" = $NodeExe
            "args"    = @((Join-Path $TargetDir "server\codex-mcp-server.mjs"))
            "cwd"     = (Join-Path $TargetDir "server")
        }
        "codex-panel" = @{
            "command" = $RuntimePython
            "args"    = @(
                "-I",
                (Join-Path $TargetDir "server\codex_mcp_app.py"),
                "--data-dir",
                '${PLUGIN_DATA}'
            )
            "cwd"     = (Join-Path $TargetDir "server")
        }
        "codex-subagent" = @{
            "command" = $NodeExe
            "args"    = @((Join-Path $TargetDir "mcp\launch.mjs"))
            "cwd"     = $TargetDir
        }
    }
}
Write-Utf8NoBom -Path (Join-Path $TargetDir "mcp_config.json") -Content (($McpObj | ConvertTo-Json -Depth 6) + "`n")

$SidecarTemplatePath = Join-Path $RepoRoot "sidecars\codex_capsule\sidecar.json"
$SidecarTemplate = [System.IO.File]::ReadAllText($SidecarTemplatePath, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
$SidecarObj = @{
    "command"        = $NodeExe
    "args"           = @((Join-Path $TargetDir "sidecars\codex_capsule\server.mjs"))
    "description"    = $SidecarTemplate.description
    "display_name"   = $SidecarTemplate.display_name
    "has_web_ui"     = [bool]$SidecarTemplate.has_web_ui
    "restart_policy" = $SidecarTemplate.restart_policy
}
Write-Utf8NoBom -Path (Join-Path $TargetDir "sidecars\codex_capsule\sidecar.json") -Content (($SidecarObj | ConvertTo-Json -Depth 6) + "`n")

Write-Host ""
Write-Host "[antigravity-codex-workbench] Installation complete!" -ForegroundColor Green
Write-Host "  Plugin Dir : $TargetDir"
Write-Host "  Node.js    : $NodeExe"
Write-Host "  Python     : $RuntimePython"
Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Ensure OpenAI Codex CLI is signed in: codex login status"
Write-Host "  2. Restart Antigravity and enable 'local-codex' (Gemini x Codex Workbench) in Plugins."
