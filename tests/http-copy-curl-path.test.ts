import {strict as assert} from 'node:assert';
import {test} from 'node:test';
import {resolveHttpDraft} from '../src/contracts/http-environment';
import {copyableCurl} from '../src/contracts/http-copy-curl';

function copy(token:string){
  return copyableCurl({method:'GET',url:'https://example.test/{token}',pathParams:[['token',token]],headers:[],body:''},
    {id:crypto.randomUUID(),name:'QA',variables:[{key:'reset',value:'private/value',secret:false}]});
}
test('sensitive path templates preserve version affixes and encode named credentials at execution',()=>{
  const {command,variables}=copy('v1-{{reset}}');
  assert.deepEqual(variables,['RESET']);
  assert.ok(command.includes('v1-{{RESET:url}}'));
  assert.ok(!command.includes('private'));
});
test('sensitive path templates can generate an identifier at execution time',()=>{
  const {command,variables}=copy('{{$guid}}');
  assert.deepEqual(variables,[]);
  assert.ok(command.includes('uuidgen'));
});
test('literal credentials and mixed literal secrets stay entirely out of the command',()=>{
  for(const token of ['private-key','private-key-{{$guid}}','private-key-{{reset}}']){
    const {command,variables}=copy(token);
    assert.deepEqual(variables,token==='private-key'?['API_TOKEN']:token.includes('reset')?['TOKEN_PREFIX','RESET']:['TOKEN_PREFIX']);
    if(token.includes('$guid'))assert.ok(command.includes('uuidgen'));
    assert.ok(!command.includes('private'));
  }
});
test('a literal path credential remains distinct from an environment variable with the same name',()=>{
  const result=copyableCurl({method:'GET',url:'https://example.test/{token}/{apiKey}',headers:[],body:'',
    pathParams:[['token','first-private-value'],['apiKey','v1-{{token}}']]},
    {id:crypto.randomUUID(),name:'QA',variables:[{key:'token',value:'second-private-value',secret:true}]});
  assert.equal(result.variables.length,2);
  const [literal,variable]=result.variables;
  assert.ok(result.command.includes('/{{'+literal+':url}}/v1-{{'+variable+':url}}'));
  assert.ok(!result.command.includes('private-value'));
});

test('an enabled empty ordinary variable stays optional in a sensitive path',()=>{
  const draft={method:'GET' as const,url:'https://example.test/{token}',headers:[],body:'',
    pathParams:[['token','private-key{{regionSuffix}}']] as [string,string][]};
  const env={id:crypto.randomUUID(),name:'QA',variables:[{key:'regionSuffix',value:'',secret:false}]};
  const result=resolveHttpDraft(draft,env);
  assert.deepEqual(result.missing,[]);
  assert.equal(result.request.url,'https://example.test/private-key');
  assert.deepEqual(copyableCurl(draft,env).variables,['TOKEN_PREFIX']);
});
