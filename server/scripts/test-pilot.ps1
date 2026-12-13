$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'pilot-functions.ps1')
$testRoot=Join-Path ([IO.Path]::GetTempPath()) ('screen-track-pilot-test-'+[guid]::NewGuid())
New-Item -ItemType Directory -Path $testRoot|Out-Null
try {
 $path=Join-Path $testRoot '.env.pilot'
 $settings=New-PilotSettings 'sha256:synthetic-installed-image'
 Save-PilotSettings $path $settings
 $loaded=Read-PilotSettings $path
 if($loaded.PILOT_OWNER_PASSWORD -eq $loaded.PILOT_APP_PASSWORD -or $loaded.PILOT_WORKER_PASSWORD -eq $loaded.PILOT_APP_PASSWORD){throw 'Role credentials not distinct'}
 # Resolve the actual maintained Compose schema without printing its secrets.
 $compose=Join-Path $PSScriptRoot '../compose.pilot.yaml'
 $model=& docker compose --env-file $path -f $compose config --format json|ConvertFrom-Json
 if($LASTEXITCODE -ne 0 -or @($model.services.worker.tmpfs).Count -ne 1 -or $model.services.worker.tmpfs[0] -ne '/tmp:size=67108864,mode=1777'){throw 'Worker tmpfs must be one bounded mount, not split YAML entries'}
 foreach($name in @('api','worker')){if(@($model.services.$name.volumes|Where-Object{$_.target -eq '/app'}).Count){throw 'Runtime must mount only its executable files, never the generated credential-bearing realm directory'};foreach($key in $model.services.$name.environment.PSObject.Properties.Name){if($key -match 'OWNER|MIGRATION|POSTGRES_PASSWORD'){throw 'Owner credential reached runtime'}}}
 $themeMount=@($model.services.keycloak.volumes|Where-Object{$_.target -eq '/opt/keycloak/themes/screen-track'})
 if($themeMount.Count -ne 1 -or !$themeMount[0].read_only){throw 'Provider theme must be mounted read-only'}
 if($model.services.keycloak.environment.SCREEN_TRACK_APP_ORIGIN -notin @('http://localhost:8080','http://localhost:5173')){throw 'Provider return origin must be a maintained canonical app origin'}
 $original=(Get-FileHash -LiteralPath $path).Hash
 $denied=$false;try{Save-PilotSettings $path $settings}catch{$denied=$true};if(!$denied -or (Get-FileHash -LiteralPath $path).Hash -ne $original){throw 'Existing credentials overwritten'}
 $denied=$false;try{Read-PilotSettings (Join-Path $testRoot 'missing')}catch{$denied=$true};if(!$denied){throw 'Missing configuration accepted'}
 Set-Content -LiteralPath $path -Value 'PILOT_APP_PASSWORD=bad'
 $denied=$false;try{Read-PilotSettings $path}catch{$denied=$true};if(!$denied){throw 'Incomplete configuration accepted'}
 Write-Output 'PASS: distinct roles, immutable existing credentials, missing/incomplete configuration fail closed.'
}finally{
 # Only these two explicitly created test files/directory; no recursive deletion.
 if(Test-Path -LiteralPath $path){Remove-Item -LiteralPath $path}
 Remove-Item -LiteralPath $testRoot
}
