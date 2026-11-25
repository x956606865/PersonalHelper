// Shared interactions for packaged tests that use the active request's library tree.
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
async function currentRow(page){
  const library=page.getByRole('complementary',{name:'已保存请求'});
  if(!await library.isVisible())await button(page,'请求库').click();
  return library.locator('[data-current-request=true]');
}
export async function exampleList(page){
  const row=await currentRow(page);
  const expand=row.locator('.http-example-toggle[aria-expanded=false]');
  if(await expand.count())await expand.click();
  return row.locator('..').locator(':scope > ul.http-example-list');
}
export async function selectExample(page,name){
  if(name==='接口默认值')await (await currentRow(page)).locator('button.http-item').click();
  else await button(await exampleList(page),name).click();
  const confirm=button(page,'放弃并切换');
  if(await confirm.isVisible())await confirm.click();
}
export async function selectedExample(page){
  const list=await exampleList(page);
  return (await list.locator('button.http-item[aria-pressed=true]').allTextContents())[0]??'接口默认值';
}
export async function requestMenu(page,action){
  await (await currentRow(page)).getByRole('button',{name:/^管理请求 /}).click();
  await page.getByRole('menuitem',{name:action,exact:true}).click();
}
export async function exampleMenu(page,name,action){
  await button(await exampleList(page),'示例操作 '+name).click();
  await page.getByRole('menuitem',{name:action,exact:true}).click();
}
export async function viewExampleResponse(page){await exampleMenu(page,await selectedExample(page),'查看示例响应');}
