(function () {
  'use strict';
  const S = DailyStorage, L = StudyLinks, esc = DailyHighlight.escape;
  const {byId,date,query,post,empty,go,isActive,paginate,debounce,message} = StudyUI;
  const search = byId('study-source-search'), kind = byId('study-source-kind');
  const list = byId('study-source-list'), detail = byId('study-source-detail');
  const toolbar = byId('study-knowledge-toolbar'), gallery = byId('study-knowledge-gallery'), back = byId('study-source-back');
  const fileInput = byId('study-files'), upload = byId('study-upload'), uploadStatus = byId('study-upload-status');
  const folderFilter = byId('study-folder-filter'), rename = byId('study-folder-rename');
  const selected = new Map();
  let page = 0, listRequest = 0, detailRequest = 0, current = null;
  let sourceEdit = null;
  let activeFolder = '', folders = [], folderRequest = 0;
  const destination = () => activeFolder && activeFolder !== 'unfiled' ? activeFolder : null;
  const folderOptions = () => folders.map(folder => '<option value="' + esc(folder.id) + '">' + esc(folder.name) + '</option>').join('');
  const openKnowledge = params => go('knowledge',{folder:activeFolder,...params});

  function renderFolders() {
    const folder = folders.find(item => item.id === activeFolder);
    folderFilter.innerHTML = '<option value="">全部文件夹</option><option value="unfiled">未分类</option>' + folderOptions();
    if (destination() && !folder) {
      const option = new Option('文件夹不可用',activeFolder);
      option.disabled = true;
      folderFilter.add(option);
    }
    folderFilter.value = activeFolder;
    rename.hidden = !folder;
    byId('study-upload-destination').textContent = '上传位置：' + (folder?.name || (destination() ? '当前文件夹' : '未分类'));
  }
  async function loadFolders() {
    const request = ++folderRequest;
    try {
      const result = await S.api('study/folders');
      if (request !== folderRequest) return;
      folders = result.items;
      renderFolders();
    } catch (error) {if (request === folderRequest) message(uploadStatus,error.message,true);}
  }
  folderFilter.onchange = () => openKnowledge({folder:folderFilter.value});

  const folderDialog = document.createElement('dialog');
  folderDialog.className = 'mi-dialog';
  folderDialog.setAttribute('aria-labelledby','study-folder-title');
  folderDialog.innerHTML = '<form><div class="dialog-title"><h2 id="study-folder-title"></h2></div>' +
    '<label data-folder-name>文件夹名称<input name="name" maxlength="80" required></label>' +
    '<label data-folder-target>目标文件夹<select name="target"></select></label>' +
    '<p class="study-status" role="status"></p><footer><button type="button" class="btn" data-close>取消</button>' +
    '<button type="submit" class="btn primary">保存</button></footer></form>';
  document.body.append(folderDialog);
  function editFolder({folder, source} = {}) {
    const form = folderDialog.querySelector('form');
    const {name,target} = form.elements;
    const status = form.querySelector('[role=status]');
    byId('study-folder-title').textContent = source ? '移动到文件夹' : folder ? '重命名文件夹' : '新建文件夹';
    form.querySelector('[data-folder-name]').hidden = name.disabled = !!source;
    form.querySelector('[data-folder-target]').hidden = target.disabled = !source;
    name.value = folder?.name || '';
    target.innerHTML = '<option value="">未分类</option>' + folderOptions();
    target.value = source?.folder_id || '';
    message(status,'');
    const id = folder?.id || source?.id || S.token();
    let saving = false;
    form.querySelector('[data-close]').onclick = () => {if (!saving) folderDialog.close();};
    folderDialog.oncancel = event => {if (saving) event.preventDefault();};
    form.onsubmit = async event => {
      event.preventDefault();
      if (saving) return;
      const controls = [...form.querySelectorAll('button,input,select')].filter(control => !control.disabled);
      const data = source ? {id,folderId:target.value || null,revision:source.folder_revision} :
        {id,name:name.value.trim(),revision:folder?.revision || 0};
      saving = true;
      controls.forEach(control => {control.disabled = true;});
      message(status,'正在保存…');
      try {
        const saved = await post(source ? 'study/source-folder' : 'study/folders',data,{method:'PUT'});
        folderDialog.close();
        if (source) {
          message(uploadStatus,'已移动资料。');
          const next = activeFolder ? saved.folder_id || 'unfiled' : '';
          if (next === activeFolder && MioraUI.view.parameters.get('id') === source.id) {
            openSource(source.id,MioraUI.view.parameters.get('version'),Number(MioraUI.view.parameters.get('part')));
          } else openKnowledge({folder:next,id:source.id});
        } else {
          folderRequest++;
          folders = [...folders.filter(item => item.id !== saved.id),saved].sort((a,b) => a.name.localeCompare(b.name,'zh-CN'));
          message(uploadStatus,folder ? '已重命名文件夹。' : '已新建文件夹。');
          if (folder) {
            renderFolders();
            loadList(0);
          } else openKnowledge({folder:saved.id});
        }
      } catch (error) {message(status,error.message,true);}
      finally {
        saving = false;
        controls.forEach(control => {control.disabled = false;});
      }
    };
    folderDialog.showModal();
    (source ? target : name).focus();
  }
  byId('study-folder-new').onclick = () => editFolder();
  rename.onclick = () => editFolder({folder:folders.find(item => item.id === activeFolder)});

  function updateSelection() {
    byId('study-selection').textContent = selected.size ? '已选 ' + selected.size + ' 份资料（最多 8 份）' : '可勾选资料用于问答或出题';
    byId('study-ask').disabled = byId('study-generate').disabled = !selected.size;
    byId('study-clear-sources').hidden = !selected.size;
    list.querySelectorAll('input[data-id]').forEach(box => {
      const ref = selected.get(box.dataset.id);
      box.checked = !!ref;
      box.title = ref && ref.version !== Number(box.dataset.version) ? '资料已更新，取消后重新勾选可使用最新版' : '';
    });
    const single = detail.querySelector('[data-select-source]');
    if (single && current) single.textContent = selected.has(current.id) ? '取消选择' : '选择此资料';
  }
  function toggleSelection(id, title, version) {
    if (selected.has(id)) selected.delete(id);
    else if (selected.size < 8) selected.set(id,{id,title,version});
    else message(uploadStatus,'每次最多选择 8 份资料。',true);
    updateSelection();
  }
  byId('study-clear-sources').onclick = () => {selected.clear(); updateSelection();};

  async function loadList(next = page) {
    const request = ++listRequest, limit = 10;
    page = next;
    try {
      const result = await S.api(query('study/sources',{q:search.value,kind:kind.value,page,limit,folder:activeFolder}));
      if (request !== listRequest) return;
      if (!result.items.length && page > 0) return loadList(page - 1);
      list.innerHTML = result.items.map(item => {
        const extension = item.title.match(/\.([a-z0-9]+)$/i)?.[1];
        const label = item.kind === 'note' ? '学习笔记' : extension?.toUpperCase() || '上传文件';
        const updated = item.note_revision && item.current_note_revision !== item.note_revision ? ' · 原笔记有更新' : '';
        const preview = (item.preview || item.excerpt || '').replace(/^ {0,3}#{1,6}[ \t]+/gm,'')
          .replace(/\n[ \t]*\n+/g,'\n').trim();
        return '<article class="study-source-card"><a href="' +
          esc(L.href('knowledge',{folder:activeFolder,id:item.id,part:item.part})) + '" aria-label="' + esc('打开资料：' + item.title) +
          '"><div class="study-source-thumb" aria-hidden="true"><div class="study-source-paper"><strong>' +
          esc(item.title.replace(/\.[a-z0-9]+$/i,'')) + '</strong><span>' + esc(preview) + '</span></div></div>' +
          '<div class="study-source-card-label"><strong>' + esc(item.title) + '</strong><small>' +
          esc(label + (activeFolder ? '' : ' · ' + (item.folder_name || '未分类')) + ' · ' + date(item.updated_at) + updated) +
          '</small></div></a><label class="study-source-pick" title="选择资料用于问答或出题"><input type="checkbox" aria-label="' +
          esc('选择 ' + item.title) + '" data-id="' + esc(item.id) + '" data-version="' + item.version +
          '" data-title="' + esc(item.title) + '"></label></article>';
      }).join('') || empty('没有匹配的资料。');
      updateSelection();
      paginate(byId('study-source-pages'),result.total,page,limit,loadList);
    } catch (error) {if (request === listRequest) list.innerHTML = empty(error.message);}
  }
  list.onchange = event => {
    const box = event.target.closest('input[data-id]');
    if (box) toggleSelection(box.dataset.id,box.dataset.title,Number(box.dataset.version));
  };
  search.addEventListener('input',debounce(() => loadList(0)));
  kind.onchange = () => loadList(0);

  function displaySource(source, part) {
    const archived = source.removed || source.version !== source.current_version;
    const sourceType = source.kind === 'note' ? '学习笔记' : '上传文件';
    const hasMarkdown = typeof source.markdown === 'string';
    const labels = new Set();
    const sections = hasMarkdown ? '<article class="study-markdown">' +
      StudyMarkdown.renderSource(source.markdown,source.parts,part) + '</article>' : source.parts.map(section => {
      const first = !labels.has(section.label);
      labels.add(section.label);
      return '<section class="study-passage' + (part === section.part ? ' cited' : '') + '" id="study-part-' + section.part + '">' +
        (first || part === section.part ? '<h3>' + esc(section.label) + '</h3>' : '') + '<pre>' + esc(section.text) + '</pre></section>';
    }).join('');
    const original = query('/api/study/source',{id:source.id,version:source.version,download:1});
    detail.innerHTML = '<header class="study-heading"><div><h2 tabindex="-1">' + esc(source.title) + '</h2><small>' +
      esc(sourceType + ' · ' + (source.folder_name || '未分类') + ' · 版本 ' + source.version +
        (archived ? (source.removed ? ' · 已移除' : ' · 历史版本') : ' · 可使用')) +
      '</small></div>' + (!archived ? '<button class="btn" type="button" data-select-source>选择此资料</button>' : '') + '</header>' +
      '<div class="study-actions study-source-tools">' + (source.note_id ? '<a class="study-citation" href="' +
      esc(L.href('notes',{id:source.note_id})) + '">查看原笔记</a>' : '') + (source.has_file ? '<a class="study-citation" href="' +
      esc(original) + '">下载原文件</a>' : '') +
      (!archived && source.has_file && hasMarkdown ? '<button type="button" class="btn" data-edit-markdown>编辑 Markdown</button>' : '') +
      (!archived && source.has_file ? '<button type="button" class="btn ghost" data-replace>上传新版本</button>' : '') +
      (!archived ? '<button type="button" class="btn ghost" data-move-folder>移动到文件夹</button>' : '') +
      (!archived ? '<button type="button" class="btn ghost" data-remove>从知识库移除</button>' : '') +
      '</div><div class="study-document-frame"><div class="study-source-preview study-document-scroll" tabindex="0" aria-label="资料正文">' +
      sections + '</div></div>';
    detail.querySelector('[data-select-source]')?.addEventListener('click',() => toggleSelection(source.id,source.title,source.version));
    detail.querySelector('[data-edit-markdown]')?.addEventListener('click',() => openWriter(source));
    detail.querySelector('[data-replace]')?.addEventListener('click',() => pickFiles(source));
    detail.querySelector('[data-move-folder]')?.addEventListener('click',() => editFolder({source}));
    const remove = detail.querySelector('[data-remove]');
    if (remove) remove.onclick = async () => {
      if (!confirm('从知识库移除「' + source.title + '」？该资料将退出检索和出题。')) return;
      remove.disabled = true;
      try {
        await post('study/remove-source',{id:source.id,version:source.version});
        selected.delete(source.id);
        current = null;
        message(uploadStatus,'已从知识库移除。');
        openKnowledge();
        updateSelection();
        window.dispatchEvent(new Event('miora-knowledge-updated'));
      } catch (error) {message(uploadStatus,error.message,true);}
      finally {remove.disabled = false;}
    };
    updateSelection();
    const viewport = detail.querySelector('.study-document-scroll');
    if (hasMarkdown) StudyMarkdown.readerOutline(viewport);
    const cited = part && byId('study-part-' + part);
    if (cited) {
      viewport.scrollTop = cited.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12;
    }
  }
  async function openSource(ident, version, part) {
    const request = ++detailRequest;
    detail.innerHTML = empty('正在读取资料…');
    try {
      const params = version ? {id:ident,version} : {id:ident};
      const source = await S.api(query('study/source',params));
      if (request !== detailRequest) return;
      current = source;
      displaySource(source,part);
      if (!part) detail.querySelector('h2').focus({preventScroll:true});
    } catch (error) {if (request === detailRequest) {current = null; detail.innerHTML = empty(error.message);}}
  }
  function localFile(file) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(',')[1]);
      reader.onerror = () => reject(new Error('无法读取本机文件'));
      reader.readAsDataURL(file);
    });
  }
  function openWriter(source) {
    const frame = detail.querySelector('.study-document-frame');
    const reading = frame.querySelector('.study-document-scroll');
    const offset = reading.scrollTop;
    const position = offset / Math.max(1,reading.scrollHeight - reading.clientHeight);
    detail.querySelector('.study-source-tools').inert = true;
    frame.innerHTML = '<form class="study-source-editor" aria-label="编辑 Markdown"><div class="study-document-edit-head">' +
      '<label>文档名称<input name="title" maxlength="240" required></label><div class="study-actions">' +
      '<button type="button" class="btn" data-cancel>取消</button><button type="submit" class="btn primary">保存到知识库</button>' +
      '</div></div><p class="study-status" role="status"></p>' +
      '<textarea name="content" aria-label="正文" maxlength="500000" required></textarea></form>';
    const form = frame.querySelector('form'), status = form.querySelector('[role=status]');
    const {title,content} = form.elements;
    title.value = source.title;
    content.value = source.markdown;
    const edit = sourceEdit = {
      hash:location.hash, saving:false, dirty:() => title.value !== source.title || content.value !== source.markdown
    };
    StudyMarkdown.editor(content,{documentView:true});
    content.focus({preventScroll:true});
    content.scrollTop = position * (content.scrollHeight - content.clientHeight);
    const showReader = saved => {
      sourceEdit = null;
      current = saved;
      displaySource(saved,0);
      detail.querySelector('.study-document-scroll').scrollTop = offset;
      detail.querySelector('[data-edit-markdown]')?.focus({preventScroll:true});
    };
    form.querySelector('[data-cancel]').onclick = () => {
      if (!edit.saving && (!edit.dirty() || confirm('放弃未保存的文档修改？'))) showReader(source);
    };
    let fingerprint, id;
    form.onsubmit = async event => {
      event.preventDefault();
      if (edit.saving) return;
      let name = title.value.trim();
      const text = content.value;
      if (!name || !text.trim()) {message(status,'请填写文档名称和正文。',true); return;}
      if (!/\.(?:md|markdown)$/i.test(name)) name += '.md';
      if (name === source.title && text === source.markdown) {showReader(source); return;}
      const key = JSON.stringify([name,text]);
      if (key !== fingerprint) {id = S.token(); fingerprint = key;}
      const buttons = [...form.querySelectorAll('button')];
      buttons.forEach(button => {button.disabled = true;});
      title.readOnly = content.readOnly = edit.saving = true;
      message(status,'正在保存并建立索引…');
      try {
        const data = await localFile(new Blob([text],{type:'text/markdown'}));
        const saved = await post('study/file',{id,name,data,replace:source.id,version:source.version},{timeoutMs:90000});
        message(uploadStatus,'已保存为新版本。');
        const parameters = MioraUI.view.parameters;
        if (parameters.has('version') || parameters.has('part')) {
          sourceEdit = null;
          openKnowledge({id:saved.id});
        } else showReader(saved);
      } catch (error) {message(status,error.message,true);}
      finally {
        edit.saving = title.readOnly = content.readOnly = false;
        buttons.forEach(button => {button.disabled = false;});
      }
    };
  }
  const uploadIds = new Map();
  let uploadTarget;
  function pickFiles(source) {
    if (upload.disabled) return;
    uploadTarget = {source,folderId:source ? undefined : destination(),filter:activeFolder};
    fileInput.multiple = !source;
    fileInput.click();
  }
  upload.onclick = () => pickFiles(null);
  fileInput.onchange = async () => {
    const files = [...fileInput.files];
    if (!files.length) return;
    const {source:target,folderId,filter} = uploadTarget;
    upload.disabled = true;
    let recent = null, succeeded = 0;
    const failures = [];
    try {
      for (const file of files) {
        message(uploadStatus,'正在解析并建立索引 · ' + file.name);
        try {
          if (!file.size || file.size > 8000000) throw new Error('文件为空或超过 8 MB');
          const data = await localFile(file);
          const key = [target?.id,target?.version,folderId,file.name,file.size,file.lastModified].join(':');
          const id = uploadIds.get(key) || S.token();
          uploadIds.set(key,id);
          if (uploadIds.size > 50) uploadIds.delete(uploadIds.keys().next().value);
          recent = await post('study/file',{id,name:file.name,data,folderId,replace:target?.id,version:target?.version},{timeoutMs:90000});
          uploadIds.delete(key);
          succeeded++;
        } catch (error) {failures.push(file.name + '：' + error.message);}
      }
      message(uploadStatus,(succeeded ? succeeded + ' 份资料已可使用。 ' : '') + failures.join(' '),!!failures.length);
      if (recent && isActive('knowledge') && activeFolder === filter) {
        const params = MioraUI.view.parameters;
        if (!params.has('id')) await loadList(0);
        else if (target && params.get('id') === recent.id) {
          if (params.has('part') || params.has('version')) openKnowledge({id:recent.id});
          else openSource(recent.id);
        }
      }
    } finally {fileInput.value = ''; upload.disabled = false;}
  };

  const dialog = document.createElement('dialog');
  dialog.className = 'mi-dialog study-ai-dialog';
  dialog.setAttribute('aria-labelledby','study-ai-title');
  dialog.innerHTML = '<div class="dialog-title"><h2 id="study-ai-title"></h2><button class="icon-button" type="button" data-close aria-label="关闭">×</button></div>' +
    '<form data-task><p class="subtle" data-scope></p><p class="subtle">此次任务的相关片段会发送给你在模型设置中选用的模型。</p>' +
    '<label><span data-query-name></span><textarea name="query" rows="3"></textarea></label><div data-question-options class="form-row">' +
    '<label>难度<select name="difficulty"><option>基础</option><option>进阶</option><option>综合</option></select></label>' +
    '<label>题量<input name="count" type="number" min="1" max="10" value="5" required></label></div>' +
    '<footer><button class="btn" type="button" data-stop hidden>停止</button><button class="btn primary" type="submit"></button></footer></form>' +
    '<p class="study-status" role="status"></p><div data-result></div>';
  document.body.append(dialog);
  const taskForm = dialog.querySelector('[data-task]'), result = dialog.querySelector('[data-result]');
  const taskStatus = dialog.querySelector('[role=status]'), taskButton = taskForm.querySelector('[type=submit]');
  const stop = taskForm.querySelector('[data-stop]');
  const reopen = document.createElement('button');
  reopen.type = 'button';
  reopen.className = 'btn ghost';
  reopen.hidden = true;
  reopen.textContent = '查看上次结果';
  byId('study-ask').before(reopen);
  reopen.onclick = () => dialog.showModal();
  let task, scope, run, writing = false;

  function begin(next) {
    if (!selected.size) return;
    if (result.querySelector('form') && !confirm('新建任务会清空上次未保存的题目草稿，继续吗？')) return;
    task = next;
    scope = [...selected.values()];
    const ask = task === 'ask';
    byId('study-ai-title').textContent = ask ? '基于资料提问' : '生成面试题';
    taskForm.reset();
    taskForm.querySelector('[data-scope]').textContent = '使用资料：' + scope.map(ref => ref.title + '（版本 ' + ref.version + '）').join('、');
    taskForm.querySelector('[data-query-name]').textContent = ask ? '你的问题' : '出题主题（可选）';
    const input = taskForm.elements.query;
    input.required = ask;
    input.maxLength = ask ? 600 : 240;
    input.placeholder = ask ? '例如，两份资料对工具调用重试的处理有什么不同？' : '例如，工具调用与失败恢复';
    taskForm.querySelector('[data-question-options]').hidden = ask;
    taskForm.elements.count.disabled = taskForm.elements.difficulty.disabled = ask;
    taskButton.textContent = ask ? '提问' : '生成草稿';
    taskForm.hidden = false;
    result.replaceChildren();
    message(taskStatus,'');
    dialog.showModal();
    input.focus();
  }
  byId('study-ask').onclick = () => begin('ask');
  byId('study-generate').onclick = () => begin('generate');
  function setBusy(busy) {
    taskButton.disabled = busy;
    stop.hidden = !busy;
    result.inert = busy;
    for (const input of [taskForm.elements.query,taskForm.elements.count,taskForm.elements.difficulty]) {
      input.disabled = busy || (task === 'ask' && input.name !== 'query');
    }
  }
  function cancel() {
    if (!run) return;
    const active = run;
    run = null;
    active.controller.abort();
    post('agent/cancel',{id:active.id}).catch(() => {});
    setBusy(false);
    message(taskStatus,'已停止。可以修改条件后重新发起。');
  }
  stop.onclick = cancel;
  dialog.querySelector('[data-close]').onclick = () => {if (!writing) {cancel(); dialog.close();}};
  dialog.addEventListener('cancel',event => {if (writing) event.preventDefault(); else cancel();});
  result.onclick = event => {
    if (event.target.closest('.study-citation') && !writing) dialog.close();
  };
  dialog.addEventListener('close',() => {reopen.hidden = !result.children.length;});

  function displayDrafts(questions, request) {
    if (!questions.length) {result.innerHTML = empty('资料不足以生成有出处的题目，可以调整范围后重试。'); return;}
    const suggestedTitle = request.query || (scope.length === 1 ? scope[0].title + ' · 专题练习' : '资料专题练习');
    result.innerHTML = '<form data-topic class="study-topic-form"><label>专题名称<input name="title" maxlength="160" required></label>' +
      questions.map((question,index) => '<fieldset data-question><legend>题目 ' + (index + 1) + ' · ' + esc(question.difficulty) + '</legend>' +
        '<label class="study-check"><input type="checkbox" data-use checked>保存这道题</label>' +
        '<label>题干<textarea data-field="q" rows="2" maxlength="500"></textarea></label>' +
        '<details><summary>考察点与参考答案</summary><label>考察点<textarea data-field="focus" rows="2" maxlength="500"></textarea></label>' +
        '<label>参考要点（每行一条）<textarea data-field="points" rows="4" maxlength="4800"></textarea></label></details>' +
        '<div class="study-citations">' + L.citations(question.sources) + '</div></fieldset>').join('') +
      '<footer><button class="btn primary" type="submit">保存为专题练习</button></footer></form>';
    const form = result.querySelector('form');
    form.elements.title.value = suggestedTitle.slice(0,160);
    const rows = [...form.querySelectorAll('[data-question]')];
    rows.forEach((row,index) => {
      row.querySelector('[data-field=q]').value = questions[index].q;
      row.querySelector('[data-field=focus]').value = questions[index].focus;
      row.querySelector('[data-field=points]').value = questions[index].points.join('\n');
      row.querySelector('[data-use]').onchange = e => {
        row.querySelectorAll('textarea').forEach(input => {input.disabled = !e.target.checked;});
      };
    });
    let last = '', saveId;
    form.onsubmit = async event => {
      event.preventDefault();
      if (writing) return;
      const picked = rows.flatMap((row,index) => {
        if (!row.querySelector('[data-use]').checked) return [];
        const value = field => row.querySelector('[data-field=' + field + ']').value.trim();
        return [{...questions[index],q:value('q'),focus:value('focus'),points:value('points').split('\n').map(p => p.trim()).filter(Boolean)}];
      });
      if (!picked.length) {message(taskStatus,'至少选择一道题保存。',true); return;}
      const data = {title:form.elements.title.value.trim(),questions:picked};
      const payload = JSON.stringify(data);
      if (payload !== last) {last = payload; saveId = 'topic-' + S.token();}
      writing = true;
      const controls = [...form.querySelectorAll('input:not(:disabled),textarea:not(:disabled),button:not(:disabled)')];
      controls.forEach(control => {control.disabled = true;});
      taskButton.disabled = true;
      message(taskStatus,'正在保存专题练习…');
      try {
        const saved = await post('study/topics',{...data,id:saveId});
        result.innerHTML = '<div class="study-actions"><a class="btn primary" href="' + esc(L.sheet(saved.id,{continue:1})) +
          '">开始专题练习</a><a class="btn" href="' + esc(L.href('practice')) + '" data-return>查看练习列表</a></div>';
        result.querySelector('[data-return]').onclick = () => dialog.close();
        message(taskStatus,'已保存「' + saved.title + '」');
        taskForm.hidden = true;
      } catch (error) {message(taskStatus,error.message,true);}
      finally {writing = false; controls.forEach(control => {control.disabled = false;}); taskButton.disabled = false;}
    };
    message(taskStatus,'已生成 ' + questions.length + ' 道题，勾选并审核后保存。');
  }

  async function assist(active, data) {
    const response = await fetch('/api/study/assist',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(data),signal:active.controller.signal});
    if (!response.ok) throw new Error((await response.json()).error || '学习请求失败。');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '', value;
    const consume = line => {
      if (!line.trim()) return;
      const event = JSON.parse(line);
      if (run !== active) return;
      if (event.type === 'status') message(taskStatus,event.text);
      if (event.type === 'error') throw new Error(event.error || event.message || '模型请求失败。');
      if (event.type === 'result') value = event.value;
    };
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += chunk.value;
        const lines = buffer.split('\n');
        buffer = lines.pop();
        lines.forEach(consume);
      }
      consume(buffer);
    } finally {reader.releaseLock();}
    if (!value && run === active) throw new Error('模型未返回可用结果，请重试。');
    return value;
  }
  taskForm.onsubmit = async event => {
    event.preventDefault();
    if (run || writing || (result.querySelector('form') && !confirm('重新生成会替换当前题目草稿，继续吗？'))) return;
    const values = Object.fromEntries(new FormData(taskForm));
    const active = {id:'study-' + S.token(),controller:new AbortController()};
    const data = {id:active.id,task,sources:scope.map(({id,version}) => ({id,version})),query:values.query,
      count:Number(values.count),difficulty:values.difficulty};
    run = active;
    setBusy(true);
    message(taskStatus,'正在检索所选资料…');
    try {
      const value = await assist(active,data);
      if (run !== active) return;
      if (task === 'generate') displayDrafts(value.questions,data);
      else {
        result.innerHTML = value.answer.map(item => '<section class="study-model-answer"><div class="study-markdown">' + StudyMarkdown.render(item.text,{copyBlocks:true}) +
          '</div><div class="study-citations">' + L.citations(item.sources) + '</div></section>').join('') ||
          empty('所选资料不足以支持回答。可以补充资料或调整问题。');
        message(taskStatus,'');
      }
    } catch (error) {
      if (run === active) message(taskStatus,error.message,true);
    } finally {
      if (run === active) {run = null; setBusy(false);}
    }
  };
  window.addEventListener('pagehide',() => {
    if (run) fetch('/api/agent/cancel',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id:run.id}),keepalive:true}).catch(() => {});
  });

  function route(value) {
    if (sourceEdit) {
      if (location.hash === sourceEdit.hash) return;
      if (sourceEdit.saving || (sourceEdit.dirty() && !confirm('离开当前资料？未保存的修改将丢失。'))) {
        location.hash = sourceEdit.hash;
        return;
      }
      sourceEdit = null;
    }
    if (value?.view !== 'study' || value.studyTab !== 'knowledge') return;
    const params = value.parameters, ident = params.get('id');
    const folder = params.get('folder') || '';
    if (activeFolder !== folder) {
      page = 0;
      list.innerHTML = empty('正在加载资料…');
      byId('study-source-pages').replaceChildren();
    }
    activeFolder = folder;
    renderFolders();
    loadFolders();
    const reading = Boolean(ident);
    const switched = detail.hidden === reading;
    detail.hidden = back.hidden = !reading;
    toolbar.hidden = gallery.hidden = reading;
    if (reading) {
      back.href = L.href('knowledge',{folder});
      if (switched) window.scrollTo(0,0);
      openSource(ident,params.get('version'),Number(params.get('part')));
    } else {
      detailRequest++;
      current = null;
      detail.replaceChildren();
      if (switched) search.focus({preventScroll:true});
      loadList();
    }
  }
  window.addEventListener('beforeunload',event => {
    if (sourceEdit?.dirty()) {event.preventDefault(); event.returnValue = '';}
  });
  window.addEventListener('miora-view-change',event => route(event.detail));
  window.addEventListener('miora-knowledge-updated',() => {if (isActive('knowledge') && detail.hidden) loadList();});
  route(MioraUI.view);
})();
