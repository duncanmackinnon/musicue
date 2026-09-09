[CmdletBinding()]
param()

$ErrorActionPreference = "Stop"

$FluidSynthVersion = "2.6.0"
$FluidSynthUrl = "https://github.com/FluidSynth/fluidsynth/releases/download/v2.6.0/fluidsynth-v2.6.0-win10-x64-cpp11.zip"
$FluidSynthArchiveSha256 = "817262deacaa748edb3af6731dffe1766b00146790becfccc949a9f701e76681"
$SoundFontUrl = "https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2"
$SoundFontSha256 = "ee51d2c4b1525e70f19a45909c4fd7a2e26d91d115fa89dbf5a6bc413d8b9bf3"

$ToolDirectory = [System.IO.Path]::GetFullPath($PSScriptRoot)
$VendorDirectory = Join-Path $ToolDirectory "vendor"
$FluidSynthDirectory = Join-Path $VendorDirectory "fluidsynth-$FluidSynthVersion"
$SoundFontDirectory = Join-Path $VendorDirectory "soundfonts"
$SoundFontPath = Join-Path $SoundFontDirectory "MuseScore_General.sf2"
$InstallReceiptPath = Join-Path $VendorDirectory "renderer-install-receipt.json"

function Get-LowerSha256 {
    param([Parameter(Mandatory = $true)][string]$Path)
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
}

function Assert-Hash {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Expected,
        [Parameter(Mandatory = $true)][string]$Label
    )
    $Actual = Get-LowerSha256 -Path $Path
    if ($Actual -ne $Expected) {
        throw "$Label checksum mismatch. Expected $Expected, found $Actual. The file was not installed."
    }
}

function Get-VerifiedFile {
    param(
        [Parameter(Mandatory = $true)][string]$Uri,
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$ExpectedSha256,
        [Parameter(Mandatory = $true)][string]$Label
    )
    Write-Host "Downloading $Label..."
    $Curl = Get-Command curl.exe -ErrorAction SilentlyContinue
    if ($null -eq $Curl) {
        throw "curl.exe is required for bounded, streaming renderer downloads."
    }
    & $Curl.Source --fail --location --silent --show-error --output $Path $Uri
    if ($LASTEXITCODE -ne 0) {
        throw "Downloading $Label failed with curl exit code $LASTEXITCODE."
    }
    Assert-Hash -Path $Path -Expected $ExpectedSha256 -Label $Label
}

New-Item -ItemType Directory -Path $VendorDirectory -Force | Out-Null
$StagingDirectory = Join-Path $VendorDirectory (".renderer-setup-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $StagingDirectory | Out-Null

try {
    $FluidSynthExe = Get-ChildItem -LiteralPath $FluidSynthDirectory -Filter "fluidsynth.exe" -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($null -eq $FluidSynthExe) {
        if (Test-Path -LiteralPath $FluidSynthDirectory) {
            throw "An incomplete FluidSynth directory already exists at $FluidSynthDirectory. Move it aside, then run this helper again."
        }
        $ArchivePath = Join-Path $StagingDirectory "fluidsynth.zip"
        $ExtractPath = Join-Path $StagingDirectory "fluidsynth-extracted"
        Get-VerifiedFile -Uri $FluidSynthUrl -Path $ArchivePath -ExpectedSha256 $FluidSynthArchiveSha256 -Label "FluidSynth $FluidSynthVersion x64"
        Expand-Archive -LiteralPath $ArchivePath -DestinationPath $ExtractPath
        $ExtractedExe = @(Get-ChildItem -LiteralPath $ExtractPath -Filter "fluidsynth.exe" -File -Recurse)
        if ($ExtractedExe.Count -ne 1 -or $ExtractedExe[0].Directory.Name -ne "bin") {
            throw "The verified FluidSynth archive has an unexpected directory layout."
        }
        $ExtractedRoot = $ExtractedExe[0].Directory.Parent.FullName
        Move-Item -LiteralPath $ExtractedRoot -Destination $FluidSynthDirectory
        $FluidSynthExe = Get-Item -LiteralPath (Join-Path $FluidSynthDirectory "bin\fluidsynth.exe")
    }

    $VersionOutput = (& $FluidSynthExe.FullName --version 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0 -or $VersionOutput -notmatch "2\.6\.0") {
        throw "The installed FluidSynth executable is not the pinned 2.6.0 build."
    }

    New-Item -ItemType Directory -Path $SoundFontDirectory -Force | Out-Null
    if (Test-Path -LiteralPath $SoundFontPath) {
        Assert-Hash -Path $SoundFontPath -Expected $SoundFontSha256 -Label "MuseScore General SoundFont"
    }
    else {
        $StagedSoundFont = Join-Path $StagingDirectory "MuseScore_General.sf2"
        Get-VerifiedFile -Uri $SoundFontUrl -Path $StagedSoundFont -ExpectedSha256 $SoundFontSha256 -Label "MuseScore General SoundFont"
        Move-Item -LiteralPath $StagedSoundFont -Destination $SoundFontPath
    }

    $Receipt = [ordered]@{
        schema_version = 1
        installed_at = [DateTimeOffset]::UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ")
        fluidsynth = [ordered]@{
            version = $FluidSynthVersion
            path = $FluidSynthExe.FullName
            archive_url = $FluidSynthUrl
            archive_sha256 = $FluidSynthArchiveSha256
            executable_sha256 = Get-LowerSha256 -Path $FluidSynthExe.FullName
        }
        soundfont = [ordered]@{
            name = "MuseScore_General.sf2"
            path = $SoundFontPath
            url = $SoundFontUrl
            sha256 = $SoundFontSha256
        }
    }
    $ReceiptJson = $Receipt | ConvertTo-Json -Depth 4
    [System.IO.File]::WriteAllText($InstallReceiptPath, $ReceiptJson + [Environment]::NewLine, [System.Text.UTF8Encoding]::new($false))
    Write-Host "Renderer dependencies are ready."
    Write-Host "FluidSynth: $($FluidSynthExe.FullName)"
    Write-Host "SoundFont: $SoundFontPath"
}
finally {
    $ResolvedVendor = [System.IO.Path]::GetFullPath($VendorDirectory).TrimEnd([System.IO.Path]::DirectorySeparatorChar) + [System.IO.Path]::DirectorySeparatorChar
    $ResolvedStaging = [System.IO.Path]::GetFullPath($StagingDirectory)
    if ($ResolvedStaging.StartsWith($ResolvedVendor, [System.StringComparison]::OrdinalIgnoreCase) -and (Test-Path -LiteralPath $ResolvedStaging)) {
        Remove-Item -LiteralPath $ResolvedStaging -Recurse -Force
    }
}
