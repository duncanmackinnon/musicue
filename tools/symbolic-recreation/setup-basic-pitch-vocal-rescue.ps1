param(
    [string]$EnvironmentPath = ""
)

$ErrorActionPreference = "Stop"
$toolRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent (Split-Path -Parent $toolRoot)
$resolvedEnvironment = if ($EnvironmentPath.Trim()) {
    [System.IO.Path]::GetFullPath((Join-Path $projectRoot $EnvironmentPath))
} else {
    Join-Path $toolRoot ".venv-basic-pitch"
}
$pythonPath = Join-Path $resolvedEnvironment "Scripts\python.exe"
$wheelName = "basic_pitch-0.4.0-py2.py3-none-any.whl"
$wheelUri = "https://files.pythonhosted.org/packages/99/0e/3a36d22562daeb0ae3c78ac78da3f8dba96543c5576ed57d4acb8ddbab5b/basic_pitch-0.4.0-py2.py3-none-any.whl"
$wheelBytes = 758279
$wheelSha256 = "738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0"
$modelRelativePath = "basic_pitch\saved_models\icassp_2022\nmp.onnx"
$modelBytes = 230444
$modelSha256 = "2c3c1d144bfa61ad236e92e169c13535c880469a12a047d4e73451f2c059a0ec"

function Assert-FileHash {
    param(
        [string]$LiteralPath,
        [long]$ExpectedBytes,
        [string]$ExpectedSha256
    )
    $file = Get-Item -LiteralPath $LiteralPath -ErrorAction Stop
    if (-not $file.PSIsContainer -and $file.Length -eq $ExpectedBytes) {
        $actual = (Get-FileHash -Algorithm SHA256 -LiteralPath $LiteralPath).Hash.ToLowerInvariant()
        if ($actual -eq $ExpectedSha256) { return }
    }
    throw "Pinned file verification failed: $LiteralPath"
}

if (-not (Test-Path -LiteralPath $pythonPath -PathType Leaf)) {
    uv venv --python 3.10 $resolvedEnvironment
    if ($LASTEXITCODE -ne 0) { throw "Could not create the isolated Basic Pitch environment." }
}
$pythonMajorMinor = (& $pythonPath -I -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
if ($LASTEXITCODE -ne 0 -or $pythonMajorMinor -ne "3.10") {
    throw "Basic Pitch rescue requires an isolated Python 3.10 environment."
}

$downloadRoot = Join-Path $resolvedEnvironment ".pinned-downloads"
New-Item -ItemType Directory -Force -Path $downloadRoot | Out-Null
$wheelPath = Join-Path $downloadRoot $wheelName
if (Test-Path -LiteralPath $wheelPath -PathType Leaf) {
    Assert-FileHash -LiteralPath $wheelPath -ExpectedBytes $wheelBytes -ExpectedSha256 $wheelSha256
} else {
    $temporaryPath = Join-Path $downloadRoot (".basic-pitch-" + [guid]::NewGuid().ToString("N") + ".download")
    try {
        Invoke-WebRequest -Uri $wheelUri -OutFile $temporaryPath
        Assert-FileHash -LiteralPath $temporaryPath -ExpectedBytes $wheelBytes -ExpectedSha256 $wheelSha256
        Move-Item -LiteralPath $temporaryPath -Destination $wheelPath
    } finally {
        if (Test-Path -LiteralPath $temporaryPath -PathType Leaf) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

uv pip install --no-cache --python $pythonPath `
    $wheelPath `
    "onnxruntime==1.19.2" `
    "numpy==1.26.4" `
    "librosa==0.10.2.post1" `
    "pretty-midi==0.2.10" `
    "resampy==0.4.2" `
    "scipy==1.13.1" `
    "scikit-learn==1.5.1" `
    "setuptools==68.2.2" `
    "soundfile==0.12.1"
if ($LASTEXITCODE -ne 0) { throw "Could not install the pinned Basic Pitch CPU environment." }

$siteRoot = (& $pythonPath -I -c "import importlib.metadata,pathlib; print(pathlib.Path(importlib.metadata.distribution('basic-pitch').locate_file('')).resolve())").Trim()
if ($LASTEXITCODE -ne 0 -or -not $siteRoot) { throw "Could not locate the installed Basic Pitch distribution." }
$modelPath = Join-Path $siteRoot $modelRelativePath
Assert-FileHash -LiteralPath $modelPath -ExpectedBytes $modelBytes -ExpectedSha256 $modelSha256

$versionReport = (& $pythonPath -I -c "import importlib.metadata,json,onnxruntime; names=['basic-pitch','onnxruntime','numpy','librosa','pretty-midi']; print(json.dumps({n:importlib.metadata.version(n) for n in names},sort_keys=True)); print(json.dumps(onnxruntime.get_available_providers()))")
if ($LASTEXITCODE -ne 0) { throw "Could not verify the Basic Pitch runtime." }
$reportLines = @($versionReport -split "`r?`n" | Where-Object { $_.Trim() })
if ($reportLines.Count -ne 2) { throw "Basic Pitch runtime returned an invalid verification report." }
$versions = $reportLines[0] | ConvertFrom-Json
if ($versions.'basic-pitch' -ne "0.4.0" -or $versions.onnxruntime -ne "1.19.2" -or $versions.numpy -ne "1.26.4" -or $versions.librosa -ne "0.10.2.post1" -or $versions.'pretty-midi' -ne "0.2.10") {
    throw "Basic Pitch runtime versions do not match the pinned setup."
}
$providers = @($reportLines[1] | ConvertFrom-Json)
$unexpectedProviders = @($providers | Where-Object { $_ -notin @("AzureExecutionProvider", "CPUExecutionProvider") })
if ($providers -notcontains "CPUExecutionProvider" -or $unexpectedProviders.Count -ne 0) {
    throw "Basic Pitch rescue requires the standard ONNX Runtime CPU package without a GPU execution provider."
}

Write-Output "Pinned Spotify Basic Pitch vocal rescue is ready."
Write-Output "Python executable: $pythonPath"
Write-Output "Set MUSICUE_BASIC_PITCH_RESCUE_PYTHON=$pythonPath or pass --vocal-rescue-python `"$pythonPath`"."
