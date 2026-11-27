const button=(page,name)=>page.getByRole('button',{name,exact:true});
const picker=page=>page.getByLabel('当前环境',{exact:true});

export async function newEnvironment(page){
  await button(page,'管理环境').click();
  await button(page,'新建环境').click();
}

export async function editCurrentEnvironment(page){
  await button(page,'管理环境').click();
}

export async function saveAndSelectEnvironment(page){
  const name=await page.getByRole('dialog').getByLabel('环境名称').inputValue();
  await button(page,'保存并关闭').click();
  await page.getByRole('dialog',{name:'管理环境',exact:true}).waitFor({state:'hidden'});
  await picker(page).selectOption({label:name});
}

export async function exportCurrentEnvironment(page){
  const name=await picker(page).locator('option:checked').innerText();
  await button(page,'管理环境').click();
  await button(page,'导出 '+name).click();
  await button(page,'关闭').click();
}

export async function openCookies(page){
  await button(page,'请求设置').click();
  await button(page,'管理 Cookie').click();
}

export async function openProjectDefaults(page,name){
  await editCurrentEnvironment(page);
  await page.getByRole('dialog').getByRole('button',{name,exact:true}).click();
}

export async function saveSettingsAndClose(page){
  const dialog=page.getByRole('dialog');
  const save=dialog.getByRole('button',{name:'保存并关闭',exact:true});
  await (await save.count()?save:dialog.getByRole('button',{name:'保存',exact:true})).click();
  await dialog.waitFor({state:'hidden'});
}
