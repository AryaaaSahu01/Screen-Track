// Explicit test fixture: native browser storage handle, NOT an OS directory picker grant.
// Production saving/crypto/file-close/manifest paths are exercised without claiming native consent.
export async function installControlledFolder(context){
 await context.addInitScript(()=>{window.showDirectoryPicker=async()=>(await navigator.storage.getDirectory()).getDirectoryHandle('controlled-selected-folder',{create:true})})
}
export async function prepareRecordingFolder(page){
 await page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()
 await page.waitForFunction(()=>document.querySelector('details.device-options button')?.disabled===false)
 const choose=page.getByRole('button',{name:'Choose save folder',exact:true})
 if(await choose.count()){await choose.click();await page.getByRole('button',{name:'Start recording',exact:true}).waitFor();await page.waitForFunction(()=>document.querySelector('form button[type=submit]')?.disabled===false)}
}
