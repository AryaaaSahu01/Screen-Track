# Pure validation/building helpers. Never logs private input or overrides password/MFA policies.
function Auth-Enabled($Object){
 if($null -eq $Object -or !$Object.Contains('enabled')){return $false}
 if($Object.enabled -isnot [bool]){throw 'enabled must be a JSON boolean.'};return $Object.enabled
}
function New-AuthRealmPatch($Settings){
 $enabled=Auth-Enabled $Settings.email
 $patch=[ordered]@{registrationAllowed=$enabled;registrationEmailAsUsername=$true;loginWithEmailAllowed=$true;duplicateEmailsAllowed=$false;verifyEmail=$true;resetPasswordAllowed=$enabled;loginTheme='screen-track'}
 if($enabled){
  $smtp=$Settings.email.smtp
  if(!$smtp -or !$smtp.host -or !$smtp.from -or $smtp.port -notmatch '^[0-9]{1,5}$' -or [int]$smtp.port -lt 1 -or [int]$smtp.port -gt 65535){throw 'Private SMTP host/port/from required.'}
  if($smtp.starttls -ne 'true' -and $smtp.ssl -ne 'true'){throw 'SMTP must use TLS.'}
  $allowed=@('host','port','from','fromDisplayName','replyTo','replyToDisplayName','envelopeFrom','ssl','starttls','auth','user','password')
  foreach($key in $smtp.Keys){if($key -notin $allowed -or $smtp[$key] -isnot [string] -or $smtp[$key] -match '[
]'){throw 'Unsupported SMTP setting.'}}
  if($smtp.auth -eq 'true' -and (!$smtp.user -or !$smtp.password)){throw 'Private SMTP credentials required.'}
  $patch.smtpServer=$smtp
 }
 return $patch
}
function New-GoogleBroker($Settings){
 $enabled=Auth-Enabled $Settings
 if(!$enabled){return $null}
 if(!$Settings.clientId -or !$Settings.clientSecret){throw 'Private Google client ID/secret required.'}
 $alias=if($Settings.alias){$Settings.alias}else{'google'}
 if($alias -notmatch '^[a-zA-Z0-9_-]{1,64}$'){throw 'Invalid fixed broker alias.'}
 return [ordered]@{alias=$alias;providerId='google';enabled=$true;trustEmail=$false;storeToken=$false;linkOnly=$false;firstBrokerLoginFlowAlias='screen-track-google-first-login-v1';config=@{clientId=$Settings.clientId;clientSecret=$Settings.clientSecret;defaultScope='openid email profile';syncMode='IMPORT';useJwksUrl='true'}}
}
