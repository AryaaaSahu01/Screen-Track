$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$serverDir = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Push-Location -LiteralPath $serverDir
try {
    docker compose up -d --wait --wait-timeout 120
    if ($LASTEXITCODE -ne 0) { throw 'The local services could not start.' }
    $env:APP_ENV = 'development'
    $env:HTTP_ADDR = '127.0.0.1:8080'
    $env:APP_ORIGIN = 'http://localhost:5173'
    $env:DATABASE_URL = 'postgres://screen_track_app:screen-track-local-api@127.0.0.1:55444/screen_track?sslmode=disable'
    $env:MIGRATION_DATABASE_URL = 'postgres://screen_track_owner:screen-track-local-schema@127.0.0.1:55444/screen_track?sslmode=disable'
    $env:OIDC_ISSUER = 'http://localhost:8180/realms/screen-track'
    $env:OIDC_CLIENT_ID = 'screen-track-local'
    $env:OIDC_CLIENT_SECRET = 'screen-track-local-oidc'
    $env:OIDC_STEP_UP_ACR = '2'
    $env:OIDC_ALLOWED_EMAIL_DOMAINS = 'example.test'
    $env:TRUSTED_PROXY_IP = ''
    $discovery = "$($env:OIDC_ISSUER)/.well-known/openid-configuration"
    $deadline = [DateTimeOffset]::UtcNow.AddSeconds(120)
    while ($true) {
        $issuer = $null
        try {
            $issuer = (Invoke-RestMethod -Uri $discovery -TimeoutSec 4).issuer
        } catch {
            # The realm import may still be running.
        }
        if ($issuer -eq $env:OIDC_ISSUER) { break }
        if ([DateTimeOffset]::UtcNow -ge $deadline) {
            throw 'The local realm is unavailable. Inspect docker compose logs keycloak.'
        }
        Start-Sleep -Seconds 2
    }
    go run ./cmd/migrate
    if ($LASTEXITCODE -ne 0) { throw 'The database migrations failed.' }
    Remove-Item Env:MIGRATION_DATABASE_URL
    go run ./cmd/api
    if ($LASTEXITCODE -ne 0) { throw 'The API process exited with an error.' }
} finally {
    Pop-Location
}