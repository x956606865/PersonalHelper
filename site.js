const views = {
  workspace: ['项目空间', '前后端项目组的概览页面', '从项目组概览进入前端和后端，共用任务、文档和接口上下文。'],
  pinboard: ['便利贴墙', '深绿色便利贴墙上的照片和笔记', '把文字、照片和待办钉在一面墙上，拖动整理一天的灵感。'],
  documents: ['项目文档', '深色模式中的文档目录和阅读页面', '按目录阅读 Markdown，双击进入编辑，插入可以直接翻页的表格视图。'],
  api: ['接口调试', '项目接口的请求编辑器与查询参数', '按目录组织接口，切换环境调试请求，把变更记录留给项目成员和 Agent。'],
  tunnel: ['SSH 隧道', 'SSH 主机、认证和本地端口转发配置', '填写主机与转发端口，让常用隧道随工作台启动，在服务页查看监听状态。'],
};
const tabs = [...document.querySelectorAll('[role=tab]')];
const panel = document.querySelector('#preview');
function select(tab) {
  for (const item of tabs) {
    item.setAttribute('aria-selected', String(item === tab));
    item.tabIndex = item === tab ? 0 : -1;
  }
  const key = tab.dataset.view;
  const [title, alt, caption] = views[key];
  panel.setAttribute('aria-labelledby', tab.id);
  const button = panel.querySelector('.zoom');
  button.dataset.image = key;
  button.setAttribute('aria-label', '放大' + title + '截图');
  const screen = document.querySelector('#screen');
  screen.src = './assets/' + key + '.webp';
  screen.alt = alt;
  document.querySelector('#caption').textContent = caption;
}
for (const [i, tab] of tabs.entries()) {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', event => {
    const target = {ArrowRight: i+1, ArrowDown: i+1, ArrowLeft: i-1, ArrowUp: i-1, Home: 0, End: tabs.length-1}[event.key];
    if (target === undefined) return;
    event.preventDefault();
    const next = tabs[(target+tabs.length)%tabs.length];
    select(next);
    next.focus();
  });
}
const box = document.querySelector('#lightbox');
function openImage(key) {
  const [title, alt] = views[key];
  document.querySelector('#light-title').textContent = title;
  const image = document.querySelector('#light-image');
  image.src = './assets/' + key + '.webp';
  image.alt = alt;
  box.showModal();
}
document.querySelectorAll('.zoom').forEach(button => button.addEventListener('click', () => openImage(button.dataset.image)));
document.querySelector('.enlarge').addEventListener('click', () => openImage(panel.querySelector('.zoom').dataset.image));
document.querySelector('.close').addEventListener('click', () => box.close());
box.addEventListener('click', event => { if (event.target === box && (event.clientX < box.getBoundingClientRect().left || event.clientX > box.getBoundingClientRect().right || event.clientY < box.getBoundingClientRect().top || event.clientY > box.getBoundingClientRect().bottom)) box.close(); });
