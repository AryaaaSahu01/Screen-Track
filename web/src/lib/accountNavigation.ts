// A validated presentation preference only. The server owns every auth URL.
export function accountNavigationURL(url:string):string {
 const preference=typeof document==='undefined'?undefined:document.documentElement.dataset.themePreference
 return !url.includes('#')&&['light','dark','system'].includes(preference??'')?url+'#app_theme='+preference:url
}
