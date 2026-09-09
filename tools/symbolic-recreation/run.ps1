[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$InputAudio,

    [Parameter(Mandatory = $true)]
    [string]$OutputDirectory,

    [ValidateSet("small", "medium", "large")]
    [string]$Model = "small",

    [string]$Device = "cuda"
)

$ErrorActionPreference = "Stop"

if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    throw "uv is required. Install it with: winget install --id=astral-sh.uv -e"
}

$toolDirectory = $PSScriptRoot
$previousDirectory = Get-Location

try {
    Set-Location -LiteralPath $toolDirectory
    $runnerArguments = @(
        "run",
        "--python", "3.12",
        "musicue-transcribe",
        $InputAudio,
        $OutputDirectory,
        "--model", $Model,
        "--device", $Device
    )
    & uv @runnerArguments
    if ($LASTEXITCODE -ne 0) {
        exit $LASTEXITCODE
    }
}
finally {
    Set-Location -LiteralPath $previousDirectory
}

