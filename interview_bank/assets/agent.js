(function () {
  'use strict';
  const S = DailyStorage, escape = DailyHighlight.escape;
  const home = document.getElementById('agent-home');
  const issue = typeof SHEET_DATE !== 'undefined' ? SHEET_DATE : '';
  let questionId = '', sessionId = '', runId = '', busy = false, settings = {profiles:[],activeProfileId:null};
  let messages = [], current = null, previousFocus = null, notesMode = false, resetAfterRun = false;
  const root = home || document.createElement('aside');
  if (!home) {root.id = 'agent-drawer';document.body.append(root);}
  root.classList.add('agent-root', 'agent-dock'); root.setAttribute('aria-label','miora 学习助手');
  const icon = window.MioraUI.icon;
  const overlay = document.createElement('div'); overlay.className = 'agent-overlay';overlay.hidden = true;
  const dockTarget = document.createElement('div');
  dockTarget.className = 'agent-dock-target';
  dockTarget.textContent = '停靠右侧';
  dockTarget.hidden = true;
  dockTarget.setAttribute('aria-hidden','true');
  document.body.append(overlay,dockTarget);
  root.innerHTML = `
    <button class="agent-orb" type="button" data-action="restore" aria-label="打开 miora 输入框" aria-describedby="agent-move-help" title="点击打开输入框，也可直接拖动" hidden>
      <span class="agent-orb-glyph" aria-hidden="true"></span>
    </button>
    <div class="agent-card">
    <div class="agent-panel">
      <div class="agent-dockbar" role="group" tabindex="0" aria-label="移动 miora 助手" aria-describedby="agent-move-help" title="拖动空白处可移动助手">
        <span class="agent-brand">
          <button class="brand-orb agent-logo-button" type="button" data-action="minimize" aria-label="收起成 miora 圆球" title="收起成圆球"><img src="assets/miora-sphere.jpg" width="24" height="24" draggable="false" alt=""></button>
          <span>miora</span>
        </span>
        <div class="agent-actions">
          <button class="icon-button" data-action="expand" type="button" aria-label="展开对话" title="展开对话" aria-expanded="false">${icon('chevron')}</button>
          <button class="icon-button agent-resize" type="button" aria-label="调整对话框大小" aria-describedby="agent-resize-help" title="斜向拖动调整大小">${icon('resize')}</button>
        </div>
      </div>
    <div class="agent-head"><h2 class="agent-title">一起把问题想清楚</h2><button class="agent-button" data-action="settings" type="button">模型设置</button></div>
    <div class="agent-session-tools"><select aria-label="历史对话" data-part="sessions"><option value="">新对话</option></select><button class="agent-button" data-action="new" type="button">新对话</button><button class="agent-button" data-action="notes" type="button">笔记</button><button class="agent-button" data-action="delete" type="button" aria-label="删除当前对话">删除</button></div>
    <p class="agent-context" data-part="context"></p><div class="agent-messages" data-part="messages" aria-label="对话内容" tabindex="0"></div>
    <div class="agent-model-label" data-part="model"></div>
    <div class="agent-options"><label>讲解方式 <select data-part="mode" aria-label="讲解方式"><option value="hint">启发式提示</option><option value="explain">完整解析 · 进入对照</option></select></label><label><input data-part="history" type="checkbox">读取历史作答</label><label><input data-part="web" type="checkbox">服务商联网</label></div>
    </div>
    <form class="agent-compose">
    <textarea class="agent-input" data-part="input" aria-label="向 Agent 提问" placeholder="问问 miora，让准备更有方向…" rows="1" maxlength="12000"></textarea>
    <div class="agent-compose-bottom"><span class="agent-status" data-part="status" role="status" aria-live="polite"></span><div class="agent-actions"><button class="agent-button" data-action="stop" type="button" hidden>停止</button><button class="agent-button primary agent-send" data-part="send" type="submit" aria-label="发送">${icon('up')}</button></div></div></form></div>
    <span id="agent-move-help" hidden>直接拖动圆球或顶栏空白处。拖到屏幕右侧中部可停靠。用方向键移动，End 停靠，Home 回到浮动位置。</span>
    <span id="agent-resize-help" hidden>拖动调整对话区的宽和高，输入框只跟随宽度。也可用方向键调整，按 Enter 恢复默认大小。</span>`;
  const find = key => root.querySelector(`[data-part="${key}"]`);
  let statusTimer;
  const status = (text, kind = 'error') => {clearTimeout(statusTimer);find('status').textContent = text; find('status').dataset.kind = kind;if(text && kind==='action')statusTimer=setTimeout(()=>status(''),3500);};
  const scope = () => questionId ? 'question:' + issue + ':' + questionId : issue ? 'issue:' + issue : 'global';
  const activeProfile = () => settings.profiles.find(p => p.id === settings.activeProfileId);
  function safeUrl(value) {try {const u = new URL(value);return ['http:','https:'].includes(u.protocol) && !u.username && !u.password ? u.href : '';}catch{return '';}}
  function prose(text) {
    return String(text).split(/(```[\s\S]*?```)/g).map(part => {
      if (part.startsWith('```')) return '<pre><code>' + escape(part.replace(/^```[^\n]*\n?/, '').replace(/```$/, '')) + '</code></pre>';
      return escape(part).replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, address) => {
        const decoded = address.replace(/&amp;/g,'&'); const url = safeUrl(decoded);
        return url ? `<a href="${escape(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
      }).replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>').replace(/`([^`\n]+)`/g,'<code>$1</code>').replace(/^#{1,4}\s+(.+)$/gm,'<strong>$1</strong>');
    }).join('');
  }
  function contextLabel() {
    const q = questionId && document.querySelector(`.q[data-id="${CSS.escape(questionId)}"] .q-title`);
    find('context').textContent = questionId ? (q?.textContent || '') : '';
    find('mode').disabled = !questionId;
    if (!questionId) find('mode').value = 'explain';
  }
  function renderMessages() {
    const area = find('messages');
    if (!messages.length) {
      area.innerHTML = `<div class="agent-welcome"><h3>${questionId ? '从一个提示开始。' : '今天，想把什么学明白？'}</h3><p>${questionId ? '当前题和已保存作答会作为上下文。完整解析会同步进入对照状态。' : '配置模型后，从题库、历史作答和服务商联网资料中寻找答案。'}</p><div class="agent-starters">${(questionId ? ['先给我一点提示','分析我的作答遗漏了什么','用一个例子讲清这道题'] : ['RAG 和微调应该怎样选择？','根据我的历史作答给出复习建议','解释 Function Calling 的执行过程']).map(t => `<button type="button" class="agent-button" data-prompt="${escape(t)}">${escape(t)}</button>`).join('')}</div></div>`;
      return;
    }
    area.innerHTML = messages.map((m, i) => {
      const meta = m.meta || {}, sources = meta.sources || [];
      return `<article class="agent-message ${m.role}"><div class="agent-message-label">${m.role === 'user' ? '你' : '学习 Agent'}</div><div class="agent-prose">${m.role === 'user' ? escape(m.content) : prose(m.content)}</div>` +
        (meta.error ? `<div class="agent-error">${escape(meta.error)}</div>` : '') +
        (sources.length ? `<div class="agent-sources"><strong>服务商返回的网络来源</strong>${sources.filter(s => safeUrl(s.url)).map(s => `<a href="${escape(safeUrl(s.url))}" target="_blank" rel="noopener noreferrer">${escape(s.title || s.url)}</a>`).join('')}</div>` : '') +
        (meta.sourceWarning ? `<p class="agent-status">${escape(meta.sourceWarning)}</p>` : '') +
        (m.role === 'assistant' && m.content && !m.pending ? `<div class="agent-message-tools"><button class="agent-button" type="button" data-copy="${i}">复制</button><button class="agent-button" type="button" data-note="${i}">保存为学习笔记</button></div>` : '') + '</article>';
    }).join('');
    area.scrollTop = area.scrollHeight;
  }
  async function sessions() {
    const list = await S.api('agent/sessions?scope=' + encodeURIComponent(scope()));
    find('sessions').innerHTML = '<option value="">新对话</option>' + list.map(s => `<option value="${escape(s.id)}">${escape(s.title)}</option>`).join('');
    find('sessions').value = sessionId || '';
  }
  function fresh() {sessionId = '';messages = [];notesMode = false;renderMessages();find('sessions').value = '';status('');}
  async function loadSettings() {
    settings = await S.api('agent/settings');
    const p = activeProfile();
    find('model').textContent = p ? `${p.name}` : '在模型设置中连接你的模型';
    return settings;
  }
  function lock(on) {
    busy = on;find('send').disabled = on;find('sessions').disabled = on;
    root.querySelector('[data-action="new"]').disabled = on;
    root.querySelector('[data-action="notes"]').disabled = on;
    root.querySelector('[data-action="delete"]').disabled = on;
    root.querySelector('[data-action="stop"]').hidden = !on;
    find('mode').disabled = on || !questionId;find('history').disabled = on;find('web').disabled = on;
  }
  async function send(event) {
    event?.preventDefault();
    if (busy) return;
    const text = find('input').value.trim();if (!text) return;
    if (!activeProfile()) {openSettings();status('先保存一个模型配置，即可开始对话。');return;}
    lock(true);notesMode = false;
    let responseStarted = false;
    try {
      if (questionId) await window.DailyPracticeAgent.context(questionId,find('mode').value === 'explain');
      messages.push({role:'user',content:text});
      current = {role:'assistant',content:'',meta:{trace:[],sources:[],mode:find('mode').value},pending:true};messages.push(current);
      setExpanded(true);find('input').value = '';renderMessages();status('正在思考…', 'progress');
      const response = await fetch('/api/agent/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:text,sessionId,issue,questionId,
        mode:find('mode').value,includeHistory:find('history').checked,web:find('web').checked})});
      if (!response.ok) {const error = await response.json();throw new Error(error.error || '请求失败');}
      responseStarted = true;
      const reader = response.body.getReader(), decoder = new TextDecoder();let buffer = '';
      function consume(raw) {
        if (!raw.trim()) return;
        const event = JSON.parse(raw);
        if (event.type === 'start') {sessionId = event.sessionId;runId = event.runId;}
        if (event.type === 'status') current.meta.trace.push(event);
        if (event.type === 'tool') current.meta.trace.push(event);
        if (event.type === 'delta') {current.content += event.text;renderMessages();}
        if (event.type === 'sources') {current.meta.sources = event.sources;current.meta.sourceWarning = event.warning;renderMessages();}
        if (event.type === 'error') {current.meta.error = event.message;status(event.message);renderMessages();}
        if (event.type === 'saved') status('');
      }
      while (true) {
        const {done,value} = await reader.read();if (done) break;
        buffer += decoder.decode(value,{stream:true});let index;
        while ((index = buffer.indexOf('\n')) >= 0) {consume(buffer.slice(0,index));buffer = buffer.slice(index+1);}
      }
      buffer += decoder.decode();if (buffer.trim()) consume(buffer);
      await sessions();
    } catch (error) {
      status(error.message);
      if (current?.pending) {current.meta.error = error.message;renderMessages();}
      if (!responseStarted && !messages.length) find('input').value = text;
    } finally {
      if (current) current.pending = false;runId = '';lock(false);renderMessages();
      if (resetAfterRun) {resetAfterRun = false;fresh();find('mode').value = 'hint';status('已开始新一轮，上一轮 Agent 对话保存在历史中。');}
    }
  }
  root.querySelector('form').addEventListener('submit',send);
  find('input').addEventListener('keydown',event => {
    if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return;
    event.preventDefault();if (event.isComposing || event.keyCode === 229 || event.repeat) return;
    if (!busy) root.querySelector('form').requestSubmit();
  });
  find('sessions').onchange = async () => {
    if (busy) return;
    sessionId = find('sessions').value;notesMode = false;
    if (!sessionId) return fresh();
    try {
      messages = await S.api('agent/messages?session=' + encodeURIComponent(sessionId));
      if (questionId && messages.some(m => m.role === 'assistant' && m.meta.mode === 'explain' && m.content)) {
        await window.DailyPracticeAgent.context(questionId,true);find('mode').value = 'explain';
      }
      renderMessages();status('');
    } catch (e) {status(e.message);}
  };
  root.addEventListener('click',async event => {
    const button = event.target.closest('button');if (!button) return;
    const action = button.dataset.action;
    try {
      if (action === 'settings') openSettings();
      if (action === 'expand') {
        setExpanded(!expanded);
        if (expandControl.hidden) find('input').focus({preventScroll:true});
      }
      if (action === 'minimize') minimize();
      if (action === 'restore') {
        if (suppressOrbClick && (event.detail || event.pointerType)) return;
        setExpanded(false);
        find('input').focus({preventScroll:true});
      }
      if (action === 'new') fresh();
      if (action === 'delete' && sessionId && !busy && confirm('删除当前对话及其消息？已保存的学习笔记和面试作答会保留。')) {
        await S.api('agent/delete-session',{method:'POST',body:JSON.stringify({id:sessionId})});fresh();await sessions();status('当前对话已删除');
      }
      if (action === 'close') closeDrawer();
      if (action === 'stop' && runId) {status('正在停止生成…');await S.api('agent/cancel',{method:'POST',body:JSON.stringify({id:runId})});}
      if (action === 'notes' && !busy) {
        notesMode = !notesMode;
        if (!notesMode) return renderMessages();
        const notes = await S.api('agent/notes?question=' + encodeURIComponent(questionId));
        find('messages').innerHTML = '<div class="agent-notes"><h3>最近学习笔记</h3>' + (notes.length ? notes.map(n => `<details class="agent-note"><summary>${escape(new Date(n.created_at).toLocaleString('zh-CN'))} · ${escape(n.qid || '全局')}</summary><pre>${escape(n.content)}</pre></details>`).join('') : '<p>还没有笔记。讲解完成后可点击“保存为学习笔记”。</p>') + '</div>';
      }
      if (button.dataset.prompt) {find('input').value = button.dataset.prompt;if (button.dataset.prompt.includes('历史作答')) find('history').checked = true;find('input').focus();}
      if (button.dataset.copy != null) {await navigator.clipboard.writeText(messages[Number(button.dataset.copy)].content);status('已复制讲解','action');}
      if (button.dataset.note != null) {
        await S.api('agent/notes',{method:'POST',body:JSON.stringify({issue,questionId,content:messages[Number(button.dataset.note)].content})});
        status('已保存为学习笔记','action');
      }
    } catch (error) {status(error.message);}
  });

  const dialog = document.createElement('dialog');dialog.className = 'agent-settings';dialog.setAttribute('aria-labelledby','agent-settings-title');
  dialog.innerHTML = `<div class="agent-head" style="padding:0"><h2 id="agent-settings-title">模型与联网设置</h2><button class="agent-button" type="button" data-setting="close">关闭</button></div>
    <p class="agent-description">使用你自己的 OpenAI 兼容服务。密钥在本机按 Windows 账户加密保存，留空可保留已有密钥。</p>
    <div class="agent-session-tools" style="padding:0 0 16px"><select data-setting="profiles" aria-label="模型配置"></select><button class="agent-button" data-setting="new" type="button">新增配置</button></div>
    <form><div class="agent-fields"><label>配置名称<input name="name" required maxlength="100" placeholder="例如：我的学习模型"></label><label>接口协议<select name="protocol"><option value="chat-completions">Chat Completions</option><option value="responses">Responses</option></select></label>
    <label class="wide">Base URL<input name="baseUrl" type="url" required placeholder="https://你的服务地址/v1"></label><label class="wide">模型名称<input name="model" required maxlength="256" placeholder="填写你的接口实际支持的模型 ID"></label>
    <label class="wide">API Key<span class="agent-key-row"><input name="apiKey" type="password" autocomplete="new-password" placeholder="首次保存时填写"><button class="agent-button" type="button" data-setting="reveal" aria-pressed="false">显示</button></span></label>
    <label class="wide">服务商原生联网参数<select name="webMode"></select></label></div>
    <p class="agent-description">联网完全由此模型服务提供。Chat 接口可选择 web_search_options 或服务商支持的 enable_search；Responses 使用 web_search。没有返回联网执行记录或来源时，会明确提示无法验证。</p>
    <footer><button class="agent-button primary" type="submit">保存并使用</button><button class="agent-button" type="button" data-test="connection">检测连接</button><button class="agent-button" type="button" data-test="tools">检测工具调用</button><button class="agent-button" type="button" data-test="web">检测联网</button></footer></form>
    <p class="agent-description">检测会向配置的模型服务发起真实请求，可能消耗该服务的额度。</p><div class="agent-capabilities" data-setting="capabilities"></div><p class="agent-status" data-setting="status" role="status"></p>
    <footer><button class="agent-button" type="button" data-setting="export">导出会话与笔记</button><button class="agent-button danger" type="button" data-setting="delete-profile">删除此配置</button></footer>`;
  document.body.append(dialog);
  const field = name => dialog.querySelector(`[name="${name}"]`), setting = name => dialog.querySelector(`[data-setting="${name}"]`);
  let editingId = null;
  function webOptions(preferred) {
    const values = field('protocol').value === 'responses' ? [['web_search','web_search · Responses 原生工具']] : [['web_search_options','web_search_options · 搜索模型'],['enable_search','enable_search · 服务商扩展参数']];
    field('webMode').innerHTML = values.map(([v,label]) => `<option value="${v}">${label}</option>`).join('');
    if (values.some(([v]) => v === preferred)) field('webMode').value = preferred;
  }
  function caps() {
    const p = settings.profiles.find(p => p.id === editingId);
    setting('capabilities').innerHTML = [['connection','普通回答'],['tools','工具调用'],['web','原生联网']].map(([key,label]) => {
      const c = p?.capabilities?.[key], state = c?.status || '';
      return `<div class="agent-capability" data-state="${escape(state)}"><strong>${label} · ${state === 'supported' ? '已验证' : state === 'unsupported' ? '不支持或失败' : state === 'unverified' ? '未能验证' : '尚未检测'}</strong><small>${escape(c?.message || '保存配置后可检测')}</small></div>`;
    }).join('');
    dialog.querySelectorAll('[data-test]').forEach(b => b.disabled = !editingId);
    setting('delete-profile').disabled = !editingId || busy;
  }
  function editProfile(id) {
    const p = settings.profiles.find(p => p.id === id);editingId = p?.id || null;
    field('name').value = p?.name || '';field('baseUrl').value = p?.baseUrl || '';field('model').value = p?.model || '';
    field('protocol').value = p?.protocol || 'chat-completions';webOptions(p?.webMode);
    field('apiKey').value = '';field('apiKey').type = 'password';field('apiKey').placeholder = p?.keyConfigured ? '已加密保存，留空保留' : '首次保存时填写';
    setting('reveal').textContent = '显示';setting('reveal').setAttribute('aria-pressed','false');
    setting('profiles').innerHTML = '<option value="">新配置</option>' + settings.profiles.map(p => `<option value="${escape(p.id)}">${escape(p.name)}</option>`).join('');
    setting('profiles').value = editingId || '';caps();setting('status').textContent = '';
  }
  async function openSettings() {
    try {await loadSettings();editProfile(settings.activeProfileId);dialog.showModal();}catch(e){status(e.message);}
  }
  field('protocol').onchange = () => webOptions();
  setting('profiles').onchange = async () => {
    const id = setting('profiles').value;
    try {if (id) {await S.api('agent/activate',{method:'POST',body:JSON.stringify({id})});await loadSettings();}editProfile(id);}catch(e){setting('status').textContent = e.message;}
  };
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();const save = dialog.querySelector('[type="submit"]');save.disabled = true;
    try {
      const data = Object.fromEntries(new FormData(event.target));data.id = editingId;
      settings = await S.api('agent/settings',{method:'POST',body:JSON.stringify(data)});
      editProfile(settings.activeProfileId);await loadSettings();setting('status').textContent = '配置已保存并启用，API Key 不会回传到页面。';
    } catch(e) {setting('status').textContent = e.message;}finally{save.disabled = false;}
  };
  dialog.addEventListener('click',async event => {
    const button = event.target.closest('button');if (!button) return;
    const action = button.dataset.setting;
    if (action === 'close') dialog.close();
    if (action === 'new') editProfile(null);
    if (action === 'delete-profile' && editingId && !busy && confirm('删除此模型配置及保存的 API Key？会话和学习笔记会保留。')) {
      try {settings = await S.api('agent/delete-profile',{method:'POST',body:JSON.stringify({id:editingId})});await loadSettings();editProfile(settings.activeProfileId);setting('status').textContent = '模型配置与密钥已删除';}
      catch(e){setting('status').textContent = e.message;}
    }
    if (action === 'reveal') {const reveal = field('apiKey').type === 'password';field('apiKey').type = reveal ? 'text' : 'password';button.textContent = reveal ? '隐藏' : '显示';button.setAttribute('aria-pressed',String(reveal));}
    if (action === 'export') {try{S.download(await S.api('agent/export'),'daily10-agent-backup.json');}catch(e){setting('status').textContent = e.message;}}
    if (button.dataset.test) {
      const original = button.textContent;button.disabled = true;button.textContent = '检测中…';setting('status').textContent = '正在向你配置的模型服务发起检测…';
      try {const result = await S.api('agent/test',{method:'POST',body:JSON.stringify({kind:button.dataset.test,profileId:editingId}),timeoutMs:125000});await loadSettings();caps();setting('status').textContent = result.message;}
      catch(e){setting('status').textContent = e.message;}finally{button.textContent = original;button.disabled = !editingId;}
    }
  });
  dialog.addEventListener('close',() => {field('apiKey').value = '';});


  const layoutKey = 'miora-agent-layout';
  const orbSize = 56;
  let saved = {};
  try {saved = JSON.parse(localStorage.getItem(layoutKey) || '{}') || {};} catch {}
  // Preserve the prior dock and any floating orb position when upgrading.
  const previousDock = saved.placement === 'orb' ? saved.panel : saved.placement;
  const layout = {
    dock: (saved.dock || previousDock) === 'right' ? 'right' : 'floating',
    minimized: saved.minimized ?? saved.placement === 'orb',
    anchor: saved.anchor ?? (saved.placement === 'orb' && Number.isFinite(saved.x) && Number.isFinite(saved.y)
      ? {x:saved.x + orbSize/2, bottom:saved.y + orbSize} : null),
    sizes: {
      floating: {...saved.sizes?.floating},
      right: {...saved.sizes?.right}
    }
  };
  if (layout.minimized) layout.dock = 'floating';
  const orb = root.querySelector('.agent-orb');
  const card = root.querySelector('.agent-card');
  const panel = root.querySelector('.agent-panel');
  const dockbar = root.querySelector('.agent-dockbar');
  const expandControl = root.querySelector('[data-action=expand]');
  const resizeHandle = root.querySelector('.agent-resize');
  const narrow = matchMedia('(max-width:760px)');
  let expanded = layout.dock === 'right' && !layout.minimized;
  let suppressOrbClick = false;
  let drag = null;

  function remember() {
    try {localStorage.setItem(layoutKey,JSON.stringify(layout));} catch {}
  }
  function viewport() {
    return {width:document.documentElement.clientWidth, height:innerHeight, gap:narrow.matches ? 12 : 16};
  }
  function clamp(value,min,max) {
    return Math.max(min,Math.min(max,value));
  }
  function floatingAnchor({width,height,gap},position = layout.anchor) {
    const x = position?.x ?? width/2;
    const bottom = position?.bottom ?? height - (narrow.matches ? 12 : 20);
    return {
      x:clamp(x,gap + orbSize/2,width - gap - orbSize/2),
      bottom:clamp(bottom,gap + orbSize,height - gap)
    };
  }
  function preferredWidth(dock,{width,gap}) {
    const available = width - 2*gap;
    const right = dock === 'right';
    const limit = right && width >= 1100 ? Math.min(available,width * .47) : available;
    return clamp(layout.sizes[dock].width ?? (right ? 400 : 660),Math.min(310,limit),limit);
  }
  function keepWindowOnScreen(bottom,{height,gap}) {
    return clamp(bottom,Math.min(320,height - gap),height - gap);
  }
  function visibleDock() {
    return drag?.previewAnchor ? 'floating' : layout.dock;
  }
  function applyGeometry() {
    const bounds = viewport();
    const {width,height,gap} = bounds;
    const dock = visibleDock();
    const right = dock === 'right';
    const anchor = floatingAnchor(bounds,drag?.previewAnchor ?? layout.anchor);
    const size = layout.sizes[dock];
    const panelWidth = preferredWidth(dock,bounds);
    // Resize both surfaces around the same bottom anchor.
    // Near the top edge, leave enough vertical room to operate the conversation.
    const composerBottom = right ? height - gap
      : keepWindowOnScreen(anchor.bottom,bounds);
    const panelLeft = clamp(anchor.x - panelWidth/2,gap,width - panelWidth - gap);
    root.style.right = right ? gap+'px' : '';
    root.style.left = right ? '' : (layout.minimized ? anchor.x - orbSize/2 : panelLeft)+'px';
    root.style.bottom = (layout.minimized && !right ? height - anchor.bottom : height - composerBottom)+'px';
    root.style.width = (layout.minimized ? orbSize : panelWidth)+'px';

    card.style.maxHeight = (composerBottom - gap)+'px';
    panel.style.height = expanded ? Math.max(190,size.expandedHeight ?? (right || narrow.matches ? height : 600))+'px' : '';
    document.body.style.setProperty('--agent-side-space',Math.ceil(panelWidth + gap + 14)+'px');
  }
  function modalState() {
    const mobile = narrow.matches && expanded;
    overlay.hidden = !mobile;
    root.setAttribute('role',mobile ? 'dialog' : 'complementary');
    if (mobile) root.setAttribute('aria-modal','true'); else root.removeAttribute('aria-modal');
    document.querySelector('main').inert = mobile || document.body.classList.contains('nav-open');
    document.querySelector('.app-sidebar').inert = mobile;
    document.querySelector('.app-mobilebar').inert = mobile;
    document.body.classList.toggle('agent-side-open',expanded && visibleDock() === 'right' && innerWidth >= 1100);
  }
  function renderLayout() {
    const right = visibleDock() === 'right';
    root.dataset.placement = right ? 'right' : 'floating';
    root.classList.toggle('is-expanded',expanded);
    orb.hidden = !layout.minimized;
    card.hidden = layout.minimized;
    resizeHandle.hidden = !expanded;
    expandControl.hidden = right && expanded;
    const expandLabel = expanded ? '收起对话' : '展开对话';
    expandControl.setAttribute('aria-label',expandLabel);
    expandControl.setAttribute('aria-expanded',String(expanded));
    expandControl.title = expandLabel;
    modalState();
    applyGeometry();
  }
  function showLayout() {
    renderLayout();
    remember();
  }
  function minimize() {
    expanded = false;
    layout.dock = 'floating';
    layout.minimized = true;
    showLayout();
    orb.focus({preventScroll:true});
  }
  function setExpanded(value) {
    expanded = value;
    layout.minimized = false;
    showLayout();
  }
  async function openDrawer(id) {
    if (busy && id !== questionId) {setExpanded(true);status('请先停止当前生成，再切换题目。');return;}
    const changed=questionId !== id;
    if (!busy) {
      const context=await window.DailyPracticeAgent.context(id,false);
      if (changed || (!context.compared && messages.some(m=>m.meta?.mode === 'explain'))) fresh();
      questionId=id;find('mode').value=context.compared ? 'explain' : 'hint';
    }
    previousFocus=document.activeElement;
    setExpanded(true);contextLabel();if (!notesMode) renderMessages();await sessions();find('input').focus();
  }
  function closeDrawer() {
    if (layout.dock === 'right') return;
    setExpanded(false);
    const focus = previousFocus?.isConnected ? previousFocus : orb.hidden ? expandControl : orb;
    previousFocus = null;
    focus.focus({preventScroll:true});
  }
  overlay.onclick=closeDrawer;
  window.addEventListener('miora-open-settings',openSettings);
  const directions = {ArrowLeft:[-24,0],ArrowRight:[24,0],ArrowUp:[0,-24],ArrowDown:[0,24]};

  function resolveFloatingPosition(x,bottom) {
    const bounds = viewport();
    if (!layout.minimized) {
      const halfWidth = preferredWidth('floating',bounds)/2;
      x = clamp(x,bounds.gap + halfWidth,bounds.width - bounds.gap - halfWidth);
      bottom = keepWindowOnScreen(bottom,bounds);
    }
    return floatingAnchor(bounds,{x,bottom});
  }
  function dockRight() {
    const wasAnOrb = layout.minimized;
    layout.dock = 'right';
    setExpanded(true);
    if (wasAnOrb) find('input').focus({preventScroll:true});
  }
  function isOverDockTarget(event) {
    const target = dockTarget.getBoundingClientRect();
    return event.clientX >= target.left && event.clientX <= innerWidth &&
      event.clientY >= target.top && event.clientY <= target.bottom;
  }
  function startDrag(event) {
    if (drag || !event.isPrimary || event.button !== 0) return;
    const target = event.currentTarget;
    if (target === dockbar && event.target.closest('button')) return;
    const rect = root.getBoundingClientRect();
    suppressOrbClick = false;
    drag = {
      target, id:event.pointerId, startX:event.clientX, startY:event.clientY,
      x:rect.left+rect.width/2, bottom:rect.bottom, moved:false
    };
    target.setPointerCapture(event.pointerId);
  }
  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx,dy) < 5) return;
    drag.moved = true;
    drag.target.classList.add('is-grabbed');
    dockTarget.hidden = false;
    dockTarget.classList.toggle('is-ready',isOverDockTarget(event));
    // Dragging toward the dock is a preview. Only a floating drop saves a new anchor.
    const wasDocked = visibleDock() === 'right';
    drag.previewAnchor = resolveFloatingPosition(drag.x+dx,drag.bottom+dy);
    if (wasDocked) renderLayout();
    else applyGeometry();
  }
  function stopDrag(event) {
    if (drag?.id !== event.pointerId) return;
    const {target,moved,previewAnchor} = drag;
    const dropped = moved && event.type === 'pointerup';
    const dock = dropped && isOverDockTarget(event);
    drag = null;
    suppressOrbClick = target === orb && moved;
    target.classList.remove('is-grabbed');
    dockTarget.classList.remove('is-ready');
    dockTarget.hidden = true;
    if (dock) dockRight();
    else if (dropped) {
      layout.dock = 'floating';
      layout.anchor = previewAnchor;
      showLayout();
    } else if (moved) renderLayout();
  }
  function moveByKeyboard(event) {
    if (drag || event.target !== event.currentTarget) return;
    if (event.key === 'End') {
      event.preventDefault();
      dockRight();
    } else if (event.key === 'Home' && layout.dock === 'right') {
      event.preventDefault();
      layout.dock = 'floating';
      showLayout();
    } else if (Object.hasOwn(directions,event.key)) {
      event.preventDefault();
      const rect = root.getBoundingClientRect(), [x,y] = directions[event.key];
      layout.dock = 'floating';
      layout.anchor = resolveFloatingPosition(rect.left+rect.width/2+x,rect.bottom+y);
      showLayout();
    }
  }
  orb.addEventListener('contextmenu',event=>event.preventDefault());
  for (const target of [orb,dockbar]) {
    target.addEventListener('pointerdown',startDrag);
    target.addEventListener('pointermove',moveDrag);
    target.addEventListener('pointerup',stopDrag);
    target.addEventListener('pointercancel',stopDrag);
    target.addEventListener('lostpointercapture',stopDrag);
    target.addEventListener('keydown',moveByKeyboard);
  }

  let resizing = null;
  function adjustSize(width,height) {
    const size = layout.sizes[layout.dock];
    size.width = width;
    size.expandedHeight = height;
    applyGeometry();
    // Store the visible conversation size and the width shared with the composer.
    const rect = panel.getBoundingClientRect();
    size.width = rect.width;
    size.expandedHeight = rect.height;
  }
  resizeHandle.addEventListener('pointerdown',event=>{
    if (!event.isPrimary || event.button !== 0) return;
    const rect = panel.getBoundingClientRect();
    resizing = {id:event.pointerId,x:event.clientX,y:event.clientY,width:rect.width,height:rect.height};
    resizeHandle.setPointerCapture(event.pointerId);
  });
  resizeHandle.addEventListener('pointermove',event=>{
    if (resizing?.id !== event.pointerId) return;
    const horizontal = layout.dock === 'right' ? -1 : 2;
    adjustSize(resizing.width + (event.clientX-resizing.x)*horizontal,
      resizing.height - (event.clientY-resizing.y));
  });
  function stopResize(event) {
    if (resizing?.id !== event.pointerId) return;
    resizing = null;
    remember();
  }
  resizeHandle.addEventListener('pointerup',stopResize);
  resizeHandle.addEventListener('pointercancel',stopResize);
  resizeHandle.addEventListener('lostpointercapture',stopResize);
  resizeHandle.addEventListener('keydown',event=>{
    if (!Object.hasOwn(directions,event.key)) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect(), [x,y] = directions[event.key];
    adjustSize(rect.width+x,rect.height-y);
    remember();
  });
  resizeHandle.addEventListener('click',event=>{
    if (event.detail) return;
    layout.sizes[layout.dock] = {};
    applyGeometry();
    remember();
  });
  window.addEventListener('resize',()=>{modalState();applyGeometry();});
  document.addEventListener('keydown',e=>{
    if (!root.classList.contains('is-expanded') || dialog.open) return;
    if (e.key === 'Escape' && layout.dock === 'floating') {e.preventDefault();closeDrawer();}
    if (e.key === 'Tab' && narrow.matches) {
      const targets=[...root.querySelectorAll('button:not([disabled]),select:not([disabled]),textarea,[tabindex="0"]')].filter(x=>x.offsetParent !== null);
      const first=targets[0],last=targets.at(-1);
      if (e.shiftKey && document.activeElement===first) {e.preventDefault();last.focus();}
      else if (!e.shiftKey && document.activeElement===last) {e.preventDefault();first.focus();}
    }
  });
  if (!home) {
    function installButtons() {
      document.querySelectorAll('.q').forEach((q,i)=>{
        if (q.querySelector('.agent-question')) return;
        const b=document.createElement('button');b.className='agent-button agent-question';b.innerHTML=icon('spark')+'问 miora';b.type='button';b.setAttribute('aria-label','向 Agent 询问第 '+(i+1)+' 题');
        b.onclick=()=>openDrawer(q.dataset.id).catch(e=>status(e.message));q.querySelector('.q-foot').append(b);
      });
    }
    window.addEventListener('daily10-practice-ready',installButtons);if (window.DailyPracticeAgent) installButtons();
    window.addEventListener('daily10-practice-restarted',async e=>{
      if (!e.detail.ids.includes(questionId)) return;find('mode').value='hint';
      if (busy) {resetAfterRun=true;if (runId) await S.api('agent/cancel',{method:'POST',body:JSON.stringify({id:runId})}).catch(()=>{});}
      else {fresh();await sessions().catch(e=>status(e.message));}
    });
  }
  showLayout();
  window.addEventListener('pagehide',() => {if (runId) fetch('/api/agent/cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:runId}),keepalive:true}).catch(() => {});});
  contextLabel();renderMessages();loadSettings().then(sessions).catch(e => status(e.message));
})();
