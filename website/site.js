const views = {
  'project-mcp': ['项目 MCP', '项目 Agent 注入对话框中的 MCP 服务选择和规则差异', '分别选择文档、接口与数据库服务，核对将要写入项目的 Agent 规则。'],
  'ai-models': ['AI 服务', '设置中按能力绑定提供商和模型的界面', '集中管理模型和密钥，让对话、快速决策、图像生成等能力使用各自的模型。'],
  'api-workspace': ['接口调试', '订单接口的目录、查询参数与 JSON 响应', '从订单目录打开请求，调整筛选条件，直接查看状态码和格式化的 JSON 响应。'],
  'api-notes': ['接口变更记录', '查询订单列表接口关联的分页变更与修复文档', '这次分页变更涉及两份资料。从接口打开设计变更和 Bug 复盘，Agent 也能通过 MCP 查到它们。'],
  documents: ['项目文档', '深色模式中的文档目录和阅读页面', '按目录阅读 Markdown，也能让 Agent 按项目规则把仓库文档同步到工作台。'],
  'db-review': ['数据库审批', '更新审批卡展示订单号、状态字段、原值、新值和 SQL', '订单 42 的状态将从 pending 改为 ready。核对字段差异和 SQL，再批准或拒绝这一条更新。'],
  'db-sandbox': ['本地 DB 库', '本地 DB 库弹窗中的外部 AI 提示词模板与数据切片计划审批卡片', '从线上只读库克隆结构并按代码依赖只读切片，支持最小开发环境冷启动、Bug 增量补数据与秒级快照回滚。'],
  'arch-db-access': ['AI 数据库访问架构图', 'AI 申请数据库访问的权限审批、临时角色签发、代理审计与逐条确认更新流程图', '', './assets/arch-db-access.svg'],
  'arch-local-db': ['自动构建本地 DB 库架构图', '自动构建本地 DB 库的声明式切片、只读结构克隆、向上外键补齐、增量补充与模板快照流程图', '', './assets/arch-local-db.svg'],
  terminal: ['终端与日志', '终端 Agent 引用 API 与 worker 的日志解释请求失败原因', '围绕一次请求追问容器日志，通过回答里的行引用回到原始输出。'],
  tables: ['多功能表格', '层级网格中的评分、进度和公式字段', '用不同字段和视图管理同一份项目数据，再把可翻页的视图放进文档。'],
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
for (const link of document.querySelectorAll('[data-show]')) {
  link.addEventListener('click', () => select(document.getElementById('tab-' + link.dataset.show)));
}
const box = document.querySelector('#lightbox');
function assetSrc(key) {
  return views[key][3] || './assets/' + key + '.webp';
}
function openImage(key) {
  const [title, alt] = views[key];
  document.querySelector('#light-title').textContent = title;
  const image = document.querySelector('#light-image');
  image.src = assetSrc(key);
  image.alt = alt;
  box.showModal();
}
document.querySelectorAll('.zoom').forEach(button => button.addEventListener('click', () => openImage(button.dataset.image)));
document.querySelector('.enlarge').addEventListener('click', () => openImage(panel.querySelector('.zoom').dataset.image));
document.querySelector('.close').addEventListener('click', () => box.close());
box.addEventListener('click', event => { if (event.target === box && (event.clientX < box.getBoundingClientRect().left || event.clientX > box.getBoundingClientRect().right || event.clientY < box.getBoundingClientRect().top || event.clientY > box.getBoundingClientRect().bottom)) box.close(); });
