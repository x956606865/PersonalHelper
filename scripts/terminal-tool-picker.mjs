export async function openTerminalTool(page,name) {
  const bar=page.getByRole('group',{name:'终端工具栏'});
  // Scope by button name because the open popover may also contain the same action.
  const shortcut=bar.getByRole('button',{name,exact:true}).and(bar.locator('.terminal-pinned-tool'));
  if(await shortcut.count()) {await shortcut.click();return;}
  await bar.getByRole('button',{name:'终端工具',exact:true}).click();
  await bar.getByRole('dialog',{name:'终端工具'}).getByRole('button',{name,exact:true}).click();
}
