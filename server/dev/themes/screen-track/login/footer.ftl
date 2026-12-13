<#-- Only return navigation; all credential/MFA forms remain inherited. -->
<#macro content>
  <#assign app=(properties.appBaseUrl!'')>
  <#if app == "http://localhost:8080" || app == "http://localhost:5173">
    <nav class="account-return" aria-label="Account navigation"><a id="back-to-app" href="${app}/">Back to sign in</a></nav>
  </#if>
</#macro>
