import assert from 'node:assert/strict';
import path from 'node:path';

// Hold each stream at the first paragraph so the test can measure the dialog before and after growth.
export function blockStreamFixture() {
  const requests = [];
  let append, finish, fail;
  return {
    requests,
    append: () => append(),
    finish: () => finish(),
    fail: () => fail(),
    serve(res, chat, request) {
      requests.push(request);
      res.writeHead(200, {'Content-Type':'text/event-stream'});
      const write = data => res.write('data: ' + JSON.stringify(data) + '\n\n');
      const text = content => chat ? write({type:'response.output_text.delta',output_index:0,delta:content})
        : write({choices:[{index:0,delta:{content},finish_reason:null}]});
      if (chat) write({type:'response.output_item.added',output_index:0,item:{id:'msg',type:'message',content:[]}});
      text('构建失败于类型检查。');
      append = () => text(Array.from({length:80},(_,i) => '\n' + (i+1) + '. 检查类型声明与赋值，两者必须一致。').join(''));
      fail = () => {
        write({error:{message:'fixture interrupted'}});
        res.end();
      };
      finish = () => {
        if (chat) write({type:'response.completed',response:{id:'reply',status:'completed',output:[]}});
        else write({choices:[{index:0,delta:{},finish_reason:'stop'}]});
        res.end('data: [DONE]\n\n');
      };
    },
  };
}

export async function verifyBlockControls(page, profile, output, stream) {
  page.setDefaultTimeout(12000);
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  for (const command of ['cd "' + profile + '"', 'printf TS2322']) {
    await editor.fill(command); await editor.press('Enter');
    await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
  }
  const dialog = page.getByRole('dialog',{name:'问这个命令块'});
  const model = dialog.getByRole('combobox',{name:/^模型/}), effort = dialog.getByRole('combobox',{name:/^思考强度/});
  const layout = () => dialog.evaluate(el => {
    const close = el.querySelector('[data-close]').getBoundingClientRect();
    return [el.getBoundingClientRect().height, close.y, close.bottom];
  });
  for (const [index,chat] of [true,false,false].entries()) {
    if (index) {
      const command = 'printf TS2322_' + index;
      await editor.fill(command); await editor.press('Enter');
      await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
    }
    await editor.press('Meta+ArrowUp'); await page.keyboard.press('Enter');
    await pane.getByRole('menuitem',{name:'问这个命令块'}).click();
    if (!chat) {
      await dialog.locator('input[role="combobox"][value="chat-reasoner"]').waitFor();
      assert.equal(await effort.inputValue(), 'high'); // restorable after reopening
      await dialog.getByLabel('AI 服务').selectOption('');
    }
    const chosen = chat ? 'chat-reasoner' : 'api-reasoner';
    const level = chat ? 'high' : index === 1 ? 'low' : '';
    await model.click();
    await dialog.getByRole('option',{name:chat ? 'demo' : 'local-test',exact:true}).click();
    assert.ok(await effort.isDisabled());
    await model.fill(chosen);
    await dialog.getByRole('option',{name:chosen,exact:true}).click();
    await effort.selectOption(level);
    if (chat) await dialog.screenshot({path:path.join(output,'block-model-options.png')});
    await dialog.getByRole('button',{name:'发送'}).click();
    if (chat) await page.getByRole('button',{name:'信任并继续'}).click();
    await dialog.getByText('构建失败于类型检查。',{exact:true}).waitFor();
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const first = await layout();
    const request = stream.requests[index];
    assert.equal(request.model, chosen);
    assert.equal(chat ? request.reasoning.effort : request.reasoning_effort, level || undefined);
    stream.append();
    await dialog.locator('.chat-answer ol li').nth(79).waitFor();
    assert.equal(await dialog.locator('.chat-answer ol li').count(),80);
    assert.deepEqual(await layout(),first);
    const scroller = dialog.locator('.block-ai-response');
    assert.ok(await scroller.evaluate(el => el.scrollHeight > el.clientHeight));
    await scroller.evaluate(el => el.scrollTop = el.scrollHeight);
    assert.ok(await scroller.evaluate(el => el.scrollTop > 0));
    if (index === 2) {
      stream.fail();
      await dialog.getByRole('alert').waitFor();
      assert.deepEqual(await layout(), first);
      assert.ok(await dialog.getByRole('button',{name:'发送'}).isEnabled());
      await dialog.getByRole('button',{name:'取消'}).click();
      break;
    }
    stream.finish(); await dialog.getByRole('button',{name:'关闭',exact:true}).waitFor();
    assert.deepEqual(await layout(), first);
    if (chat) await dialog.screenshot({path:path.join(output,'block-long-answer.png')});
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    console.log(chosen, level, 'dialog height / close button bounds',first);
  }
}
