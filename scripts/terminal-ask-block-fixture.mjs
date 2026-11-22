import { createServer } from 'node:http';
import { once } from 'node:events';
import assert from 'node:assert/strict';

export async function startBlockFixture(verification) {
  const model = 'block-test-model';
  const first = 'MISSING_THEME_A 未声明。可能原因是一、缺少声明，二、构建时遗漏了宏定义。';
  const key = 'block-test-credential';
  let calls = 0;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.authorization, 'Bearer ' + key);
      if (req.method === 'GET' && req.url === '/v1/models') {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({data:[{id:model, reasoning:false}]}));
        return;
      }
      assert.equal(req.url, '/v1/chat/completions');
      assert.equal(req.method, 'POST');
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const {model:requested, messages} = JSON.parse(raw);
      assert.equal(requested, model);
      calls++;
      if (calls === 2) {
        assert.equal(messages.at(-2).content, first);
        assert.equal(messages.at(-1).content,'怎么验证你说的第二个原因');
      }
      const content = calls === 1 ? first : '用 make 的试运行输出检查宏定义。\n\n```zsh\n' + verification + '\n```';
      res.writeHead(200, {'Content-Type':'text/event-stream'});
      res.write('data: ' + JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]}) + '\n\n');
      res.end('data: ' + JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]}) + '\n\ndata: [DONE]\n\n');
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
