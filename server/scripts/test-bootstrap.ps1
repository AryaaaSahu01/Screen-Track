param(
    [string]$Image = 'postgres:17-alpine',
    [switch]$Partial,
    [string]$BootstrapFile = 'db/bootstrap.sql'
)

$ErrorActionPreference = 'Stop'
$serverDir = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$container = 'screen-track-bootstrap-' + [Guid]::NewGuid().ToString('N')
$database = 'screen_track_bootstrap_test'
$created = $false
$oldOwnerPassword = $env:SCREEN_TRACK_OWNER_PASSWORD
$oldAppPassword = $env:SCREEN_TRACK_APP_PASSWORD
try {
    docker run --pull=never --rm -d --name $container --tmpfs /var/lib/postgresql/data `
        -e POSTGRES_HOST_AUTH_METHOD=trust -e POSTGRES_DB=$database $Image
    if ($LASTEXITCODE -ne 0) { throw 'Could not start the isolated bootstrap test container.' }
    $created = $true
    $ready = $false
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        docker exec $container pg_isready -h 127.0.0.1 -U postgres -d $database *> $null
        if ($LASTEXITCODE -eq 0) { $ready = $true; break }
        Start-Sleep -Seconds 1
    }
    if (-not $ready) { throw 'PostgreSQL readiness timed out.' }

    $env:SCREEN_TRACK_OWNER_PASSWORD = [Guid]::NewGuid().ToString('N')
    $env:SCREEN_TRACK_APP_PASSWORD = [Guid]::NewGuid().ToString('N')
    if ($Partial) {
        @'
\getenv owner_password SCREEN_TRACK_OWNER_PASSWORD
CREATE ROLE screen_track_owner LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'owner_password';
CREATE TABLE public.bootstrap_probe (value text);
INSERT INTO public.bootstrap_probe VALUES ('retained');
'@ | docker exec -i --env SCREEN_TRACK_OWNER_PASSWORD $container psql -X -v ON_ERROR_STOP=1 -U postgres -d $database
        if ($LASTEXITCODE -ne 0) { throw 'Could not create partial initialization fixture.' }
        $ownerHash = docker exec $container psql -X -U postgres -d $database -tAc "SELECT rolpassword FROM pg_authid WHERE rolname = 'screen_track_owner'"
    }
    Get-Content -LiteralPath (Join-Path $serverDir $BootstrapFile) -Raw |
        docker exec -i --env SCREEN_TRACK_OWNER_PASSWORD --env SCREEN_TRACK_APP_PASSWORD `
            $container psql -X -v ON_ERROR_STOP=1 -U postgres -d $database
    if ($LASTEXITCODE -ne 0) { throw 'Fresh database bootstrap failed.' }
    if ($Partial) {
        $afterHash = docker exec $container psql -X -U postgres -d $database -tAc "SELECT rolpassword FROM pg_authid WHERE rolname = 'screen_track_owner'"
        if ($afterHash -ne $ownerHash) { throw 'Recovery changed an existing role password.' }
        $value = docker exec $container psql -X -U postgres -d $database -tAc 'SELECT value FROM public.bootstrap_probe'
        if ($value -ne 'retained') { throw 'Recovery lost existing data.' }
        $passwordsBefore = docker exec $container psql -X -U postgres -d $database -tAc "SELECT string_agg(rolname || ':' || rolpassword, ',' ORDER BY rolname) FROM pg_authid WHERE rolname IN ('screen_track_owner', 'screen_track_app')"
        Get-Content -LiteralPath (Join-Path $serverDir $BootstrapFile) -Raw |
            docker exec -i --env SCREEN_TRACK_OWNER_PASSWORD --env SCREEN_TRACK_APP_PASSWORD `
                $container psql -X -v ON_ERROR_STOP=1 -U postgres -d $database
        if ($LASTEXITCODE -ne 0) { throw 'Recovery could not run again safely.' }
        $passwordsAfter = docker exec $container psql -X -U postgres -d $database -tAc "SELECT string_agg(rolname || ':' || rolpassword, ',' ORDER BY rolname) FROM pg_authid WHERE rolname IN ('screen_track_owner', 'screen_track_app')"
        if ($passwordsAfter -ne $passwordsBefore) { throw 'Repeated recovery changed role passwords.' }
    }

    @'
DO $$
BEGIN
    IF (SELECT count(*) FROM pg_roles
        WHERE rolname IN ('screen_track_owner', 'screen_track_app')
          AND rolcanlogin AND NOT rolsuper AND NOT rolcreatedb
          AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls) <> 2 THEN
        RAISE EXCEPTION 'bootstrap created unsafe or missing roles';
    END IF;
    IF pg_has_role('screen_track_app', 'screen_track_owner', 'MEMBER')
       OR has_database_privilege('screen_track_app', current_database(), 'CREATE')
       OR has_schema_privilege('screen_track_app', 'public', 'CREATE') THEN
        RAISE EXCEPTION 'runtime role can acquire schema ownership';
    END IF;
    IF NOT has_database_privilege('screen_track_owner', current_database(), 'CREATE')
       OR NOT has_database_privilege('screen_track_app', current_database(), 'CONNECT') THEN
        RAISE EXCEPTION 'bootstrap omitted required role privileges';
    END IF;
END $$;
'@ | docker exec -i $container psql -X -v ON_ERROR_STOP=1 -U postgres -d $database
    if ($LASTEXITCODE -ne 0) { throw 'Bootstrap role separation checks failed.' }
    if ($Partial) {
        Write-Output 'PASS: partial recovery preserved data/passwords, reran safely and retained role separation.'
    } else {
        Write-Output 'PASS: fresh bootstrap and runtime/migration role separation.'
    }
} finally {
    $env:SCREEN_TRACK_OWNER_PASSWORD = $oldOwnerPassword
    $env:SCREEN_TRACK_APP_PASSWORD = $oldAppPassword
    if ($created) { docker stop $container | Out-Null }
}
