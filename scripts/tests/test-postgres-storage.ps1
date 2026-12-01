param([Parameter(Mandatory)][string]$EnvFile)
$ErrorActionPreference = 'Stop'
$root = Split-Path (Split-Path $PSScriptRoot -Parent) -Parent
$docker = (Get-Command docker -ErrorAction SilentlyContinue).Source
if (!$docker) { $docker = "$env:LOCALAPPDATA/Programs/DockerDesktop/resources/bin/docker.exe" }
function D { & $docker @args; if ($LASTEXITCODE -ne 0) { throw 'PostgreSQL storage test Docker command failed.' } }
$model = (D compose --project-directory $root --env-file (Resolve-Path $EnvFile).Path -f "$root/compose.production.yml" -f "$root/compose.bundled-db.yml" config --format json) -join "`n" | ConvertFrom-Json
$mount = @($model.services.postgres.volumes | Where-Object {$_.type -eq 'volume'})
if ($mount.Count -ne 1 -or $mount[0].target -ne '/var/lib/postgresql') { throw 'PostgreSQL 18 parent mount is incorrect.' }
$name = 'vms-pg-storage-test-' + [guid]::NewGuid().ToString('N')
$secret = [guid]::NewGuid().ToString('N')
function Start-TestDatabase {
    D run -d --pull never --name $name --network none --memory 256m -e "POSTGRES_PASSWORD=$secret" --mount "type=volume,source=$name,target=$($mount[0].target)" $model.services.postgres.image | Out-Null
    for ($i=0; $i -lt 30; $i++) {
        & $docker exec $name pg_isready -U postgres | Out-Null
        if ($LASTEXITCODE -eq 0) { return }
        Start-Sleep -Seconds 1
    }
    throw 'Isolated PostgreSQL did not become ready.'
}
try {
    Start-TestDatabase
    D exec $name psql -U postgres -v ON_ERROR_STOP=1 -c 'CREATE TABLE persistence_probe (value integer); INSERT INTO persistence_probe VALUES (42);' | Out-Null
    D stop $name | Out-Null
    D rm $name | Out-Null
    Start-TestDatabase
    $value = D exec $name psql -U postgres -At -c 'SELECT value FROM persistence_probe;'
    if ($value -ne '42') { throw 'Data did not survive container recreation.' }
    Write-Host 'PASS: fresh bundled PostgreSQL initializes and data survives container recreation in its named volume.'
} finally {
    # Only this randomly named fixture container/volume may be removed.
    if ($name -notmatch '^vms-pg-storage-test-[a-f0-9]{32}$') { throw 'Invalid fixture cleanup target.' }
    & $docker rm -f $name | Out-Null
    & $docker volume rm $name | Out-Null
}
