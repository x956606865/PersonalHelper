import { description, oneDay, projectDescription } from './terminal-draft-command-smoke.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';

export const sourceSearch = "find . -name '*.c' |\n  sort";
export async function startBlockFixture(verification, draftDirectory) {
  const model = 'block-test-model';
  const first = '编译器报告 `MISSING_THEME_A` 未声明。\n\n**可能原因**\n\n1. 头文件缺少声明。\n2. 构建命令遗漏了宏定义。\n\n```zsh\npwd\ngit status --short\n```\n\n检查参与编译的源文件：\n\n```sh\n' + sourceSearch + '\n```';
  const key = 'block-test-credential';
  let calls = 0;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + key);
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({data:[{id:model, reasoning:false},{id:'draft-test-model', supported_reasoning_efforts:['low','high']}]}));
        return;
      }
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.method, 'POST');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const {model:requested, messages, reasoning_effort} = JSON.parse(raw);
      assert.equal(requested, 'draft-test-model');
      assert.equal(reasoning_effort, 'low');
      calls++;
      if (calls === 2) {
        assert.equal(messages.at(-2).content, first);
        assert.equal(messages.at(-1).content,'怎么验证你说的第二个原因');
      }
      let content = calls === 1 ? first : '用 make 的试运行输出检查宏定义。\n\n```zsh\n' + verification + '\n```';
      let tool;
      if (calls > 2) {
        const {description:request, directory} = JSON.parse(messages.find(m => m.role === 'user').content);
        assert.equal(directory, draftDirectory);
        const rules = ['CODEX','GLOBAL','PARENT','OTHER'].map(tag => messages[0].content.indexOf('RULE_' + tag));
        assert.ok(rules[0] >= 0 && rules.every((n,i) => !i || n > rules[i-1]));
        assert.ok(!raw.includes('RULE_LOCAL') && !raw.includes('UNSENT_COMMAND_DRAFT'));
        const offered = JSON.parse(raw).tools.map(t => t.function.name);
        assert.deepEqual(offered,['list_directory','read_file']);
        if (request === description) {
          content = '按文件修改时间筛选最近 24 小时的 .ts 文件。\n\n```zsh\npwd\n' + oneDay + '\n```';
        } else {
          assert.equal(request,projectDescription);
          const results = messages.filter(m => m.role === 'tool');
          if (results.length === 0) tool = ['list_directory','.'];
          else if (results.length === 1) {
            assert.ok(results[0].content.includes('package.json'));
            tool = ['read_file','package.json'];
          } else {
            const [script] = Object.keys(JSON.parse(results[1].content).scripts);
            content = '按 package.json 中定义的类型检查脚本起草。\n\n```zsh\nnpm run ' + script + '\n```';
          }
        }
      }
      res.writeHead(200, {'Content-Type':'text/event-stream'});
      const delta = tool ? {tool_calls:[{index:0,id:'call_' + calls,type:'function',function:{
        name:tool[0],arguments:JSON.stringify({path:tool[1]})}}]} : {content};
      res.write('data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:null}]}) + '\n\n');
      res.end('data: ' + JSON.stringify({choices:[{index:0,delta:{},finish_reason:tool ? 'tool_calls' : 'stop'}]}) + '\n\ndata: [DONE]\n\n');
    } catch (error) {
      console.error(error);
      res.writeHead(500).end();
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  server.unref();
  return {
    provider:{kind:'saveProvider', baseUrl:'http://127.0.0.1:' + server.address().port + '/v1', key},
    count:() => calls,
    close:() => server.close(),
  };
}
