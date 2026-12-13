param([Parameter(Mandatory=$true)][string]$AdminConfig)
$ErrorActionPreference='Stop'
# Use only an operator's existing authenticated kcadm configuration inside the retained container.
# Never creates an administrator, authenticates with application credentials or imports a realm.
if(!$AdminConfig.StartsWith('/') -or $AdminConfig.Contains("`n")){throw 'An existing absolute container kcadm config path is required.'}
$container='screen-track-pilot-keycloak-1'
$cli='/opt/keycloak/bin/kcadm.sh'
$fields='realm,loginTheme,registrationAllowed,resetPasswordAllowed,verifyEmail'
$before=& docker exec $container $cli get realms/screen-track --fields $fields --config $AdminConfig
if($LASTEXITCODE -ne 0){throw 'Existing administrator authorization unavailable; retained realm unchanged. Use the existing Admin Console session instead.'}
$before=$before|ConvertFrom-Json
& docker exec $container $cli update realms/screen-track -s loginTheme=screen-track --config $AdminConfig
if($LASTEXITCODE -ne 0){throw 'Theme update failed; inspect the retained realm with the operator.'}
$after=& docker exec $container $cli get realms/screen-track --fields $fields --config $AdminConfig
if($LASTEXITCODE -ne 0){throw 'Theme application could not be verified.'}
$after=$after|ConvertFrom-Json
if($after.loginTheme -ne 'screen-track' -or $before.registrationAllowed -ne $after.registrationAllowed -or $before.resetPasswordAllowed -ne $after.resetPasswordAllowed -or $before.verifyEmail -ne $after.verifyEmail){throw 'Theme or preserved authentication policy verification failed.'}
Write-Output 'PASS: retained realm loginTheme=screen-track; registration/reset/verified-email policy preserved. No realm/account recreation.'
