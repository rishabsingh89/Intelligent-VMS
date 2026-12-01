function Get-VmsStorageModel($Docker, [string[]]$ComposeArguments) {
    $raw = & $Docker @ComposeArguments --profile '*' config --format json
    if ($LASTEXITCODE -ne 0) { throw 'Could not resolve the deployment for storage configuration.' }
    return ($raw -join "`n" | ConvertFrom-Json)
}

function New-VmsStorageOverlay($Model, $Configuration) {
    if ($Configuration.kind -notin @('bind', 'volume') -or [string]::IsNullOrWhiteSpace($Configuration.source)) {
        throw 'Invalid storage.local.json; expected kind bind/volume and a source.'
    }
    # Compose interpolates JSON strings too; dollar signs in paths must remain literal.
    $source = $Configuration.source.Replace('$', '$$')
    $services = [ordered]@{}
    foreach ($service in $Model.services.PSObject.Properties) {
        $mount = @($service.Value.volumes | Where-Object { $_.target -eq '/app/storage' })
        if ($mount.Count -eq 0) { continue }
        $volume = [ordered]@{ type=$Configuration.kind; source=$source; target='/app/storage' }
        if ($Configuration.kind -eq 'bind') { $volume.bind = @{create_host_path=$false} }
        else { $volume.source = 'vms_external_recordings'; $volume.volume = @{nocopy=$true} }
        $services[$service.Name] = @{
            volumes=@($volume)
            environment=@{VMS_STORAGE_KIND=$Configuration.kind; VMS_STORAGE_LABEL=$source}
        }
    }
    if ($services.Count -eq 0) { throw 'No recording storage mounts found in this deployment.' }
    $overlay = [ordered]@{services=$services}
    if ($Configuration.kind -eq 'volume') {
        $overlay.volumes = @{vms_external_recordings=@{external=$true; name=$source}}
    }
    return $overlay
}

function Add-VmsStorageArguments($Docker, [string[]]$ComposeArguments, [string]$Root) {
    $configurationPath = Join-Path $Root 'storage.local.json'
    if (!(Test-Path -LiteralPath $configurationPath)) { return $ComposeArguments }
    $configuration = Get-Content -LiteralPath $configurationPath -Raw | ConvertFrom-Json
    $model = Get-VmsStorageModel $Docker $ComposeArguments
    $overlay = New-VmsStorageOverlay $model $configuration
    $overlayPath = Join-Path $Root 'compose.storage.local.json'
    [IO.File]::WriteAllText($overlayPath, ($overlay | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
    return @($ComposeArguments) + @('-f', $overlayPath)
}
