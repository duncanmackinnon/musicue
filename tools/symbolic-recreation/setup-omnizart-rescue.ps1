param(
    [string]$EnvironmentPath = ""
)

$ErrorActionPreference = "Stop"
$toolRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent (Split-Path -Parent $toolRoot)
$resolvedEnvironment = if ($EnvironmentPath.Trim()) {
    [System.IO.Path]::GetFullPath((Join-Path $projectRoot $EnvironmentPath))
} else {
    Join-Path $toolRoot ".venv-omnizart"
}
$pythonPath = Join-Path $resolvedEnvironment "Scripts\python.exe"
$commit = "bcd8cb44d4da66ce87df10b6abee5c35a8cc2886"
$package = "omnizart @ git+https://github.com/Music-and-Culture-Technology-Lab/omnizart.git@$commit"
$weightsUri = "https://github.com/Music-and-Culture-Technology-Lab/omnizart/releases/download/checkpoints-20211001/drum_keras%40variables.data-00000-of-00001"
$weightsBytes = 31090686
$weightsSha256 = "9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464"
$staticFiles = @(
    @{ Path = "configurations.yaml"; Bytes = 4183; Sha256 = "2f7b0b0b7f41f324b8ac38e8cdd53df949a965f09d4ee1f7fb35bd9d76ae6755" },
    @{ Path = "saved_model.pb"; Bytes = 1829175; Sha256 = "6536f2fd67472cf8fcaea89888410eb6c09b4e3ac72664cb9fffe7441aa6559b" },
    @{ Path = "variables\variables.index"; Bytes = 5018; Sha256 = "dde6e23dd1a5d2452a8c62cc08ea3e73b8a482d7f285103870587cf0ac958600" }
)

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
    uv venv --python 3.12 $resolvedEnvironment
    if ($LASTEXITCODE -ne 0) { throw "Could not create the isolated Omnizart environment." }
}

uv pip install --python $pythonPath $package
if ($LASTEXITCODE -ne 0) { throw "Could not install pinned Omnizart commit $commit." }

$packageRoot = (& $pythonPath -I -c "import pathlib, omnizart; print(pathlib.Path(omnizart.__file__).resolve().parent)").Trim()
if ($LASTEXITCODE -ne 0 -or -not $packageRoot) { throw "Could not locate the installed Omnizart package." }
$modelRoot = Join-Path $packageRoot "checkpoints\drum\drum_keras"
foreach ($expected in $staticFiles) {
    Assert-FileHash -LiteralPath (Join-Path $modelRoot $expected.Path) -ExpectedBytes $expected.Bytes -ExpectedSha256 $expected.Sha256
}

$variablesRoot = Join-Path $modelRoot "variables"
New-Item -ItemType Directory -Force -Path $variablesRoot | Out-Null
$weightsPath = Join-Path $variablesRoot "variables.data-00000-of-00001"
if (Test-Path -LiteralPath $weightsPath -PathType Leaf) {
    Assert-FileHash -LiteralPath $weightsPath -ExpectedBytes $weightsBytes -ExpectedSha256 $weightsSha256
} else {
    $temporaryPath = Join-Path $variablesRoot (".drum-weights-" + [guid]::NewGuid().ToString("N") + ".download")
    try {
        Invoke-WebRequest -Uri $weightsUri -OutFile $temporaryPath
        Assert-FileHash -LiteralPath $temporaryPath -ExpectedBytes $weightsBytes -ExpectedSha256 $weightsSha256
        Move-Item -LiteralPath $temporaryPath -Destination $weightsPath
    } finally {
        if (Test-Path -LiteralPath $temporaryPath -PathType Leaf) {
            Remove-Item -LiteralPath $temporaryPath -Force
        }
    }
}

$directCommit = (& $pythonPath -I -c "import importlib.metadata,json; d=importlib.metadata.distribution('omnizart'); print(json.loads(d.read_text('direct_url.json'))['vcs_info']['commit_id'])").Trim()
if ($LASTEXITCODE -ne 0 -or $directCommit -ne $commit) {
    throw "Installed Omnizart package is not bound to the pinned Git commit."
}

Assert-FileHash -LiteralPath $weightsPath -ExpectedBytes $weightsBytes -ExpectedSha256 $weightsSha256
Write-Output "Pinned Omnizart percussion rescue is ready."
Write-Output "Python executable: $pythonPath"
Write-Output "Set MUSICUE_OMNIZART_RESCUE_PYTHON=$pythonPath or pass --percussion-rescue-python `"$pythonPath`"."
