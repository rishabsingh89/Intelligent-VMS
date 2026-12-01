param([Parameter(Mandatory)][string]$EnvFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
. "$root/scripts/storage-common.ps1"
$docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
if (!$docker) { $docker = "$env:LOCALAPPDATA/Programs/DockerDesktop/resources/bin/docker.exe" }
$base = @('compose','--project-directory',$root,'--env-file',(Resolve-Path $EnvFile).Path,'-f',"$root/compose.production.yml",'-f',"$root/compose.distributed-recorders.yml")
$model = Get-VmsStorageModel $docker $base
$scratch = Join-Path $root ('storage/test-runs/storage-compose-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $scratch -Force | Out-Null
foreach ($kind in @('bind','volume')) {
    $source = if ($kind -eq 'bind') { 'C:/VMS $Archive' } else { 'existing-vms-nas' }
    # Compose config escapes literal dollars for round-tripping its serialized model.
    $serializedSource = $source.Replace('$', '$$')
    $configuration = @{kind=$kind;source=$source}
    [IO.File]::WriteAllText("$scratch/storage.local.json", ($configuration | ConvertTo-Json))
    $arguments = @(Add-VmsStorageArguments $docker $base $scratch)
    $resolved = Get-VmsStorageModel $docker $arguments
    foreach ($name in @('recording-init','recording-api','rtsp-recorder','rtsp-recorder-2','storage-retention','ai-worker')) {
        $mounts = @($resolved.services.$name.volumes | Where-Object {$_.target -eq '/app/storage'})
        if ($mounts.Count -ne 1 -or $mounts[0].type -ne $kind) { throw "Storage mapping failed for $name / $kind" }
        if ($kind -eq 'bind' -and ($mounts[0].source -ne $serializedSource -or $mounts[0].bind.create_host_path -ne $false)) { throw 'Bind path changed or missing paths could be created.' }
        if ($kind -eq 'volume' -and $mounts[0].source -ne 'vms_external_recordings') { throw 'External volume not selected.' }
        if ($resolved.services.$name.environment.VMS_STORAGE_LABEL -ne $serializedSource) { throw 'Storage label interpolation corrupted.' }
    }
    if (!@($resolved.services.'ai-worker'.volumes | Where-Object {$_.target -eq '/home/aiworker/.cache/torch'}).Count) { throw 'AI cache mount was lost.' }
    if ($kind -eq 'volume' -and ($resolved.volumes.vms_external_recordings.name -ne $source -or !$resolved.volumes.vms_external_recordings.external)) { throw 'Volume is not external.' }
    Write-Host "PASS: $kind mapping shared by all six services; AI cache preserved."
}
$model.services.PSObject.Properties.Remove('ai-worker')
$portable = New-VmsStorageOverlay $model @{kind='volume';source='existing-vms-nas'}
if ($portable.services.Contains('ai-worker')) { throw 'Portable overlay introduced an absent AI service.' }
Write-Host 'PASS: portable deployment does not gain an AI service.'
