$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'auth-settings.ps1')
function Reject($config){try{New-AuthRealmPatch $config|Out-Null}catch{return};throw 'Unsafe settings accepted'}
Reject @{email=@{enabled=$true;smtp=@{host='smtp.example.test';port='587';from='noreply@example.test';starttls='false';ssl='false'}}}
Reject @{email=@{enabled='true'}}
$p=New-AuthRealmPatch @{email=@{enabled=$true;smtp=@{host='smtp.example.test';port='587';from='noreply@example.test';starttls='true';ssl='false';auth='true';user='fixture';password='not-a-real-secret'}}}
if(!$p.registrationAllowed -or !$p.verifyEmail -or $p.duplicateEmailsAllowed -or !$p.resetPasswordAllowed -or $p.Contains('passwordPolicy')){throw 'Realm security/policy contract failed'}
$off=New-AuthRealmPatch @{}
if($off.registrationAllowed -or $off.resetPasswordAllowed){throw 'Default activation must be false'}
$google=New-GoogleBroker @{enabled=$true;clientId='fixture';clientSecret='fixture'}
if($google.trustEmail -or $google.providerId -ne 'google' -or $google.firstBrokerLoginFlowAlias -ne 'screen-track-google-first-login-v1' -or $google.config.defaultScope -ne 'openid email profile'){throw 'Google broker security contract failed'}
Write-Output 'PASS: strict default-false gates, TLS SMTP, verified unique email, no password-policy override, untrusted-email Google/explicit reauthentication flow.'
