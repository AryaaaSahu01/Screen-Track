# Pure local configuration helpers; dot-sourcing performs no runtime actions.
function New-PilotSecret {
 $bytes=New-Object byte[] 32;$random=[Security.Cryptography.RandomNumberGenerator]::Create()
 try{$random.GetBytes($bytes);return [BitConverter]::ToString($bytes).Replace('-','').ToLowerInvariant()}finally{$random.Dispose();[Array]::Clear($bytes,0,$bytes.Length)}
}
function New-PilotSettings([string]$Image){
 $result=[ordered]@{PILOT_NATIVE_IMAGE=$Image}
 foreach($name in @('POSTGRES_PASSWORD','OWNER_PASSWORD','APP_PASSWORD','WORKER_PASSWORD','OIDC_SECRET','OWNER_LOGIN_PASSWORD','MEMBER_LOGIN_PASSWORD')){$result['PILOT_'+$name]=New-PilotSecret}
 return $result
}
function Save-PilotSettings([string]$Path,$Settings){
 # CreateNew prevents an init retry from replacing identity/DB credentials.
 $stream=[IO.File]::Open($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
 try{$writer=New-Object IO.StreamWriter($stream,[Text.UTF8Encoding]::new($false));foreach($key in $Settings.Keys){$writer.WriteLine($key+'='+$Settings[$key])};$writer.Flush()}finally{$stream.Dispose()}
}
function Read-PilotSettings([string]$Path){
 if(!(Test-Path -LiteralPath $Path -PathType Leaf)){throw 'Pilot credentials missing. Run explicit init for NEW dedicated pilot resources; never reset existing volumes.'}
 $result=@{}
 foreach($line in [IO.File]::ReadAllLines($Path)){if($line -match '^([A-Z_]+)=(.+)$'){$result[$matches[1]]=$matches[2]}elseif($line.Trim() -ne '' -and !$line.StartsWith('#')){throw 'Invalid pilot configuration syntax'}}
 foreach($name in @('POSTGRES_PASSWORD','OWNER_PASSWORD','APP_PASSWORD','WORKER_PASSWORD','OIDC_SECRET','OWNER_LOGIN_PASSWORD','MEMBER_LOGIN_PASSWORD')){if($result['PILOT_'+$name] -notmatch '^[0-9a-f]{64}$'){throw 'Pilot credential configuration is incomplete; existing resources preserved.'}}
 if(!$result.PILOT_NATIVE_IMAGE -or $result.PILOT_NATIVE_IMAGE -notmatch '^sha256:[a-zA-Z0-9_-]+$'){throw 'Pilot runtime requires the explicitly inspected installed image ID.'}
 return $result
}
