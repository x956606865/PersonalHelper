import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {apple,dragFromFinder} from './terminal-drop-smoke.mjs';

export async function verifyFolderUpload({app,page,panel,pane,root,shots,cwd,connect,qa,prod}){
  const local=root+'/dist',remote=cwd+'/dist';
  const files={'.manifest':'build=42\n','index.html':'<title>订单</title>\n','assets/app.js':'export const build = 42;\n',
    "assets/静态 文件/图'片.bin":Buffer.from([0,255,42,10])};
  const empty='assets/empty',collision='assets/app.js',original='B original · preserve\n';
  for(const [name,contents] of Object.entries(files)){
    await mkdir(path.dirname(local+'/'+name),{recursive:true});await writeFile(local+'/'+name,contents);
  }
  await mkdir(local+'/'+empty);
  prod.run('mkdir','-p',remote+'/assets');prod.put(remote+'/'+collision,original);
  prod.run('chown','-R','tester:tester',remote);
  const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
  const remoteHash=(h,file)=>h.run('sha256sum',file).split(' ')[0];
  const tree=h=>h.run('find',remote).split('\n').map(name=>name.slice(remote.length)).sort();
  const expected=['','/assets','/assets/静态 文件','/'+empty,...Object.keys(files).map(n=>'/'+n)].sort();
  const initialB=tree(prod);
  assert.deepEqual(initialB,['','/assets','/'+collision]);
  const stamps=(h,names)=>Object.fromEntries(names.map(n=>[n,h.run('stat','-c','%i:%Y',remote+'/'+n)]));
  const win=await app.browserWindow(page),area=await app.evaluate(({screen})=>screen.getPrimaryDisplay().workArea);
  const width=Math.min(1080,Math.max(720,area.width-350));
  await win.evaluate((w,b)=>{w.setBounds(b);w.setAlwaysOnTop(true);},
    {x:area.x+area.width-width,y:area.y+20,width,height:Math.min(area.height-30,780)});
  let finder;
  try{
    finder=await apple(`on run argv
      tell application "Finder"
        set win to make new Finder window to (POSIX file (item 1 of argv) as alias)
        set current view of win to list view
        set bounds of win to {24, 80, 363, 460}
        activate
        return id of win as text
      end tell
    end run`,root);
    const button=name=>panel.getByRole('button',{name,exact:true});
    async function drop(h) {
      await connect(h.alias);
      const box=await pane.boundingBox(),content=await win.evaluate(w=>w.getContentBounds());
      const x=Math.round(box.x+box.width*.65),y=Math.round(box.y+box.height*.55);
      await dragFromFinder(finder,[local],{x:content.x+x,y:content.y+y});
      await panel.waitFor();
      assert.match(await panel.locator('header').innerText(),new RegExp(h.alias,'i'));
      assert.equal(await panel.locator('.ssh-upload-destination').innerText(),cwd);
      assert.equal(await panel.locator('.ssh-upload-files>div').count(),5);
    }
    await drop(qa);
    assert.equal(await panel.locator('.ssh-upload-files small').count(),0);
    qa.run('test','!','-e',remote);
    await button('上传').click();await panel.waitFor({state:'hidden'});
    assert.deepEqual(tree(qa),expected);
    const firstA=stamps(qa,Object.keys(files));
    await drop(prod);
    const marked=panel.locator('.ssh-upload-files>div:has(small)');
    assert.equal(await marked.count(),1);assert.ok((await marked.innerText()).includes(collision));
    assert.deepEqual(tree(prod),initialB);assert.equal(remoteHash(prod,remote+'/'+collision),hash(original));
    await panel.screenshot({path:shots+'/preview.png',animations:'disabled'});
    await button('上传').click();await button('重试未上传项').waitFor();
    const pending=await panel.locator('.ssh-upload-files>div>span').allTextContents();
    assert.deepEqual(pending,['dist/'+collision]);assert.deepEqual(tree(prod),expected);
    const unaffected=Object.keys(files).filter(n=>n!==collision),firstB=stamps(prod,unaffected);
    assert.equal(remoteHash(prod,remote+'/'+collision),hash(original));
    await panel.screenshot({path:shots+'/retry.png',animations:'disabled'});
    prod.run('mv',remote+'/'+collision,cwd+'/kept-original.js');
    await button('重试未上传项').click();await panel.waitFor({state:'hidden'});
    assert.deepEqual(stamps(qa,Object.keys(files)),firstA);assert.deepEqual(stamps(prod,unaffected),firstB);
    assert.equal(remoteHash(prod,cwd+'/kept-original.js'),hash(original));
    const hashes=[];
    for(const n of Object.keys(files)){
      const source=hash(await readFile(local+'/'+n)),a=remoteHash(qa,remote+'/'+n),b=remoteHash(prod,remote+'/'+n);
      assert.equal(a,source);assert.equal(b,source);hashes.push({path:n,source,qa:a,prod:b});
    }
    assert.deepEqual(tree(qa),expected);assert.deepEqual(tree(prod),expected);
    const evidence={drop:'Finder mouse drag',cwd,tree:expected,pending,
      originalPreservedSha256:hash(original),unchangedStamps:{qa:firstA,prod:firstB},hashes};
    await writeFile(shots+'/verified.json',JSON.stringify(evidence,null,2)+'\n');console.log(JSON.stringify(evidence));
  }finally{
    if(finder)await apple('on run argv\ntell application "Finder" to close Finder window id (item 1 of argv as integer)\nend run',finder);
    await win.evaluate(w=>w.setAlwaysOnTop(false));
  }
}
