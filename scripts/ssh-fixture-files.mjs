// Test only the exact files owned by this fixture. Other native dialogs keep their usual behavior.
export async function permitFixtureSshFiles(app,files) {
  await app.evaluate(({dialog},files)=>{
    const show=dialog.showMessageBox.bind(dialog);
    dialog.showMessageBox=(window,options)=>{
      if(options.message!=='允许 SSH 使用这些本机文件？')return show(window,options);
      const requested=options.detail.split('\n\n')[1]?.split('\n');
      if(!requested?.length || !requested.every(line=>files.some(path=>line.endsWith(' · '+path)))) {
        throw new Error('Unexpected SSH file in fixture dialog.');
      }
      return Promise.resolve({response:1,checkboxChecked:false});
    };
  },files);
}
