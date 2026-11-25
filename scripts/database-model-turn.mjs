export async function runDatabaseModelTurn({prompt,model,messages,tools,client,phase,events,review}){
  messages.push({role:'user',content:prompt});events.push({phase,prompt});
  for(let turn=1;turn<=20;turn++){
    const response=await fetch('http://127.0.0.1:51962/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,messages,tools,temperature:0,max_tokens:3200})});
    if(!response.ok)throw new Error('模型请求失败 '+response.status+' '+(await response.text()).slice(0,300));
    const reply=(await response.json()).choices[0].message;
    messages.push({role:'assistant',content:reply.content||null,...(reply.tool_calls?.length?{tool_calls:reply.tool_calls}:{})});
    if(reply.content)events.push({phase,turn,answer:reply.content});
    if(!reply.tool_calls?.length)return;
    for(const tool of reply.tool_calls){
      const name=tool.function.name,args=JSON.parse(tool.function.arguments);
      const res=await client.callTool({name,arguments:args}),raw=res.content[0].text;
      const result=res.isError?raw:JSON.parse(raw);
      events.push({phase,turn,name,args,ok:!res.isError,result});
      console.log('MODEL',phase,turn,name,res.isError?'error':'ok');
      if(!res.isError)await review(name,args,result);
      messages.push({role:'tool',tool_call_id:tool.id,content:raw});
    }
  }
  throw new Error('模型在 20 轮工具调用后仍未结束本轮回答。');
}
