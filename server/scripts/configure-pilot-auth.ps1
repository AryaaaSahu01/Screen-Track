param(
 [switch]$Help,[switch]$Apply,[string]$PrivateConfig,[string]$AdminConfig,
 [string]$Container='screen-track-pilot-keycloak-1',[string]$Realm='screen-track',
 [string]$ClientId='screen-track-local',[string]$AppOrigin='http://localhost:8080'
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'auth-settings.ps1')
if($Help){Write-Output 'Usage: ./server/scripts/configure-pilot-auth.ps1 -PrivateConfig <private JSON> -AdminConfig <existing container kcadm config> [-AppOrigin http://localhost:8080] [-Apply]. Default is read-only preflight. Never initializes a realm/admin. See docs/auth-default-folder-verification.md for private settings schema and required live checks.';exit 0}
if(!$PrivateConfig -or !$AdminConfig.StartsWith('/') -or $AdminConfig -match '[
]' -or $Realm -notmatch '^[a-zA-Z0-9_-]+$'){throw 'Private configuration and an existing authenticated operator configuration are required.'}
$origin=[uri]$AppOrigin
if(!$origin.IsAbsoluteUri -or $origin.UserInfo -or $origin.Query -or $origin.Fragment -or $origin.AbsolutePath -ne '/' -or ($origin.Scheme -ne 'https' -and !($origin.Scheme -eq 'http' -and $origin.IsLoopback))){throw 'Explicit HTTPS or loopback application origin required.'}
$AppOrigin=$origin.GetLeftPart([UriPartial]::Authority)
$private=Get-Content -LiteralPath $PrivateConfig -Raw|ConvertFrom-Json -AsHashtable
$realmPatch=New-AuthRealmPatch $private
$google=New-GoogleBroker $private.google
function KC([string[]]$Arguments,$Body=$null){
 $cli=@('exec');if($null -ne $Body){$cli+='-i'}
 $cli+=@($Container,'/opt/keycloak/bin/kcadm.sh')+$Arguments+@('--config',$AdminConfig)
 if($null -ne $Body){$json=$Body|ConvertTo-Json -Depth 30 -Compress;$result=$json|& docker @cli 2>$null}else{$result=& docker @cli 2>$null}
 if($LASTEXITCODE -ne 0){throw 'Authenticated provider operation failed. Retained resources preserved; inspect privately with the operator. No response or secret printed.'}
 if($result){return ($result -join "`n"|ConvertFrom-Json -AsHashtable)}
}
$before=KC @('get',"realms/$Realm",'--fields','realm,passwordPolicy,registrationAllowed,resetPasswordAllowed,verifyEmail')
$clients=@(KC @('get','clients','-r',$Realm,'-q',"clientId=$ClientId",'--fields','id,clientId,attributes,redirectUris'))
if($clients.Count -ne 1 -or ($AppOrigin+'/api/v1/auth/callback') -notin $clients[0].redirectUris){throw 'Existing exact client/callback configuration required; no callback allowlist changes performed.'}
if(!$Apply){Write-Output 'PASS: private settings validated; retained realm/client found. No mutations. Run with -Apply only after SMTP/Google consoles are ready. Application gates remain independently false.';exit 0}
if($google){
 $flow=$google.firstBrokerLoginFlowAlias
 $flows=@(KC @('get','authentication/flows','-r',$Realm))
 if(!($flows|Where-Object{$_.alias -eq $flow})){KC @('create','authentication/flows/first%20broker%20login/copy','-r',$Realm,'-f','-') @{newName=$flow}|Out-Null}
 $executions=@(KC @('get',"authentication/flows/$flow/executions",'-r',$Realm))
 if(!($executions|Where-Object{$_.providerId -eq 'idp-username-password-form'})){throw 'Expected existing-account reauthentication execution missing; Google not activated.'}
 if($executions|Where-Object{$_.providerId -match 'auto-link|detect-existing' -and $_.requirement -ne 'DISABLED'}){throw 'Unsafe automatic linking execution; Google not activated.'}
 foreach($execution in $executions){
  if($execution.providerId -eq 'idp-email-verification'){$execution.requirement='DISABLED';KC @('update',"authentication/flows/$flow/executions",'-r',$Realm,'-f','-') $execution|Out-Null}
 }
 $checked=@(KC @('get',"authentication/flows/$flow/executions",'-r',$Realm))
 if($checked|Where-Object{$_.providerId -eq 'idp-email-verification' -and $_.requirement -ne 'DISABLED'}){throw 'Email-only linking was not disabled.'}
 $existing=@(KC @('get','identity-provider/instances','-r',$Realm,'--fields','alias,providerId'))|Where-Object{$_.alias -eq $google.alias}
 if($existing -and $existing.providerId -ne 'google'){throw 'Configured alias belongs to another provider; refusing replacement.'}
 $verb=if($existing){'update'}else{'create'};$path=if($existing){'identity-provider/instances/'+$google.alias}else{'identity-provider/instances'}
 KC @($verb,$path,'-r',$Realm,'-f','-') $google|Out-Null
}
KC @('update',"realms/$Realm",'-f','-') $realmPatch|Out-Null
$attributes=$clients[0].attributes;if(!$attributes){$attributes=@{}}
$attributes['backchannel.logout.url']=$AppOrigin+'/api/v1/auth/backchannel-logout'
$attributes['backchannel.logout.session.required']='true'
$attributes['backchannel.logout.revoke.offline.tokens']='true'
KC @('update',('clients/'+$clients[0].id),'-r',$Realm,'-f','-') @{attributes=$attributes}|Out-Null
$after=KC @('get',"realms/$Realm",'--fields','passwordPolicy,registrationAllowed,resetPasswordAllowed,verifyEmail,duplicateEmailsAllowed,loginWithEmailAllowed,loginTheme')
if($after.passwordPolicy -ne $before.passwordPolicy -or $after.registrationAllowed -ne $realmPatch.registrationAllowed -or !$after.verifyEmail -or $after.duplicateEmailsAllowed -or !$after.loginWithEmailAllowed -or $after.loginTheme -ne 'screen-track'){throw 'Provider policy readback failed. Keep application gates false and inspect privately.'}
$clientAfter=KC @('get',('clients/'+$clients[0].id),'-r',$Realm,'--fields','attributes')
if($clientAfter.attributes['backchannel.logout.url'] -ne $attributes['backchannel.logout.url']){throw 'Backchannel logout readback failed.'}
Write-Output 'PASS: targeted retained-realm policy/broker/backchannel configuration applied. Users/subjects/password/MFA policy/client secret retained. Live email, Google and revocation acceptance still required before enabling corresponding app gates.'
