[CmdletBinding(DefaultParameterSetName='Folder')]
param(
    [Parameter(Mandatory, ParameterSetName='Folder')][string]$HostPath,
    [Parameter(Mandatory, ParameterSetName='Volume')][string]$VolumeName,
    [string]$EnvFile,
    [switch]$CheckOnly,
    [switch]$DataReady
)
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (!(Test-Path -LiteralPath (Join-Path $root 'compose.production.yml'))) { $root = $PSScriptRoot }
. "$PSScriptRoot/storage-common.ps1"
$dockerCommand = Get-Command docker -ErrorAction SilentlyContinue
$docker = if ($dockerCommand) { $dockerCommand.Source } else { "$env:LOCALAPPDATA/Programs/DockerDesktop/resources/bin/docker.exe" }
if (!(Test-Path -LiteralPath $docker)) { throw 'Docker CLI not found.' }
if (!$EnvFile) { $EnvFile = Join-Path $root '.env.production' }
if (!(Test-Path -LiteralPath $EnvFile)) { throw 'Run the installer/setup first; deployment configuration is missing.' }
$EnvFile = (Resolve-Path -LiteralPath $EnvFile).Path
$composeArgs = @('compose','--project-directory',$root,'--env-file',$EnvFile,'-f',(Join-Path $root 'compose.production.yml'))
$model = Get-VmsStorageModel $docker $composeArgs

if ($PSCmdlet.ParameterSetName -eq 'Folder') {
    if (![IO.Path]::IsPathRooted($HostPath) -or !(Test-Path -LiteralPath $HostPath -PathType Container)) {
        throw 'Provide an existing absolute folder on this Docker server. Mount the disk/NAS first.'
    }
    $source = (Resolve-Path -LiteralPath $HostPath).Path.Replace('\','/')
    $kind = 'bind'
} else {
    if ($VolumeName -notmatch '^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,254}$') { throw 'Invalid Docker volume name.' }
    & $docker volume inspect $VolumeName --format '{{.Name}}' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Volume not found. Create the NFS/SMB/local volume on this server first.' }
    $source = $VolumeName
    $kind = 'volume'
}
if ($source -match '[,"\r\n]') { throw 'Storage paths containing commas, double quotes or line breaks are not supported.' }
if (!$CheckOnly) {
    if (!$DataReady) { throw 'First run -CheckOnly. Stop VMS, back up/copy existing storage, then use -DataReady to apply the new destination.' }
    $running = & $docker ps --filter "label=com.docker.compose.project=$($model.name)" --format '{{.ID}}'
    if ($LASTEXITCODE -ne 0) { throw 'Could not check running services.' }
    if ($running) { throw 'Stop this VMS deployment before changing storage. Recordings must not be written during a move.' }
}

$image = $model.services.'recording-api'.image
if (!$image) { throw 'Recording API image was not found in the deployment.' }
$mount = "type=$kind,source=$source,target=/app/storage"
if ($kind -eq 'volume') { $mount += ',volume-nocopy' }
$probe = @'
from pathlib import Path
import os, shutil, tempfile
root = Path('/app/storage/recordings')
try:
    root.mkdir(exist_ok=True)
    with tempfile.TemporaryFile(dir=root, prefix='.vms-storage-check-') as f:
        f.write(b'vms-storage-check'); f.flush(); os.fsync(f.fileno()); f.seek(0)
        assert f.read() == b'vms-storage-check'
    print('Storage write/read/delete check passed. Free GiB:', round(shutil.disk_usage(root).free / 1024**3, 2))
except (OSError, AssertionError):
    raise SystemExit('Storage check failed. Grant the recorder UID 10001 write access and verify the server mount.')
'@
& $docker run --rm --pull never --network none --read-only --memory 128m --pids-limit 32 --user 10001:10001 --mount $mount $image python -c $probe
if ($LASTEXITCODE -ne 0) { throw 'Storage connection test failed. Existing configuration preserved.' }
$configuration = @{kind=$kind; source=$source}
$overlay = New-VmsStorageOverlay $model $configuration
$temporary = Join-Path $root ('storage-check-' + [guid]::NewGuid().ToString('N') + '.json')
try {
    [IO.File]::WriteAllText($temporary, ($overlay | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
    & $docker @composeArgs -f $temporary --profile '*' config --quiet
    if ($LASTEXITCODE -ne 0) { throw 'Storage mapping failed Compose validation. Existing configuration preserved.' }
} finally { if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary } }
if ($CheckOnly) { Write-Host 'Connection verified. No storage configuration was changed.'; return }
$target = Join-Path $root 'storage.local.json'
if (Test-Path -LiteralPath $target) {
    Copy-Item -LiteralPath $target -Destination ($target + '.' + [guid]::NewGuid().ToString('N') + '.bak')
}
[IO.File]::WriteAllText($target, ($configuration | ConvertTo-Json), [Text.UTF8Encoding]::new($false))
Write-Host 'Storage connection saved. Start VMS with the same deployment options, then use Disk Storage > Test active storage and check old recordings.'
Write-Host 'No recordings, database rows, or credentials were moved or deleted.'
