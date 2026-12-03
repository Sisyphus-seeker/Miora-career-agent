(function () {
  'use strict';

  const workspace = document.getElementById('job-workspace');
  const content = document.getElementById('job-content');
  const S = window.DailyStorage;
  const stages = {pending:'待投递', applied:'已投递', assessment:'笔试', interviewing:'面试', offer:'Offer', closed:'结束'};
  const events = {contacted:'已联系', resume_sent:'已发送简历', reply_received:'收到回复'};
  const escape = value => String(value ?? '').replace(/[&<>"']/g, key => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  })[key]);
  const url = (path, params) => path + '?' + new URLSearchParams(params);
  function jobRoute(id, view = layout) {
    const params = {};
    if (id) params.id = id;
    if (view === 'list') params.view = view;
    return Object.keys(params).length ? url('#jobs', params) : '#jobs';
  }
  const date = value => new Date(value).toLocaleString('zh-CN', {hour12:false});
  const localTime = () => {
    const now = new Date();
    return new Date(now - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  };
  const post = (path, data) => S.api(path, {method:'POST', body:JSON.stringify(data)});
  const action = (name, label, primary = false, disabled = false) =>
    '<button type="button" class="btn' + (primary ? ' primary' : '') + '" data-job-action="' + name + '"' +
    (disabled ? ' disabled' : '') + '>' + label + '</button>';

  let items = [], job = null, routeRequest = 0, filter = '', mode = '', formKey = '', layout = 'board';
  let resumes = [], variant = 'original', run = null, writing = false;
  let pending = null, notice = '', error = '', candidateId = '';
  let greetingPreview = null;
  const selectedVariant = job => job?.delivery ? 'delivery' : job?.draft && !job.draft.saved ? 'draft' : 'original';

  function jobForm() {
    const fields = mode === 'edit' ? job : {};
    return '<form class="jobs-form" id="jobs-edit"><h2>' + (mode === 'edit' ? '编辑岗位' : '新增岗位') + '</h2>' +
      '<div class="jobs-form-grid">' +
      '<label>公司<input name="company" required maxlength="200" value="' + escape(fields.company) + '"></label>' +
      '<label>岗位名称<input name="title" required maxlength="200" value="' + escape(fields.title) + '"></label>' +
      '<label>来源<input name="source" maxlength="100" placeholder="例如 BOSS 直聘" value="' + escape(fields.source) + '"></label>' +
      '<label>原站链接<input type="url" name="url" maxlength="2000" value="' + escape(fields.url) + '"></label></div>' +
      '<label>岗位描述（JD）<textarea name="jd" rows="7" required maxlength="30000">' + escape(fields.jd) + '</textarea></label>' +
      '<label>个人备注<textarea name="note" rows="2" maxlength="4000">' + escape(fields.note) + '</textarea></label>' +
      '<div class="jobs-actions"><button class="btn primary" type="submit">保存岗位</button>' +
      action('cancel-form', '取消') + '</div></form>';
  }

  function renderReview() {
    const panel = content.querySelector('#jobs-detail-review');
    if (!panel) return;
    panel.hidden = !job || mode === 'new' || mode === 'edit';
    if (panel.hidden) return;
    const frame = panel.querySelector('iframe');
    const candidate = mode === 'choose' && resumes.find(item=>item.id===candidateId);
    const selected = candidate || job.delivery || job.resume;
    panel.querySelector('.jobs-review-empty').hidden = Boolean(selected);
    frame.hidden = !selected;
    panel.querySelector('.jobs-review-versions').textContent = candidate ? '待选简历' : selected ? '本次投递版本' : '';
    if (!selected) {
      if (frame.hasAttribute('src')) frame.removeAttribute('src');
      delete frame.dataset.query;
      return;
    }
    const params = candidate ? {candidate:candidate.id,revision:candidate.revision} :
      {id:job.id,revision:job.revision,variant};
    const query = new URLSearchParams({...params,embedded:'1'}).toString();
    if (frame.dataset.query !== query) {
      frame.dataset.query = query;
      frame.src = 'resume-editor/?job-preview&' + query;
    }
  }

  function preparation() {
    const selected = job.delivery || job.resume;
    const options = resumes.map(item => '<option value="' + escape(item.id) + '"' +
      (candidateId === item.id ? ' selected' : '') + '>' + escape(item.data.title) + '</option>').join('');
    const choosing = mode === 'choose';
    const intro = choosing ? '<form class="jobs-form" id="jobs-choose"><label>我的简历<select name="resume" required>' +
      '<option value="">' + (options ? '选择一份简历' : '简历库暂无简历') + '</option>' + options +
      '</select></label><div class="jobs-actions">' +
      (options ? '<button class="btn primary" type="submit">确认选用</button>' : '') + action('cancel-form','取消') +
      '</div><div class="jobs-actions">' +
      '<a class="btn" href="' + escape(url('#resume',{job:job.id,view:layout,jobAction:'upload'})) + '">上传简历</a>' +
      '<a class="btn" href="' + escape(url('#resume',{job:job.id,view:layout})) + '">创建自定义简历</a></div></form>' : '';
    const activeGreeting = greetingPreview ?? job.greeting;
    return '<section class="jobs-section"><h3>投递准备</h3>' +
      (selected ? '<p class="jobs-selection"><strong>' + escape(selected.title) +
        '</strong><span class="subtle"> · ' + (variant === 'draft' ? '优化草稿' : '本次投递版本') + '</span></p>' : '') +
      '<div class="jobs-actions">' + action('choose',selected ? '更换简历' : '选择简历',!selected) +
      (selected ? '<a class="btn primary" href="' + escape(url('#jobs',{id:job.id,view:layout,editor:'1'})) +
        '">优化简历</a>' : '') + '</div>' + intro +
      (selected ? '<div class="jobs-preparation"><div class="jobs-actions">' +
        '<a class="btn jobs-preview-jump" href="#jobs-detail-review" data-job-action="show-preview">查看简历预览</a></div>' +
        (run ? '<div class="jobs-model" role="status">正在起草开场白… ' + action('cancel-ai','取消') + '</div>' : '') +
        '<form class="jobs-form jobs-greeting" id="jobs-greeting"><label>开场白<textarea name="greeting" rows="3" maxlength="2000" ' +
        'placeholder="可以手写，也可以从所选简历起草">' + escape(activeGreeting) + '</textarea></label>' +
        '<div class="jobs-actions">' + action('greeting','AI 起草开场白', false, !!run) +
        '<button class="btn" type="submit">保存开场白</button>' + action('copy','复制开场白') +
        (job.url ? action('copy-open',/zhipin\.com(?:[/:]|$)/i.test(job.url) ? '复制开场白并打开 BOSS' :
          '复制开场白并打开原站') : '') + '</div></form></div>' : '') + '</section>';
  }

  function followUp() {
    const history = [...job.events].sort((a,b) => new Date(b.at) - new Date(a.at)).map(item =>
      '<li><div><strong>' + events[item.kind] + '</strong> <time class="subtle">' + escape(date(item.at)) + '</time>' +
      (item.note ? '<p>' + escape(item.note) + '</p>' : '') + '</div>' +
      (item.resume ? '<div class="jobs-snapshot"><span>' + escape(item.resume.title) +
        (item.resume.variant === 'draft' ? ' · 优化草稿，基于版本 ' : ' · 版本 ') + item.resume.revision +
        '</span>' + action('snapshot-' + item.id,'查看发送快照') + '</div>' : '') + '</li>').join('');
    return '<section class="jobs-section"><h3>跟进记录</h3>' +
      '<form class="jobs-form" id="jobs-event"><div class="jobs-form-grid">' +
      '<label>记录类型<select name="kind"><option value="contacted">已联系</option>' +
      '<option value="resume_sent"' + (job.resume ? '' : ' disabled') + '>已发送简历</option>' +
      '<option value="reply_received">收到回复</option></select></label>' +
      '<label>发生时间<input name="at" type="datetime-local" value="' + localTime() + '" required></label></div>' +
      '<p id="jobs-sending" class="subtle" hidden></p>' +
      '<label>跟进备注<textarea name="note" rows="2" maxlength="4000"></textarea></label>' +
      '<div class="jobs-actions"><button type="submit" class="btn primary">添加记录</button></div></form>' +
      (history ? '<ol class="jobs-history">' + history + '</ol>' : '<p class="subtle">暂无跟进记录。</p>') + '</section>';
  }

  function stageOptions(selected) {
    return Object.entries(stages).map(([key,label]) => '<option value="' + key + '"' +
      (key === selected ? ' selected' : '') + '>' + label + '</option>').join('');
  }

  function stageSelect(item) {
    return '<select data-job-stage="' + escape(item.id) + '" aria-label="' +
      escape(item.company + ' · ' + item.title + '的投递阶段') + '">' + stageOptions(item.stage) + '</select>';
  }

  function jobDate(item) {
    const day = new Date(item.updatedAt).toLocaleDateString('sv-SE');
    return '<time datetime="' + escape(item.updatedAt) + '" title="最近更新">' + escape(day) + '</time>';
  }

  function board() {
    const groups = Object.fromEntries(Object.keys(stages).map(key => [key, []]));
    for (const item of items) groups[item.stage].push(item);
    const columns = Object.entries(stages).map(([key,label]) => {
      const cards = groups[key].map(item => {
        const route = escape(jobRoute(item.id));
        return '<article class="jobs-card"><a class="jobs-card-main" href="' + route + '"><span>' + escape(item.company) +
          '</span><strong>' + escape(item.title) + '</strong>' + jobDate(item) + '</a><div class="jobs-card-actions">' +
          stageSelect(item) + '<span class="jobs-card-arrow" aria-hidden="true">' +
          window.MioraUI.icon('right') + '</span></div></article>';
      }).join('');
      return '<section class="jobs-column" data-stage="' + key + '" aria-labelledby="job-stage-' + key +
        '"><header><h2 id="job-stage-' + key + '">' + label + '</h2><span class="jobs-count">' + groups[key].length +
        '</span></header><div class="jobs-column-body">' + (cards || '<p class="jobs-column-empty">暂无岗位</p>') +
        '</div></section>';
    }).join('');
    return '<div class="jobs-board-scroll" role="region" aria-label="投递阶段看板" tabindex="0"><div class="jobs-board">' +
      columns + '</div></div>';
  }

  function list() {
    const visible = items.filter(item => !filter || item.stage === filter);
    const rows = visible.map(item => {
      const route = escape(jobRoute(item.id));
      return '<tr><th scope="row"><a href="' + route + '">' + escape(item.title) +
        '</a></th><td>' + escape(item.company) + '</td><td>' + escape(item.source || '—') + '</td><td>' +
        stageSelect(item) + '</td><td>' + jobDate(item) +
        '</td><td><a href="' + route + '" aria-label="' + escape('查看 ' + item.title + ' 详情') + '">详情</a></td></tr>';
    }).join('');
    return '<div class="jobs-list-filter"><select id="jobs-filter" aria-label="按阶段筛选"><option value="">全部阶段</option>' +
      stageOptions(filter) + '</select></div><div class="jobs-table-scroll"><table class="jobs-table"><thead><tr>' +
      '<th scope="col">岗位</th><th scope="col">公司</th><th scope="col">来源</th><th scope="col">阶段</th>' +
      '<th scope="col">最近更新</th><th scope="col">操作</th></tr></thead><tbody>' +
      (rows || '<tr><td colspan="6" class="jobs-empty">暂无岗位</td></tr>') + '</tbody></table></div>';
  }

  function overview(status) {
    const links = [['board','看板'],['list','列表']].map(([key,label]) =>
      '<a href="' + escape(jobRoute(null,key)) + '"' + (layout === key ? ' aria-current="page"' : '') +
      '>' + label + '</a>').join('');
    return '<header class="jobs-overview-toolbar"><nav aria-label="投递视图">' + links + '</nav>' +
      action('new','＋ 新增岗位',true) + '</header>' + status + (layout === 'list' ? list() : board());
  }

  function render() {
    const status = '<p id="jobs-message" role="status"' + (error ? ' data-error="true"' : '') + '>' +
      escape(error || notice) + '</p>';
    if (!job && mode !== 'new') {
      content.innerHTML = overview(status);
      return;
    }
    const back = '<a class="jobs-back" href="' + escape(jobRoute()) + '">' +
      window.MioraUI.icon('left') + (layout === 'list' ? '返回列表' : '返回看板') + '</a>';
    const detail = mode === 'new' || mode === 'edit' ? jobForm() :
      '<header class="jobs-detail-header"><div><h2 tabindex="-1">' + escape(job.title) + '</h2><p>' +
      escape([job.company,job.source].filter(Boolean).join(' · ')) + '</p></div>' + stageSelect(job) + '</header>' +
      '<section class="jobs-section"><div class="jobs-actions jobs-jd-heading"><h3>岗位描述</h3>' +
      action('edit','编辑岗位') + (job.url ? '<a class="btn" href="' + escape(job.url) +
        '" target="_blank" rel="noopener noreferrer">查看原站</a>' : '') + '</div>' +
      '<div class="jobs-jd">' + escape(job.jd) + '</div>' +
      (job.note ? '<p class="jobs-note"><strong>个人备注</strong> ' + escape(job.note) + '</p>' : '') + '</section>' +
      preparation();
    if (!content.querySelector('#jobs-detail-main')) {
      content.innerHTML = '<div class="jobs-detail-page">' + back +
        '<div class="jobs-detail-layout"><div class="jobs-detail" id="jobs-detail-main"></div>' +
        '<section id="jobs-detail-review" class="jobs-detail jobs-detail-review" aria-label="简历预览">' +
        '<header class="jobs-review-header"><h2>简历预览</h2><div class="jobs-review-versions"></div></header>' +
        '<p class="jobs-review-empty">选用简历后会在这里显示预览。</p><div class="jobs-review-workbench">' +
        '<iframe title="投递简历预览" hidden></iframe>' +
        '</div></section><div class="jobs-detail" id="jobs-detail-follow-up" hidden></div></div></div>';
    }
    const main = content.querySelector('#jobs-detail-main');
    main.parentElement.classList.toggle('jobs-detail-editing', !job || mode === 'edit');
    main.innerHTML = status + detail;
    const history = content.querySelector('#jobs-detail-follow-up');
    history.hidden = !job || mode === 'new' || mode === 'edit';
    history.innerHTML = history.hidden ? '' : followUp();
    renderReview();
  }

  function message(value, failure = false) {
    notice = failure ? '' : value;
    error = failure ? value : '';
    const target = workspace.querySelector('#jobs-message');
    if (!target) return;
    target.textContent = value;
    target.toggleAttribute('data-error', failure);
  }

  function updateList(updated) {
    items = [updated, ...items.filter(item => item.id !== updated.id)];
  }

  function prepareWrite(action, data, target) {
    const args = {id:target?.id ?? formKey, revision:target?.revision ?? 0, action, ...data};
    const signature = JSON.stringify(args);
    if (pending?.signature !== signature) pending = {signature, body:{...args, mutationId:crypto.randomUUID()}};
    return pending.body;
  }

  async function write(kind, data, success, after, target = job) {
    if (writing) return;
    stopAI();
    const epoch = routeRequest;
    const fromOverview = target && target !== job;
    const body = prepareWrite(kind, data, mode === 'new' ? null : target);
    writing = true;
    workspace.setAttribute('aria-busy','true');
    try {
      const result = await post('jobs',body);
      if (epoch !== routeRequest) return;
      pending = null;
      if (fromOverview) {
        updateList(result.job);
        error = '';
        notice = success;
        render();
        workspace.querySelector('[data-job-stage="' + CSS.escape(target.id) + '"]')?.focus();
        return;
      }
      job = result.job;
      updateList(job);
      variant = selectedVariant(job);
      if (kind === 'greeting') greetingPreview = null;
      mode = '';
      candidateId = '';
      notice = success;
      error = '';
      after?.();
      if (window.MioraUI.view.parameters.get('id') !== job.id) location.hash = jobRoute(job.id);
      else render();
    } catch (failure) {
      if (epoch === routeRequest) {
        const detail = failure.status ? failure.message :
          '保存结果未知。保留当前输入并重试同一操作，或重新打开岗位查看是否已保存。';
        if (failure.status) pending = null;
        message(detail, true);
      }
    } finally {
      writing = false;
      workspace.removeAttribute('aria-busy');
    }
  }

  async function openRoute(detail) {
    const epoch = ++routeRequest;
    stopAI();
    const preview = workspace.querySelector('.jobs-preview');
    if (preview?.open) preview.close();
    if (detail.view !== 'jobs') return;
    content.textContent = '正在读取岗位…';
    mode = '';
    job = null;
    greetingPreview = null;
    candidateId = '';
    error = '';
    notice = '';
    try {
      const key = detail.parameters.get('id');
      layout = detail.parameters.get('view') === 'list' ? 'list' : 'board';
      if (key && detail.parameters.get('editor') === '1') {
        const src = url('resume-editor/',{jobOptimize:key,view:layout});
        content.innerHTML = '<iframe class="job-optimize-frame" title="优化简历" src="' + escape(src) + '"></iframe>';
        return;
      }
      const selected = key ? await S.api(url('jobs',{id:key})) : null;
      const listing = key ? null : await S.api('jobs');
      if (epoch !== routeRequest) return;
      items = listing?.items ?? [];
      job = selected;
      variant = selectedVariant(job);
      render();
      content.querySelector(job ? '.jobs-detail-header h2' : '[aria-current=page]')?.focus();
      const created = detail.parameters.get('resume');
      if (job && created) {
        const revision = Number(detail.parameters.get('revision'));
        history.replaceState(null,'',jobRoute(job.id));
        await write('select',{resume:{id:created,revision}},'已选用这份简历。');
      }
    } catch (failure) {
      if (epoch !== routeRequest) return;
      items = [];
      render();
      message(failure.message,true);
    }
  }

  function openPreview(params) {
    const dialog = workspace.querySelector('.jobs-preview');
    dialog.querySelector('iframe').src = 'resume-editor/?job-preview&' + new URLSearchParams(params);
    dialog.addEventListener('close',() => {dialog.querySelector('iframe').removeAttribute('src');},{once:true});
    dialog.showModal();
  }

  function stopAI() {
    if (!run) return;
    const current = run;
    run = null;
    current.controller.abort();
    void post('agent/cancel',{id:current.id}).catch(() => {});
  }

  function rememberInputs() {

    const value = workspace.querySelector('#jobs-greeting textarea')?.value;
    if (value !== undefined) greetingPreview = value === job?.greeting ? null : value;
  }

  async function assistGreeting() {
    if (run || !job?.resume) return;
    rememberInputs();
    const start = job;
    const current = {id:'job-' + crypto.randomUUID(), controller:new AbortController()};
    run = current;
    error = '';
    notice = '';
    render();
    try {
      const response = await fetch('/api/jobs/assist',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({requestId:current.id,id:start.id,revision:start.revision,resume:start.resume,task:'greeting'}),
        signal:current.controller.signal});
      if (!response.ok) throw new Error((await response.json()).error);
      let result;
      for (const line of (await response.text()).trim().split('\n')) {
        if (!line) continue;
        const data = JSON.parse(line);
        if (data.type === 'error') throw new Error(data.message);
        if (data.type === 'result') result = data.value;
      }
      if (!result || result.requestId !== current.id || result.binding.jobId !== start.id ||
          result.binding.revision !== start.revision || result.binding.resume.id !== start.resume.id ||
          result.binding.resume.revision !== start.resume.revision) throw new Error('没有收到与当前岗位及简历匹配的结果。');
      if (run !== current || job !== start) return;
      rememberInputs();
      greetingPreview = result.greeting;
      notice = '开场白草稿已生成，可编辑后保存。';
    } catch (failure) {
      if (run === current) error = failure.message;
    } finally {
      if (run === current) {run = null; render();}
    }
  }

  workspace.addEventListener('change', e => {
    if (e.target.id === 'jobs-filter') {
      filter = e.target.value;
      render();
      workspace.querySelector('#jobs-filter').focus();
      return;
    }
    if (e.target.dataset.jobStage) {
      const target = job ?? items.find(item => item.id === e.target.dataset.jobStage);
      if (!target) return;
      const stage = e.target.value;
      e.target.value = target.stage;
      rememberInputs();
      void write('status',{status:stage},'投递阶段已更新。',null,target);
      return;
    }
    if (e.target.closest('#jobs-choose') && e.target.name === 'resume') {
      candidateId = e.target.value;
      renderReview();
    }
    if (e.target.closest('#jobs-event') && e.target.name === 'kind') {
      const hint = workspace.querySelector('#jobs-sending');
      hint.hidden = e.target.value !== 'resume_sent';
      hint.textContent = '确认外部发送后登记。将保存' + (variant === 'draft' ? '优化草稿' : '所选简历') + '的快照。';
    }
  });

  workspace.addEventListener('submit', e => {
    e.preventDefault();
    if (writing) return;
    const values = Object.fromEntries(new FormData(e.target));
    if (e.target.id === 'jobs-edit') void write('edit',values,'岗位已保存。');
    if (e.target.id === 'jobs-greeting') void write('greeting',values,'开场白已保存。');
    if (e.target.id === 'jobs-choose') {
      const chosen = resumes.find(item => item.id === values.resume);
      if (chosen) void write('select',{resume:{id:chosen.id,revision:chosen.revision}},'简历已选定。');
    }
    if (e.target.id === 'jobs-event') {
      const time = new Date(values.at);
      if (Number.isNaN(+time)) {message('请选择有效的发生时间。',true); return;}
      const data = {...values, at:time.toISOString()};
      if (data.kind === 'resume_sent') Object.assign(data,{variant,resume:job.resume});
      void write('event',data,'跟进记录已添加。');
    }
  });

  workspace.addEventListener('click', async e => {
    const key = e.target.closest('[data-job-action]')?.dataset.jobAction;
    if (!key) return;
    e.preventDefault();
    if (writing) return;
    rememberInputs();
    if (key === 'new' || key === 'edit' || key === 'cancel-form') {
      stopAI();
      mode = key === 'cancel-form' ? '' : key;
      if (key === 'new') formKey = crypto.randomUUID();
      error = '';
      notice = '';
      render();
    } else if (key === 'choose') {
      try {
        const epoch = routeRequest;
        await window.MioraResume.flush();
        const result = await S.api('resumes');
        if (epoch !== routeRequest) return;
        resumes = result.documents.filter(doc => !doc.deleted);
        candidateId = '';
        mode = 'choose';
        render();
      } catch (failure) {message(failure.message,true);}
    } else if (key === 'show-preview') {
      content.querySelector('#jobs-detail-review')?.scrollIntoView({block:'start'});
    } else if (key.startsWith('snapshot-')) openPreview({id:job.id,event:key.slice(9)});
    else if (key === 'close-preview') workspace.querySelector('.jobs-preview').close();
    else if (key === 'greeting') void assistGreeting();
    else if (key === 'cancel-ai') {stopAI(); notice = '已取消生成。'; render();}
    else if (key === 'copy' || key === 'copy-open') {
      const content = workspace.querySelector('#jobs-greeting textarea').value.trim();
      if (!content) {message('开场白为空，可以先输入或起草。'); return;}
      try {
        const copied = navigator.clipboard.writeText(content);
        if (key === 'copy-open') window.open(job.url,'_blank','noopener,noreferrer');
        await copied;
        message('开场白已复制。发送后可在跟进记录中登记。');
      } catch {message('无法自动复制，请手动复制开场白。',true);}
    }
  });

  window.addEventListener('miora-view-change', event => void openRoute(event.detail));
  window.addEventListener('pagehide', stopAI);
  if (window.MioraUI.view.view === 'jobs') void openRoute(window.MioraUI.view);
})();

