const views = {
  'project-mcp': ['项目 MCP', '项目 Agent 注入对话框中的 MCP 服务选择和规则差异', '分别选择文档、接口与数据库服务，核对将要写入项目的 Agent 规则。'],
  'ai-models': ['AI 服务', '设置中按能力绑定提供商和模型的界面', '集中管理模型和密钥，让对话、快速决策、图像生成等能力使用各自的模型。'],
  'api-workspace': ['接口调试', '订单接口的目录、查询参数与 JSON 响应', '从订单目录打开请求，调整筛选条件，直接查看状态码和格式化的 JSON 响应。'],
  'api-notes': ['接口变更记录', '查询订单列表接口关联的分页变更与修复文档', '这次分页变更涉及两份资料。从接口打开设计变更和 Bug 复盘，Agent 也能通过 MCP 查到它们。'],
  documents: ['项目文档', '深色模式中的文档目录和阅读页面', '按目录阅读 Markdown，也能让 Agent 按项目规则把仓库文档同步到工作台。'],
  'db-review': ['数据库审批', '更新审批卡展示订单号、状态字段、原值、新值和 SQL', '订单 42 的状态将从 pending 改为 ready。核对字段差异和 SQL，再批准或拒绝这一条更新。'],
  'db-sandbox': ['本地 DB 库', '本地 DB 库弹窗中的外部 AI 提示词模板与数据切片计划审批卡片', '从线上只读库克隆结构并按代码依赖只读切片，支持最小开发环境冷启动、Bug 增量补数据与秒级快照回滚。'],
  'api-sandbox': ['API 沙盒与收件箱', 'API 沙盒页面中的待审批 Mock 计划、虚拟邮件收件箱与 HTML 验证码渲染预览', '本地拦截第三方 HTTP/SDK、邮件与短信请求：内置 AWS/阿里云/腾讯云一键模板、HTML 渲染收件箱、短信气泡与有状态 CRUD Mock。'],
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
document.querySelector('.enlarge')?.addEventListener('click', () => openImage(panel.querySelector('.zoom').dataset.image));
document.querySelector('.close')?.addEventListener('click', () => box.close());
box?.addEventListener('click', event => { if (event.target === box && (event.clientX < box.getBoundingClientRect().left || event.clientX > box.getBoundingClientRect().right || event.clientY < box.getBoundingClientRect().top || event.clientY > box.getBoundingClientRect().bottom)) box.close(); });

// Multi-level documentation TOC: search filter, fold-all, mobile drawer, and ScrollSpy.
const guideSearch = document.querySelector('#guide-search');
const tocGroups = [...document.querySelectorAll('.toc-group')];
const tocLinks = [...document.querySelectorAll('.toc-link')];
const tocMeta = document.querySelector('#toc-search-meta');
const foldAllBtn = document.querySelector('.toc-fold-all');
const mobileToggle = document.querySelector('.toc-mobile-toggle');
const tocPanel = document.querySelector('#toc-panel');

if (tocLinks.length > 0) {
  const guideToc = document.querySelector('.guide-toc');
  const linkById = new Map(tocLinks.map(link => [link.getAttribute('href').slice(1), link]));
  let activeId = '';

  function setActiveToc(id) {
    if (!id || id === activeId) return;
    const active = linkById.get(id);
    if (!active) return;
    activeId = id;
    for (const link of tocLinks) {
      if (link === active) link.setAttribute('aria-current', 'true');
      else link.removeAttribute('aria-current');
    }
    if (!guideSearch?.value.trim()) {
      const parentGroup = active.closest('.toc-group');
      if (parentGroup && !parentGroup.open) parentGroup.open = true;
    }
    if (guideToc && window.innerWidth > 1024) {
      const tocRect = guideToc.getBoundingClientRect();
      const linkRect = active.getBoundingClientRect();
      const offsetTop = linkRect.top - tocRect.top + guideToc.scrollTop;
      const targetTop = Math.max(0, offsetTop - guideToc.clientHeight * 0.4);
      if (linkRect.top < tocRect.top + 88 || linkRect.bottom > tocRect.bottom - 24) {
        guideToc.scrollTop = targetTop;
      }
    }
  }

  function syncFoldButton() {
    if (!foldAllBtn) return;
    const anyOpen = tocGroups.some(group => !group.hidden && group.open);
    foldAllBtn.dataset.fold = anyOpen ? 'collapse' : 'expand';
    foldAllBtn.textContent = anyOpen ? '全部收起' : '全部展开';
  }

  foldAllBtn?.addEventListener('click', () => {
    const shouldOpen = foldAllBtn.dataset.fold === 'expand';
    for (const group of tocGroups) {
      if (!group.hidden) group.open = shouldOpen;
    }
    syncFoldButton();
  });

  for (const group of tocGroups) {
    group.addEventListener('toggle', syncFoldButton);
  }

  mobileToggle?.addEventListener('click', () => {
    const open = tocPanel.classList.toggle('is-open');
    mobileToggle.setAttribute('aria-expanded', String(open));
    const caret = mobileToggle.querySelector('.toc-toggle-caret');
    if (caret) caret.textContent = open ? '收起 ▴' : '展开 ▾';
  });

  for (const link of tocLinks) {
    link.addEventListener('click', event => {
      const id = link.getAttribute('href').slice(1);
      setActiveToc(id);
      if (window.innerWidth <= 1024 && tocPanel?.classList.contains('is-open')) {
        event.preventDefault();
        tocPanel.classList.remove('is-open');
        mobileToggle?.setAttribute('aria-expanded', 'false');
        const caret = mobileToggle?.querySelector('.toc-toggle-caret');
        if (caret) caret.textContent = '展开 ▾';
        history.replaceState(null, '', '#' + id);
        const target = document.getElementById(id);
        if (target) {
          const top = target.getBoundingClientRect().top + window.scrollY - 16;
          window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
        }
      }
    });
  }

  guideSearch?.addEventListener('input', () => {
    const query = guideSearch.value.trim().toLowerCase();
    let matched = 0;
    for (const group of tocGroups) {
      const summaryText = group.querySelector('summary')?.textContent.toLowerCase() || '';
      let groupMatched = 0;
      for (const link of group.querySelectorAll('.toc-link')) {
        const haystack = `${summaryText} ${link.textContent} ${link.dataset.keywords || ''}`.toLowerCase();
        const hit = !query || haystack.includes(query);
        link.hidden = !hit;
        if (hit) {
          groupMatched += 1;
          matched += 1;
        }
      }
      group.hidden = groupMatched === 0;
      if (query && groupMatched > 0) group.open = true;
    }
    if (tocMeta) {
      if (!query) {
        tocMeta.hidden = true;
        tocMeta.textContent = '';
      } else {
        tocMeta.hidden = false;
        tocMeta.textContent = matched > 0 ? `找到 ${matched} 项匹配目录` : '未找到匹配功能，换个关键词试试';
      }
    }
    syncFoldButton();
  });

  const docItems = [...document.querySelectorAll('.doc-item[id]')];
  if (docItems.length > 0) {
    let ticking = false;
    function updateActiveFromScroll() {
      ticking = false;
      const threshold = 180;
      let current = docItems[0].id;
      for (const item of docItems) {
        if (item.getBoundingClientRect().top <= threshold) current = item.id;
        else break;
      }
      setActiveToc(current);
    }
    const initialId = location.hash ? location.hash.slice(1) : docItems[0].id;
    setActiveToc(linkById.has(initialId) ? initialId : docItems[0].id);
    window.addEventListener('scroll', () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(updateActiveFromScroll);
      }
    }, { passive: true });
  }
}
