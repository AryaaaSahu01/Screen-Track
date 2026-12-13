param(
 [ValidateSet('help','init','build','start','restart','stop','status','dev')][string]$Action='help',
 [ValidateSet('built','dev')][string]$Mode='built',
 [string]$NativeImage='screen-track-validation-native:local',
 [string]$ModuleVolume='screen-track-media-gomod'
)
$ErrorActionPreference='Stop'
$server=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$repo=(Resolve-Path -LiteralPath (Join-Path $server '..')).Path
$envFile=Join-Path $server '.env.pilot';$bin=Join-Path $server 'bin/pilot';$composeFile=Join-Path $server 'compose.pilot.yaml'
. (Join-Path $PSScriptRoot 'pilot-functions.ps1')
function Compose {& docker compose --env-file $envFile -f $composeFile @args;if($LASTEXITCODE -ne 0){throw 'Pilot Compose operation failed; resources are preserved. Inspect scoped service logs.'}}
function Build-Pilot($Settings){
 if(!(Test-Path -LiteralPath (Join-Path $repo 'web/node_modules'))){throw 'Declared frontend packages are missing; restore the existing lockfile separately.'}
 New-Item -ItemType Directory -Path $bin -Force|Out-Null
 # Windows checkouts may contain CRLF. Only generated runtime copies are normalized.
 foreach($script in @('build-pilot.sh','init-pilot-store.sh')){[IO.File]::WriteAllText((Join-Path $bin $script),[IO.File]::ReadAllText((Join-Path $PSScriptRoot $script)).Replace("`r`n","`n"),[Text.UTF8Encoding]::new($false))}
 Push-Location -LiteralPath (Join-Path $repo 'web');try{npm run build;if($LASTEXITCODE -ne 0){throw 'Frontend build failed'}}finally{Pop-Location}
 & docker run --rm --pull never --network none --user 65532:65532 --env GOCACHE=/tmp/build-cache --mount "type=bind,source=$server,target=/src,readonly" --mount "type=bind,source=$bin,target=/out" --mount "type=volume,source=$ModuleVolume,target=/go/pkg/mod,readonly" --workdir /src $Settings.PILOT_NATIVE_IMAGE sh /out/build-pilot.sh
 if($LASTEXITCODE -ne 0){throw 'Offline build failed. Existing approved module cache/native runtime is required; nothing was downloaded.'}
}
function Wait-Pilot([string]$Address,[int]$Seconds=180){
 $deadline=[DateTime]::UtcNow.AddSeconds($Seconds)
 do{try{$r=Invoke-WebRequest -UseBasicParsing -Uri $Address -TimeoutSec 4;if($r.StatusCode -eq 200){return}}catch{};Start-Sleep -Seconds 1}while([DateTime]::UtcNow -lt $deadline)
 throw 'Pilot readiness deadline exceeded. Inspect scoped API/worker/provider logs; do not reset resources.'
}
if($Action -eq 'help'){
 Write-Output @'
Screen-Track single-host real-provider pilot (Windows PowerShell):
  ./server/scripts/pilot.ps1 -Action init     # NEW dedicated resources/config only
  ./server/scripts/pilot.ps1 -Action start    # build + migrations + API/worker/provider
  ./server/scripts/pilot.ps1 -Action restart  # restart processes, keep all data/identities
  ./server/scripts/pilot.ps1 -Action status
  ./server/scripts/pilot.ps1 -Action stop     # stop only this Compose project, retain volumes
  ./server/scripts/pilot.ps1 -Action build
  ./server/scripts/apply-pilot-theme.ps1 -AdminConfig /existing/operator/kcadm.config # select theme on RETAINED realm; existing admin only
  ./server/scripts/pilot.ps1 -Action dev      # API in dev-origin mode + foreground Vite; Ctrl+C stops Vite
Built app http://localhost:8080; real new pilot Keycloak http://localhost:8280.
Credentials are in already-ignored server/.env.pilot. Init never overwrites them.
Existing approved local native image/module cache/Node packages required; no downloads.
This NEW labelled issuer is not a restoration of old accounts or browser keys.
'@
 exit 0
}
if($Action -eq 'init'){
 if(Test-Path -LiteralPath $envFile){throw 'Pilot already initialized. Use start/restart; credentials preserved.'}
 foreach($volume in @('screen-track-pilot_pilot-postgres','screen-track-pilot_pilot-keycloak','screen-track-pilot_pilot-media')){& docker volume inspect $volume *> $null;if($LASTEXITCODE -eq 0){throw 'Dedicated pilot data already exists without its configuration. Recover the matching credentials; initialization refused.'}}
 $image=& docker image inspect $NativeImage --format '{{.Id}}';if($LASTEXITCODE -ne 0){throw 'Approved installed native image unavailable; no image will be downloaded.'}
 $settings=New-PilotSettings $image;Save-PilotSettings $envFile $settings
 New-Item -ItemType Directory -Path $bin -Force|Out-Null
 $realm=Get-Content -LiteralPath (Join-Path $server 'dev/screen-track-realm.json') -Raw|ConvertFrom-Json
 $realm.clients[0].secret=$settings.PILOT_OIDC_SECRET
 $realm.clients[0].redirectUris=@('http://localhost:8080/api/v1/auth/callback','http://localhost:5173/api/v1/auth/callback')
 foreach($account in $realm.users){if($account.username -eq 'owner'){$account.credentials[0].value=$settings.PILOT_OWNER_LOGIN_PASSWORD}elseif($account.username -eq 'member'){$account.credentials[0].value=$settings.PILOT_MEMBER_LOGIN_PASSWORD}}
 $realm|ConvertTo-Json -Depth 100|Set-Content -LiteralPath (Join-Path $bin 'realm.json') -Encoding utf8
 Write-Output 'Initialized NEW labelled pilot configuration only. Seeded example.test development identities are not old account restoration. Run start; keep .env.pilot private.'
 exit 0
}
$settings=Read-PilotSettings $envFile
if($Action -eq 'stop'){Compose @('stop','--timeout','55');exit 0}
if($Action -eq 'status'){Compose @('ps');try{Wait-Pilot 'http://localhost:8080/ready' 5;Write-Output 'API, private media and validation worker ready.'}catch{Write-Output 'Pilot is stopped or not ready.'};exit 0}
if($Action -eq 'build'){Build-Pilot $settings;exit 0}
if($Action -eq 'dev'){$Mode='dev'}
$oldOrigin=[Environment]::GetEnvironmentVariable('PILOT_APP_ORIGIN','Process')
try{
 $env:PILOT_APP_ORIGIN=if($Mode -eq 'dev'){'http://localhost:5173'}else{'http://localhost:8080'}
 Build-Pilot $settings
 Compose @('config','--quiet')
 Compose @('up','-d','--pull','never','--wait','postgres')
 $oldWorker=[Environment]::GetEnvironmentVariable('PILOT_WORKER_PASSWORD','Process')
 try{
  $env:PILOT_WORKER_PASSWORD=$settings.PILOT_WORKER_PASSWORD
  Get-Content -LiteralPath (Join-Path $PSScriptRoot 'pilot-worker-role.sql') -Raw | & docker compose --env-file $envFile -f $composeFile exec -T -e PILOT_WORKER_PASSWORD postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d screen_track_pilot
  if($LASTEXITCODE -ne 0){throw 'Worker role provisioning refused; no privilege weakening permitted.'}
 }finally{[Environment]::SetEnvironmentVariable('PILOT_WORKER_PASSWORD',$oldWorker,'Process')}
 Compose @('--profile','provision','run','--rm','--no-deps','migrate')
 if($Action -eq 'restart' -or $Action -eq 'dev'){Compose @('stop','--timeout','55','keycloak','worker','api')}
 # API and provider share only a network namespace so both use real localhost discovery.
 Compose @('up','-d','--pull','never','api','keycloak','worker')
 Wait-Pilot 'http://localhost:8280/realms/screen-track/.well-known/openid-configuration'
 Wait-Pilot 'http://localhost:8080/ready'
 Write-Output 'Real pilot ready: built app http://localhost:8080; Keycloak localhost:8280. Runtime app/worker use restricted roles; owner process has exited.'
 if($Action -eq 'dev'){
  Write-Output 'Vite development origin http://localhost:5173 (Ctrl+C exits Vite; stop pilot separately).'
  Push-Location -LiteralPath (Join-Path $repo 'web');try{npm run dev -- --host 127.0.0.1}finally{Pop-Location}
 }
}finally{[Environment]::SetEnvironmentVariable('PILOT_APP_ORIGIN',$oldOrigin,'Process')}
