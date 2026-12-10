// Navigation helpers for the maintained production UI. No product state is injected.
export async function deviceOptions(page){const details=page.locator('details.device-options').first();await details.waitFor();if(!await details.getAttribute('open').then(v=>v!==null))await details.locator(':scope > summary').click()}
export async function overview(page){await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link',{name:'Overview',exact:true}).click();await page.getByRole('heading',{name:'Start a session',exact:true}).waitFor()}
export async function chooseWorkspace(page,name){const select=page.getByLabel('Workspace',{exact:true});await page.waitForFunction(name=>[...(document.querySelector('#workspace-select')?.options??[])].some(o=>o.text.startsWith(name+' · ')),name);await select.selectOption({label:(await select.locator('option').allTextContents()).find(label=>label.startsWith(name+' · '))});await page.locator('.content-heading h1').waitFor();await page.waitForFunction(id=>new URL(location.href).searchParams.get('workspace')===id&&document.querySelector('#workspace-select')?.value===id,await select.inputValue())}
export async function openLatest(page,{workspace,offset=0,recordingId}={}){
 if(workspace)await chooseWorkspace(page,workspace)
 if(new URL(page.url()).searchParams.has('recording'))return
 const link=recordingId?page.locator('.recordings-table tbody tr td:first-child a[href*="recording='+recordingId+'"]').first():page.locator('.recordings-table tbody tr td:first-child a').nth(offset)
 await link.waitFor({timeout:150000});await link.click();await page.locator('.recording-detail').waitFor()
}
