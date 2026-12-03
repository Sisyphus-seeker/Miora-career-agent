(function () {
  'use strict';
  const S = DailyStorage, H = DailyHighlight, L = StudyLinks, esc = H.escape;
  const byId = id => document.getElementById(id);
  const view = () => MioraUI.view;
  const tabs = [...document.querySelectorAll('[data-study-tab]')];
  const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'medium',timeStyle:'short'});
  const date = value => !Number.isNaN(Date.parse(value)) ? clock.format(new Date(value)) : '';
  const query = (path, fields) => path + '?' + new URLSearchParams(fields);
  const post = (path, data, more = {}) => S.api(path,{method:'POST',body:JSON.stringify(data),...more});
  const empty = message => '<p class="study-empty">' + esc(message) + '</p>';
  const go = (tab, fields) => {location.hash = L.href(tab,fields).split('#')[1];};
  const isActive = tab => view()?.view === 'study' && view().studyTab === tab;

  function paginate(target, total, page, limit, change) {
    target.replaceChildren();
    if (total <= limit) return;
    const count = Math.ceil(total / limit);
    target.className = 'study-pagination';
    target.innerHTML = '<button class="btn" type="button" data-prev>上一页</button><span>' +
      (page + 1) + ' / ' + count + '</span><button class="btn" type="button" data-next>下一页</button>';
    const prev = target.querySelector('[data-prev]'), next = target.querySelector('[data-next]');
    prev.disabled = page === 0;
    next.disabled = page + 1 >= count;
    prev.onclick = () => change(page - 1);
    next.onclick = () => change(page + 1);
  }
  function debounce(action) {
    let timer;
    return () => {
      clearTimeout(timer);
      timer = setTimeout(action,220);
    };
  }
  function message(target, text, error = false) {
    target.textContent = text;
    target.dataset.state = error ? 'error' : '';
  }
  window.StudyUI = {byId,date,query,post,empty,go,isActive,paginate,debounce,message};

  function row(title, meta, href, action) {
    return '<div class="study-row"><div><strong>' + esc(title) + '</strong><small>' + esc(meta) +
      '</small></div><a class="btn" href="' + esc(href) + '">' + esc(action) + '</a></div>';
  }
  let shownPast = 8, shownTopics = 8;
  let practiceRequest = 0;
  async function loadPractice() {
    const request = ++practiceRequest;
    const daily = byId('study-past'), topics = byId('study-topics');
    const [pastResult,topicResult] = await Promise.allSettled([S.api('study/daily-progress'),S.api('study/topics')]);
    if (request !== practiceRequest) return;
    const meta = item => '已作答 ' + item.answered + ' / ' + item.count + ' · 已掌握 ' + item.mastered;
    const more = (container, count, visible, increase) => {
      if (count <= visible) return;
      const button = document.createElement('button');
      button.className = 'btn ghost study-more';
      button.textContent = '查看更多（共 ' + count + ' 条）';
      button.onclick = () => {increase(); loadPractice();};
      container.append(button);
    };
    if (pastResult.status === 'fulfilled') {
      const today = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
      const past = pastResult.value.items.filter(item => item.date < today);
      daily.innerHTML = past.slice(0,shownPast).map(item => row('第 ' + String(item.n).padStart(2,'0') + ' 期 · ' + item.date,
        meta(item),L.sheet(item.date,{continue:1}),'打开练习')).join('') || empty('还没有往期练习。');
      more(daily,past.length,shownPast,() => {shownPast += 8;});
    } else daily.innerHTML = empty(pastResult.reason.message);
    if (topicResult.status === 'fulfilled') {
      const items = topicResult.value.items;
      topics.innerHTML = items.slice(0,shownTopics).map(item => row(item.title,meta(item),L.sheet(item.id,{continue:1}),
        item.answered ? '继续作答' : '开始练习')).join('') || empty('生成面试题并保存后，专题练习会出现在这里。');
      more(topics,items.length,shownTopics,() => {shownTopics += 8;});
    } else topics.innerHTML = empty(topicResult.reason.message);
  }

  const filter = byId('study-review-filter'), review = byId('study-review-results');
  let reviewPage = 0, reviewRequest = 0, reviewRoute = '';
  function displayAnswer(value) {
    return value?.text?.trim() ? '<pre class="study-answer">' + H.render(value.text,value.marks,'rv-add') + '</pre>' :
      '<p class="subtle">当前作答为空</p>';
  }
  async function openReviewItem(target, issue, qid, page = 0) {
    target.innerHTML = empty('正在加载作答…');
    try {
      const result = await S.api(query('study/review-item',{issue,qid,page,limit:5}));
      const archiveRows = result.archives.map(a => '<details class="study-archive"><summary>' + esc(date(a.ts)) +
        ' · ' + esc(a.reason) + '</summary>' + displayAnswer(a) + '<a href="' + esc(L.sheet(issue,{attempt:a.aid})) +
        '">定位这次作答</a></details>').join('');
      const notes = result.notes.map(n => '<a class="study-citation" href="' +
        esc(L.href('notes',{id:n.id})) + '">' + esc(n.title) + '</a>').join(' ');
      target.innerHTML = '<div class="study-item-header"><strong>当前作答</strong><a class="btn" href="' +
        esc(L.sheet(issue,{question:qid})) + '">打开题目</a></div>' + displayAnswer(result.draft) +
        '<details class="study-archive"><summary>参考答案要点</summary><ul>' + result.points.map(p => '<li>' + esc(p) + '</li>').join('') +
        '</ul>' + L.citations(result.sources) + '</details>' +
        (archiveRows ? '<h4>历史作答</h4>' + archiveRows + '<div data-archive-pages></div>' : '') +
        (notes ? '<h4>关联笔记</h4>' + notes + '<a class="study-citation" href="' + esc(L.href('notes',{issue,qid})) + '">查看本题全部笔记</a>' : '');
      const pages = target.querySelector('[data-archive-pages]');
      if (pages) paginate(pages,result.total,page,5,next => openReviewItem(target,issue,qid,next));
    } catch (error) {target.innerHTML = empty(error.message);}
  }
  async function loadReview(page = reviewPage) {
    reviewPage = page;
    const request = ++reviewRequest, limit = 12;
    const data = Object.fromEntries(new FormData(filter));
    const selectedChapter = filter.elements.chapter.value;
    review.setAttribute('aria-busy','true');
    review.innerHTML = empty('正在查询作答记录…');
    byId('study-review-pages').replaceChildren();
    try {
      const result = await S.api(query('study/review',{...data,page,limit}));
      if (request !== reviewRequest) return;
      filter.elements.chapter.innerHTML = '<option value="">全部章节与专题</option>' + result.chapters.map(label =>
        '<option value="' + esc(label) + '">' + esc(label) + '</option>').join('');
      filter.elements.chapter.value = result.chapters.includes(selectedChapter) ? selectedChapter : '';
      review.innerHTML = result.items.map(group => '<details class="study-group"><summary><strong>' +
        esc(group[0].title) + '</strong><small>' + esc(group[0].chapter) + ' · ' + group.length + ' 次练习</small></summary>' +
        group.map(item => '<details class="study-occurrence" data-issue="' + esc(item.issue) + '" data-qid="' + esc(item.qid) +
          '"><summary>' + esc(item.kind === 'daily' ? item.issue : item.day + ' · 专题练习') + ' <small>' +
          esc([item.answered ? '已作答' : '',item.compared ? '已对照' : '',item.mastered ? '已掌握' : '',
            item.archives ? item.archives + ' 条归档' : '',item.notes ? item.notes + ' 条笔记' : ''].filter(Boolean).join(' · ')) +
          '</small></summary><div class="study-occurrence-detail"></div></details>').join('') + '</details>').join('') ||
        empty('没有匹配的记录。完成作答或保存题目笔记后，可在这里复盘。');
      review.querySelectorAll('.study-occurrence').forEach(entry => entry.addEventListener('toggle',() => {
        if (entry.open && !entry.dataset.loaded) {
          entry.dataset.loaded = 'true';
          openReviewItem(entry.querySelector('.study-occurrence-detail'),entry.dataset.issue,entry.dataset.qid);
        }
      }));
      paginate(byId('study-review-pages'),result.total,page,limit,loadReview);
    } catch (error) {
      if (request === reviewRequest) review.innerHTML = empty(error.message);
    } finally {if (request === reviewRequest) review.setAttribute('aria-busy','false');}
  }
  filter.onsubmit = event => {event.preventDefault(); loadReview(0);};
  filter.addEventListener('input',debounce(() => loadReview(0)));
  filter.addEventListener('change',event => {if (event.target.type !== 'search') loadReview(0);});

  const noteList = byId('study-notes-list'), noteDetail = byId('study-note-detail'), noteSearch = byId('study-notes-search');
  let notePage = 0, noteRequest = 0, detailRequest = 0, note = null, noteRoute = '', noteScope = {};
  let editing = false, dirty = false, noteBusy = false, noteNeedsRefresh = false;
  async function loadNotes(page = notePage) {
    notePage = page;
    const request = ++noteRequest, limit = 12;
    try {
      const result = await S.api(query('study/notes',{q:noteSearch.value,page,limit,...noteScope}));
      if (request !== noteRequest) return;
      noteList.innerHTML = result.items.map(n => '<a class="study-list-link" aria-current="' + (note?.id === n.id) +
        '" href="' + esc(L.href('notes',{...noteScope,id:n.id})) + '"><strong>' + esc(n.title) + '</strong><small>' +
        esc(date(n.updated_at) + (n.source ? (n.source.outdated ? ' · 待同步知识库' : ' · 已加入知识库') : '')) +
        '</small><span>' + esc(n.content) + '</span></a>').join('') || empty('没有匹配的学习笔记。');
      paginate(byId('study-notes-pages'),result.total,page,limit,loadNotes);
    } catch (error) {if (request === noteRequest) noteList.innerHTML = empty(error.message);}
  }
  function renderNote() {
    if (!note) {
      noteDetail.innerHTML = empty('选择笔记，或新建一条笔记。');
      return;
    }
    const sheet = note.issue && note.qid ? L.sheet(note.issue,{question:note.qid}) : '';
    const sourceLink = note.source ? L.href('knowledge',{id:note.source.id}) : '';
    const title = note.revision ? note.title : '新建学习笔记';
    noteDetail.innerHTML = '<header class="study-heading"><h2>' + esc(title) + '</h2>' +
      (!editing ? '<button class="btn" type="button" data-edit>编辑</button>' : '') + '</header>' +
      (sheet ? '<a class="study-citation" href="' + esc(sheet) + '">查看来源题目</a>' : '') +
      '<p class="study-status" role="status"></p>' + (editing ?
        '<form class="study-note-form"><div class="study-document-edit-head"><label>标题<input name="title" maxlength="160" placeholder="可留空，使用正文首行"></label>' +
        '<div class="study-actions"><button class="btn" type="button" data-cancel>取消</button><button class="btn primary" type="submit">保存笔记</button></div></div>' +
        '<label for="study-note-content">正文</label><textarea id="study-note-content" name="content" rows="10" maxlength="100000" required></textarea></form>' :
        '<div class="study-document-frame study-note-frame"><article class="study-markdown study-document-scroll" tabindex="0" aria-label="笔记正文">' +
        StudyMarkdown.render(note.content,{copyBlocks:true}) + '</article></div><div class="study-actions">' +
        (sourceLink ? '<a class="btn" href="' + esc(sourceLink) + '">查看知识库资料</a>' : '') +
        (!note.source || note.source.outdated ? '<button class="btn primary" type="button" data-import>' +
          (note.source ? '更新到知识库' : '加入知识库') + '</button>' : '') + '</div>');
    const status = noteDetail.querySelector('[role=status]');
    if (!editing) {
      StudyMarkdown.readerOutline(noteDetail.querySelector('.study-document-scroll'));
      noteDetail.querySelector('[data-edit]').onclick = () => {editing = true; renderNote(); noteDetail.querySelector('input').focus();};
      const add = noteDetail.querySelector('[data-import]');
      if (add) add.onclick = async () => {
        const target = note;
        add.disabled = true;
        message(status,'正在建立索引…');
        try {
          const document = await post('study/note-source',{id:target.id,revision:target.revision});
          if (note === target && !editing) {
            note.source = {id:document.id,version:document.version,outdated:false};
            renderNote();
            message(noteDetail.querySelector('[role=status]'),'已加入知识库');
          }
          loadNotes();
          window.dispatchEvent(new Event('miora-knowledge-updated'));
        } catch (error) {message(status,error.message,true);}
        finally {add.disabled = false;}
      };
      return;
    }
    const form = noteDetail.querySelector('form');
    form.elements.title.value = note.title;
    form.elements.content.value = note.content;
    StudyMarkdown.editor(form.elements.content,{documentView:true});
    let lastPayload = '', mutationId;
    form.oninput = () => {dirty = true;};
    form.querySelector('[data-cancel]').onclick = () => {
      if (noteBusy || (dirty && !confirm('放弃这次未保存的笔记修改？'))) return;
      dirty = editing = false;
      if (!note.revision) note = null;
      renderNote();
    };
    form.onsubmit = async event => {
      event.preventDefault();
      if (noteBusy) return;
      const data = {...Object.fromEntries(new FormData(form)),id:note.id,revision:note.revision,issue:note.issue,questionId:note.qid};
      const fingerprint = JSON.stringify(data);
      if (lastPayload !== fingerprint) {lastPayload = fingerprint; mutationId = S.token();}
      const buttons = form.querySelectorAll('button');
      buttons.forEach(b => {b.disabled = true;});
      form.elements.title.readOnly = form.elements.content.readOnly = true;
      noteBusy = true;
      message(status,'正在保存…');
      try {
        note = await post('study/notes',{...data,mutationId},{method:'PUT'});
        dirty = editing = false;
        renderNote();
        message(noteDetail.querySelector('[role=status]'),'已保存');
        if (isActive('notes')) go('notes',{...noteScope,id:note.id});
        loadNotes();
      } catch (error) {message(status,error.message,true);}
      finally {
        noteBusy = false;
        buttons.forEach(b => {b.disabled = false;});
        form.elements.title.readOnly = form.elements.content.readOnly = false;
      }
    };
  }
  async function selectNote(ident) {
    if (noteBusy || (note?.id === ident && (editing || !noteNeedsRefresh))) return;
    if (editing && dirty && !confirm('离开当前笔记？未保存的修改将丢失。')) {
      go('notes',{...noteScope,id:note?.revision ? note.id : ''});
      return;
    }
    const request = ++detailRequest;
    try {
      const saved = await S.api(query('study/notes',{id:ident}));
      if (request !== detailRequest) return;
      note = saved;
      noteNeedsRefresh = false;
      editing = dirty = false;
      renderNote();
      loadNotes();
      if (matchMedia('(max-width:700px)').matches) noteDetail.scrollIntoView({block:'nearest'});
    } catch (error) {if (request === detailRequest) noteDetail.innerHTML = empty(error.message);}
  }
  byId('study-note-new').onclick = () => {
    if (noteBusy || (editing && dirty && !confirm('新建笔记？当前未保存的修改将丢失。'))) return;
    detailRequest++;
    editing = true;
    dirty = false;
    note = {id:S.token(),title:'',content:'',revision:0,...noteScope};
    renderNote();
    noteDetail.querySelector('input').focus();
    go('notes',noteScope);
  };
  noteSearch.addEventListener('input',debounce(() => loadNotes(0)));
  window.addEventListener('beforeunload',event => {
    if (dirty) {event.preventDefault(); event.returnValue = '';}
  });

  function route(detail) {
    if (detail?.view !== 'study') return;
    const {studyTab,parameters} = detail;
    for (const tab of tabs) {
      const selected = tab.dataset.studyTab === studyTab;
      tab.setAttribute('aria-selected',String(selected));
      tab.tabIndex = selected ? 0 : -1;
      byId(tab.getAttribute('aria-controls')).hidden = !selected;
    }
    if (studyTab === 'practice') loadPractice();
    if (studyTab === 'review') {
      if (reviewRoute !== parameters.toString()) {
        reviewRoute = parameters.toString();
        for (const key of ['kind','after','before']) filter.elements[key].value = parameters.get(key) || '';
        reviewPage = 0;
      }
      loadReview();
    }
    if (studyTab === 'notes') {
      const scope = {issue:parameters.get('issue') || '',qid:parameters.get('qid') || ''};
      const newScope = JSON.stringify(scope);
      if (newScope !== noteRoute) {noteScope = scope; noteRoute = newScope; notePage = 0;}
      byId('study-note-scope').hidden = !scope.qid;
      loadNotes();
      if (parameters.get('id')) selectNote(parameters.get('id'));
      else if (note?.revision && !editing && (scope.qid && note.qid !== scope.qid || scope.issue && note.issue !== scope.issue)) {
        note = null;
        renderNote();
      }
    }
  }
  tabs.forEach((tab,index) => {
    tab.onclick = () => {
      if (!isActive(tab.dataset.studyTab)) {
        const fields = tab.dataset.studyTab === 'notes' ? {...noteScope,id:note?.revision ? note.id : ''} : {};
        go(tab.dataset.studyTab,fields);
      }
    };
    tab.onkeydown = event => {
      const target = {ArrowRight:(index + 1) % tabs.length,ArrowLeft:(index + tabs.length - 1) % tabs.length,
        Home:0,End:tabs.length - 1}[event.key];
      if (target == null) return;
      event.preventDefault();
      tabs[target].focus();
      tabs[target].click();
    };
  });
  window.addEventListener('miora-view-change',event => route(event.detail));
  window.addEventListener('daily10-issues-updated',() => {if (view().view === 'study') route(view());});
  window.addEventListener('miora-note-saved',() => {if (isActive('notes')) loadNotes();});
  window.addEventListener('miora-knowledge-updated',() => {noteNeedsRefresh = true;});
  window.addEventListener('pageshow',event => {if (event.persisted && view().view === 'study') route(view());});
  route(view());
})();
