import { description, oneDay, projectDescription } from './terminal-draft-command-smoke.mjs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';

export const sourceSearch = "find . -name '*.ts' |\n  sort";
export async function startBlockFixture(verification, draftDirectory) {
  const model = 'block-test-model';
  const first = '编译器报告 `MISSING_THEME_A` 未声明。\n\n**可能原因**\n\n1. 源文件可能遗漏了导入。\n2. 编译时可能漏掉了类型声明文件。\n\n```zsh\npwd\ngit status --short\n```\n\n检查参与编译的源文件：\n\n```sh\n' + sourceSearch + '\n```';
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
      const context = JSON.parse(messages.find(m => m.role === 'user').content);
      const latest = messages.filter(m => m.role === 'user').at(-1).content;
      const results = messages.filter(m => m.role === 'tool');
      const offered = JSON.parse(raw).tools.map(t => t.function.name);
      assert.deepEqual(offered.filter(name=>!['read_json_field','read_yaml_field','check_shell_script','inspect_listening_port','search_code_pattern','find_project_paths'].includes(name)),['list_directory','search_text','read_file',...(context.description ? ['list_pane_processes'] : []),'ask_user',...(context.description ? ['run_command','edit_lines'] : context.output?.startsWith('保留输出共') ? ['search_block_output','read_block_lines'] : [])]);
      let content = first, tool;
      if (context.command && latest === '怎么验证你说的第二个原因') {
        assert.equal(messages[2].content,first);
        if (!results.length) tool = ['search_text','.', 'MISSING_THEME_A'];
        else if (results.length === 1) {
          assert.match(results[0].content,/src\/app.ts:2:/);
          assert.doesNotMatch(results[0].content,/outside-link|IGNORED_PROBE|B_ONLY/);
          tool = ['read_file','src/app.ts'];
        } else {
          const tag = /A_ONLY_[a-f0-9]+/.exec(results[1].content)?.[0];
          assert.ok(tag);
          content = 'src/app.ts:2 引用了未声明的 MISSING_THEME_A。第一行的构建标记是 ' + tag + '。可用 make 试运行核对编译参数，确认是否包含类型声明文件。\n\n```zsh\n' + verification + '\n```';
        }
      } else if (context.description) {
        const {description:request, directory} = context;
        assert.equal(directory, draftDirectory);
        const rules = ['CODEX','GLOBAL','PARENT','OTHER'].map(tag => messages[0].content.indexOf('RULE_' + tag));
        assert.ok(rules[0] >= 0 && rules.every((n,i) => !i || n > rules[i-1]));
        assert.ok(!raw.includes('RULE_LOCAL') && !raw.includes('UNSENT_COMMAND_DRAFT'));
        if (latest === '把刚才的时间范围改成三天') {
          assert.equal(request, description);
          assert.equal(messages.at(-2).role, 'assistant');
          assert.ok(messages.at(-2).content.includes(oneDay));
          content = '保留文件类型和仓库范围，把修改时间改为三天。\n\n```zsh\n' + oneDay.replace('-1d','-3d') + '\n```';
        } else if (request === description) {
          content = '按文件修改时间筛选最近 24 小时的 .ts 文件。\n\n```zsh\npwd\n' + oneDay + '\n```';
        } else {
          assert.equal(request,projectDescription);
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
        name:tool[0],arguments:JSON.stringify({path:tool[1],pattern:tool[2]})}}]} : {content};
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
