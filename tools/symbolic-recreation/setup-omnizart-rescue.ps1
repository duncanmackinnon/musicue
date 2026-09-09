param(
    [string]$EnvironmentPath = ""
)

$ErrorActionPreference = "Stop"
$toolRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent (Split-Path -Parent $toolRoot)
$resolvedProject = [System.IO.Path]::GetFullPath($projectRoot).TrimEnd('\')
$resolvedEnvironment = if ($EnvironmentPath.Trim()) {
    [System.IO.Path]::GetFullPath((Join-Path $projectRoot $EnvironmentPath))
} else {
    Join-Path $toolRoot ".venv-omnizart"
}
$resolvedEnvironment = [System.IO.Path]::GetFullPath($resolvedEnvironment).TrimEnd('\')
$projectPrefix = $resolvedProject + '\'
if (-not $resolvedEnvironment.StartsWith($projectPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "The Omnizart environment must stay inside the MusiCue project."
}
if ($resolvedEnvironment -eq $resolvedProject -or [System.IO.Path]::GetFileName($resolvedEnvironment) -in @("", ".", "..")) {
    throw "Refusing to use a broad directory as the Omnizart environment."
}

$pythonPath = Join-Path $resolvedEnvironment "Scripts\python.exe"
$commit = "bcd8cb44d4da66ce87df10b6abee5c35a8cc2886"
$repository = "https://github.com/Music-and-Culture-Technology-Lab/omnizart.git"
$sourceRoot = Join-Path $toolRoot "vendor\omnizart-$commit"
$installerPath = Join-Path $toolRoot "install_pinned_omnizart.py"
$weightsUri = "https://github.com/Music-and-Culture-Technology-Lab/omnizart/releases/download/checkpoints-20211001/drum_keras%40variables.data-00000-of-00001"
$weightsBytes = 31090686
$weightsSha256 = "9e5105215ec8bdee5ebba57c2eef8655a310de99da9f3169b3f857e2185ab464"
$staticFiles = @(
    @{ Path = "configurations.yaml"; Bytes = 4183; Sha256 = "2f7b0b0b7f41f324b8ac38e8cdd53df949a965f09d4ee1f7fb35bd9d76ae6755" },
    @{ Path = "saved_model.pb"; Bytes = 1829175; Sha256 = "6536f2fd67472cf8fcaea89888410eb6c09b4e3ac72664cb9fffe7441aa6559b" },
    @{ Path = "variables\variables.index"; Bytes = 5018; Sha256 = "dde6e23dd1a5d2452a8c62cc08ea3e73b8a482d7f285103870587cf0ac958600" }
)

# Every package is fixed because this legacy TensorFlow model is sensitive to
# NumPy/Keras drift. Madmom is installed separately after its build toolchain.
$runtimePackages = @(
    "absl-py==2.5.0",
    "astunparse==1.6.3",
    "attrs==26.1.0",
    "audioread==3.1.0",
    "certifi==2026.7.22",
    "cffi==2.1.1",
    "charset-normalizer==3.5.1",
    "click==8.1.7",
    "cloudpickle==3.1.2",
    "colorama==0.4.6",
    "cryptography==50.0.1",
    "Cython==0.29.36",
    "decorator==5.3.1",
    "flatbuffers==25.12.19",
    "future==1.0.0",
    "gast==0.4.0",
    "google-auth==2.57.1",
    "google-auth-oauthlib==0.4.6",
    "google-pasta==0.2.0",
    "grpcio==1.83.1",
    "h5py==3.8.0",
    "idna==3.19",
    "joblib==1.6.0",
    "jsonschema==4.17.3",
    "keras==2.10.0",
    "keras-preprocessing==1.1.2",
    "libclang==18.1.1",
    "librosa==0.9.2",
    "llvmlite==0.40.1",
    "markdown==3.10.3",
    "markupsafe==3.0.3",
    "mido==1.3.3",
    "mir-eval==0.7",
    "numba==0.57.1",
    "numpy==1.23.5",
    "oauthlib==3.3.1",
    "opt-einsum==3.4.0",
    "packaging==26.3",
    "pillow==9.5.0",
    "platformdirs==4.11.8",
    "pooch==1.9.0",
    "pretty-midi==0.2.10",
    "protobuf==3.19.6",
    "pyasn1==0.6.4",
    "pyasn1-modules==0.4.2",
    "pycparser==3.0",
    "pyrsistent==0.20.0",
    "pyyaml==6.0.1",
    "requests==2.34.2",
    "requests-oauthlib==2.0.0",
    "resampy==0.4.3",
    "scikit-learn==1.7.2",
    "scipy==1.10.1",
    "setuptools==68.2.2",
    "six==1.17.0",
    "soundfile==0.12.1",
    "tensorboard==2.10.1",
    "tensorboard-data-server==0.6.1",
    "tensorboard-plugin-wit==1.8.1",
    "tensorflow==2.10.1",
    "tensorflow-estimator==2.10.0",
    "tensorflow-io-gcs-filesystem==0.31.0",
    "termcolor==3.3.0",
    "threadpoolctl==3.6.0",
    "typing-extensions==4.16.0",
    "urllib3==1.26.18",
    "werkzeug==3.1.8",
    "wheel==0.41.3",
    "wrapt==2.4.0"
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

function Assert-LastExitCode {
    param([string]$Message)
    if ($LASTEXITCODE -ne 0) { throw $Message }
}

$installedPythonVersion = if (Test-Path -LiteralPath $pythonPath -PathType Leaf) {
    (& $pythonPath -I -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')").Trim()
} else {
    ""
}
if ($installedPythonVersion -ne "3.10") {
    uv venv --clear --python 3.10 $resolvedEnvironment
    Assert-LastExitCode "Could not create the isolated Python 3.10 Omnizart environment."
}

New-Item -ItemType Directory -Force -Path (Split-Path -Parent $sourceRoot) | Out-Null
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot ".git") -PathType Container)) {
    if (Test-Path -LiteralPath $sourceRoot) {
        throw "The pinned Omnizart checkout path exists but is not a Git checkout: $sourceRoot"
    }
    $temporarySource = Join-Path (Split-Path -Parent $sourceRoot) (".omnizart-source-" + [guid]::NewGuid().ToString("N"))
    try {
        git clone --filter=blob:none --no-checkout $repository $temporarySource
        Assert-LastExitCode "Could not clone the pinned Omnizart repository."
        git -C $temporarySource checkout --detach $commit
        Assert-LastExitCode "Could not check out pinned Omnizart commit $commit."
        Move-Item -LiteralPath $temporarySource -Destination $sourceRoot
    } finally {
        if (Test-Path -LiteralPath $temporarySource) {
            Remove-Item -LiteralPath $temporarySource -Recurse -Force
        }
    }
}
$checkedOutCommit = (git -C $sourceRoot rev-parse HEAD).Trim()
Assert-LastExitCode "Could not verify the pinned Omnizart checkout."
$trackedChanges = @(git -C $sourceRoot status --porcelain --untracked-files=no)
Assert-LastExitCode "Could not inspect the pinned Omnizart checkout."
if ($checkedOutCommit -ne $commit -or $trackedChanges.Count -ne 0) {
    throw "The Omnizart source checkout is not clean and bound to commit $commit."
}

# Omnizart's upstream setup.py installs build dependencies from inside its own
# isolated wheel build. Install the drum runtime explicitly, then copy only the
# independently verified source checkout with the small installer beside this script.
uv pip install --no-cache --python $pythonPath @runtimePackages
Assert-LastExitCode "Could not install the pinned Omnizart drum runtime."
uv pip install --no-cache --python $pythonPath --no-build-isolation "madmom==0.16.1"
Assert-LastExitCode "Could not build the pinned madmom beat detector."

$siteRoot = (& $pythonPath -I -c "import sysconfig; print(sysconfig.get_paths()['purelib'])").Trim()
Assert-LastExitCode "Could not locate the isolated environment's site-packages directory."
& $pythonPath -I $installerPath --source $sourceRoot --site-packages $siteRoot --commit $commit
Assert-LastExitCode "Could not install the verified Omnizart source checkout."

$packageRoot = Join-Path $siteRoot "omnizart"
$distributionRoot = Join-Path $siteRoot "omnizart-0.6.3.dist-info"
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

$verificationCode = @'
import collections
import collections.abc
import importlib.metadata as metadata
import json

if not hasattr(collections, "MutableSequence"):
    collections.MutableSequence = collections.abc.MutableSequence

import madmom
from omnizart.drum.app import DrumTranscription

names = ["omnizart", "tensorflow", "keras", "numpy", "scipy", "librosa", "madmom", "pretty-midi", "soundfile", "h5py"]
print(json.dumps({name: metadata.version(name) for name in names}, sort_keys=True))
distribution = metadata.distribution("omnizart")
print(json.loads(distribution.read_text("direct_url.json"))["vcs_info"]["commit_id"])
'@
$versionReport = @(& $pythonPath -I -c $verificationCode)
Assert-LastExitCode "Could not import the pinned Omnizart drum runtime."
if ($versionReport.Count -ne 2) { throw "Omnizart runtime returned an invalid verification report." }
$versions = $versionReport[0] | ConvertFrom-Json
$expectedVersions = [ordered]@{
    "omnizart" = "0.6.3"
    "tensorflow" = "2.10.1"
    "keras" = "2.10.0"
    "numpy" = "1.23.5"
    "scipy" = "1.10.1"
    "librosa" = "0.9.2"
    "madmom" = "0.16.1"
    "pretty-midi" = "0.2.10"
    "soundfile" = "0.12.1"
    "h5py" = "3.8.0"
}
foreach ($entry in $expectedVersions.GetEnumerator()) {
    if ($versions.($entry.Key) -ne $entry.Value) {
        throw "Omnizart runtime package $($entry.Key) is not pinned to $($entry.Value)."
    }
}
if ($versionReport[1].Trim() -ne $commit) {
    throw "Installed Omnizart package is not bound to the pinned Git commit."
}

Assert-FileHash -LiteralPath $weightsPath -ExpectedBytes $weightsBytes -ExpectedSha256 $weightsSha256
$receiptPath = Join-Path $distributionRoot "musicue_runtime.json"
$temporaryReceipt = "$receiptPath.$([guid]::NewGuid().ToString('N')).tmp"
$receipt = [ordered]@{
    schema_version = 1
    commit = $commit
    python = "3.10"
    packages = $expectedVersions
    model = [ordered]@{ bytes = $weightsBytes; sha256 = $weightsSha256 }
}
try {
    [System.IO.File]::WriteAllText($temporaryReceipt, (($receipt | ConvertTo-Json -Depth 5) + "`n"), [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $temporaryReceipt -Destination $receiptPath -Force
} finally {
    if (Test-Path -LiteralPath $temporaryReceipt -PathType Leaf) {
        Remove-Item -LiteralPath $temporaryReceipt -Force
    }
}

Write-Output "Pinned Omnizart percussion rescue is ready."
Write-Output "Python executable: $pythonPath"
Write-Output "Set MUSICUE_OMNIZART_RESCUE_PYTHON=$pythonPath or pass --percussion-rescue-python `"$pythonPath`"."
