(function () {
  'use strict';
  const paths = {
    home:'M3 10.5 12 3l9 7.5V21h-6v-7H9v7H3Z', calendar:'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Zm2-3v6M17 2v6M3 11h18',
    book:'M4 3h12a3 3 0 0 1 3 3v15H6a3 3 0 0 1 0-6h13M4 3v15M8 7h7M8 10h5', history:'M3 11a9 9 0 1 1 3 7M3 4v7h7M12 7v6l4 2',
    note:'M5 3h14v13l-5 5H5ZM14 21v-5h5M8 7h8M8 11h6', settings:'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8ZM9 3h6l.8 3 2.4 1.4 2.8-.8 2 4.4-2.3 2 .1 2.8 1.7 2.2-3.5 3-2.5-1.4-2.4 1.4H9l-.8-2.6-2.4-1.4-3 1-2-4.2L3 12l-.1-2.8L1 7l4-3 2.3 2Z',
    backup:'M12 16V3m-4 4 4-4 4 4M4 12v8h16v-8', plus:'M12 5v14M5 12h14', close:'m6 6 12 12M6 18 18 6', menu:'M4 6h16M4 12h16M4 18h16',
    left:'m14 6-6 6 6 6', right:'m10 6 6 6-6 6', up:'M12 19V5m-6 6 6-6 6 6', chevron:'m6 9 6 6 6-6', pin:'M14 3h7v7M21 3l-8 8M3 6v15h15v-8',
    resize:'M7 17 17 7M11 7h6v6M7 11v6h6', edit:'m15 4 5 5M4 15 15 4a3.5 3.5 0 0 1 5 5L9 20H4Z',
    trash:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7', check:'m5 12 4 4L19 6', spark:'m12 3 2.8 6.2L21 12l-6.2 2.8L12 21l-2.8-6.2L3 12l6.2-2.8Z', clock:'M12 7v6l4 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  };
  const icon = name => `<svg class="mi-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[name] || paths.spark}"/></svg>`;
  window.MioraUI = {icon};
  const isHome = Boolean(document.getElementById('workspace'));
  const links = [['today','home','我的一天'],['resume','note','我的简历'],['practice','book','每日十题'],['history','history','作答记录'],['notes','note','学习笔记']];
  const brand = '<span class="brand-orb"><img src="assets/miora-sphere.jpg" width="35" height="35" alt=""></span><span class="wordmark">miora</span>';
  const aside = document.createElement('aside'); aside.className = 'app-sidebar'; aside.id = 'app-sidebar'; aside.setAttribute('aria-label','主导航');
  aside.innerHTML = `<a class="brand" href="index.html#today" aria-label="miora 首页">${brand}</a><nav class="app-nav">${links.map(([key,symbol,label]) => `<a href="index.html#${key}" data-view-link="${key}">${icon(symbol)}<span>${label}</span></a>`).join('')}</nav><div class="sidebar-bottom"><button class="sidebar-action" type="button" data-shell="settings">${icon('settings')}模型设置</button><a class="sidebar-action" href="index.html#backup" data-view-link="backup">${icon('backup')}数据备份</a></div>`;
  const mobile = document.createElement('header'); mobile.className = 'app-mobilebar';
  mobile.innerHTML = `<button class="icon-button" type="button" aria-label="打开导航" aria-expanded="false" aria-controls="app-sidebar">${icon('menu')}</button><a class="brand" href="index.html#today">${brand}</a>`;
  const shade = document.createElement('div'); shade.className = 'nav-shade'; shade.hidden = true;
  document.body.prepend(mobile); document.body.prepend(aside); document.body.append(shade);
  const toggle = mobile.querySelector('button');
  const resumeToggle = document.getElementById('resume-nav-toggle');
  const mobileLayout = matchMedia('(max-width:760px)');
  const resumeNavKey = 'miora-resume-nav-collapsed';
  let resumeNavCollapsed = false;
  try { resumeNavCollapsed = localStorage.getItem(resumeNavKey) === 'true'; } catch {}
  function updateResumeNav(animate = false) {
    const available = document.body.classList.contains('resume-view') && !mobileLayout.matches;
    const collapsed = available && resumeNavCollapsed;
    document.body.classList.toggle('resume-nav-motion',animate);
    document.body.classList.toggle('resume-nav-collapsed',collapsed);
    for (const child of aside.children) child.inert = collapsed;
    if (!resumeToggle) return;
    const label = collapsed ? '展开左侧导航' : '收起左侧导航';
    resumeToggle.hidden = !available;
    resumeToggle.setAttribute('aria-expanded',String(!collapsed));
    resumeToggle.setAttribute('aria-label',label);
    resumeToggle.title = label;
    resumeToggle.innerHTML = icon(collapsed ? 'right' : 'left');
  }
  if (resumeToggle) resumeToggle.onclick = event => {
    resumeNavCollapsed = !resumeNavCollapsed;
    try { localStorage.setItem(resumeNavKey,String(resumeNavCollapsed)); } catch {}
    updateResumeNav(event.detail > 0);
  };
  function closeNav() { document.body.classList.remove('nav-open'); shade.hidden = true; toggle.setAttribute('aria-expanded','false'); aside.removeAttribute('aria-modal'); aside.removeAttribute('role'); document.querySelector('main').inert=false; document.querySelector('.agent-dock')?.removeAttribute('inert'); }
  toggle.onclick = () => {const on = !document.body.classList.contains('nav-open'); closeNav(); if (on) {document.body.classList.add('nav-open'); shade.hidden = false; toggle.setAttribute('aria-expanded','true'); aside.setAttribute('role','dialog'); aside.setAttribute('aria-modal','true'); document.querySelector('main').inert=true; document.querySelector('.agent-dock')?.setAttribute('inert',''); aside.querySelector('a').focus();}};
  shade.onclick = closeNav;
  aside.querySelector('[data-shell=settings]').onclick = () => {closeNav(); window.dispatchEvent(new Event('miora-open-settings'));};
  function route() {
    const key = isHome ? location.hash.slice(1) || 'today' : 'practice';
    const selected = [...links.map(x=>x[0]),'backup'].includes(key) ? key : 'today';
    document.querySelectorAll('[data-view-link]').forEach(a => {if (a.dataset.viewLink === selected) a.setAttribute('aria-current','page'); else a.removeAttribute('aria-current');});
    if (isHome) {
      document.body.classList.toggle('resume-view',selected === 'resume');
      updateResumeNav();
      document.querySelectorAll('[data-view]').forEach(p => p.hidden = p.dataset.view !== selected);
      document.getElementById('view-title').textContent = links.find(x=>x[0] === selected)?.[2] || '数据备份';
      document.title = 'miora · ' + document.getElementById('view-title').textContent;
      window.dispatchEvent(new CustomEvent('miora-view-change',{detail:{view:selected}}));
    }
    closeNav();
  }
  if (isHome) aside.addEventListener('click', e => {const link = e.target.closest('[data-view-link]'); if (link) {e.preventDefault(); location.hash = link.dataset.viewLink;}});
  if (isHome) document.querySelector('.skip-link').onclick=e=>{e.preventDefault();document.getElementById('workspace').focus();};
  window.addEventListener('hashchange', route); route();
  if (resumeToggle) mobileLayout.addEventListener('change',() => updateResumeNav());
  window.addEventListener('resize', () => {if (innerWidth > 760) closeNav();});
  document.addEventListener('keydown', e => {
    if (!document.body.classList.contains('nav-open')) return;
    if (e.key === 'Escape') {closeNav(); toggle.focus();}
    if (e.key === 'Tab') {
      const targets = [...aside.querySelectorAll('a,button')], first=targets[0], last=targets.at(-1);
      if (e.shiftKey && document.activeElement === first) {e.preventDefault();last.focus();}
      else if (!e.shiftKey && document.activeElement === last) {e.preventDefault();first.focus();}
    }
  });
})();
