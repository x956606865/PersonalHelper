import assert from 'node:assert/strict';

export async function seedReference(page) {
  return await page.evaluate(async () => {
    const r = await window.reiPanel.tables.create({ name: '验收清单', csvImport: { hasHeader: true,
      csvText: '事项,负责人\n核对范围,林青\n走查交互,苏夏\n汇总反馈,方圆' } });
    if (!r.ok) throw Error(JSON.stringify(r.error));
    return { table: r.value.id, view: r.value.views[0].id };
  });
}

export async function insertReference(page, area, source) {
  await area.getByRole('button', { name: '插入表格引用', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '插入表格引用' });
  await dialog.getByRole('combobox', { name: '表格', exact: true }).selectOption(source.table);
  await dialog.getByRole('combobox', { name: '视图' }).selectOption(source.view);
  await dialog.getByRole('spinbutton').fill('2');
  await dialog.getByRole('button', { name: '插入', exact: true }).click();
}

export async function checkReference(area) {
  const ref = area.getByRole('region', { name: '分页表格引用' });
  await ref.getByText('核对范围', { exact: true }).waitFor();
  const height = await ref.evaluate(el => el.offsetHeight);
  await ref.getByRole('button', { name: '下一页' }).click();
  await ref.getByText('汇总反馈', { exact: true }).waitFor();
  assert.equal(await ref.evaluate(el => el.offsetHeight), height);
  return ref;
}
