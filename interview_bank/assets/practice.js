(async function () {
  'use strict';
  const H = DailyHighlight, S = DailyStorage, L = StudyLinks, esc = H.escape;
  const isTopic = typeof IS_TOPIC !== 'undefined' && IS_TOPIC;
  const params = new URLSearchParams(location.search);
  const resumeKey = 'miora-study-last-question:' + SHEET_DATE;
  const list = document.getElementById('questions');
  const status = document.getElementById('saveStatus');
  const pads = new Map(), edits = new WeakMap(), undo = new WeakMap();
  let client, ready = false, busy = false;
  function notice(message, state = '') {
    status.dataset.state = state;
    if (!['error', 'offline'].includes(state)) message = '';
    if (status.firstChild?.textContent !== message || status.children.length) status.replaceChildren(document.createTextNode(message));
    if (client && [...client.drafts.values()].some(d => d.conflict)) {
      const button = document.createElement('button'); button.className = 'linkbtn history-link';
      button.textContent = '导出暂存并读取数据库版本';
      button.onclick = () => client.resolveConflicts(); status.append(button);
    }
  }
  function sync(id) {
    const pad = pads.get(id), d = client?.drafts.get(id);
    if (!pad || !d) return;
    const backdrop = pad.previousElementSibling;
    backdrop.innerHTML = H.render(pad.value, d.marks) + '\n';
    backdrop.scrollTop = pad.scrollTop;
    const q = pad.closest('.q');
    q.querySelector('.state').hidden = !d.compared;
    q.classList.toggle('mastered', d.mastered);
    q.querySelector('.check').checked = d.mastered;
    const state = q.querySelector('.pad-status');
    state.dataset.state = d.error || d.conflict ? 'error' : '';
    state.textContent = d.conflict ? '本机暂存与数据库版本冲突，暂未覆盖数据库。' :
      d.error ? '未同步到数据库，已本机暂存。' : d.pending ? '正在保存…' : '已保存到本机数据库';
  }
  function changed(id) {
    if (!ready) return;
    if (id) sync(id); else pads.forEach((_, key) => sync(key));
    const all = [...client.drafts.values()];
    if (busy) notice('正在存档，请稍候…');
    else if (all.some(d => d.conflict)) notice('检测到其他页面的修改。当前输入已本机暂存，请先导出暂存，再读取数据库版本。', 'error');
    else if (all.some(d => d.error)) notice('服务连接或保存失败，作答已在浏览器暂存；恢复后自动补存。重做不会清空未保存的作答。', 'offline');
    else if (all.some(d => d.pending)) notice('正在自动保存…');
    else notice('已保存到本机数据库 · 关闭页面后可继续作答', 'saved');
    if (client.cacheError && all.some(d => d.pending)) notice('浏览器暂存不可用，正在写入数据库；显示已保存后再关闭页面。', 'error');
    const n = all.filter(d => d.mastered).length, answered = all.filter(d => d.text.trim()).length;
    document.getElementById('progress').textContent = '已作答 ' + answered + ' / ' + DATA.length + ' · 已掌握 ' + n + ' / ' + DATA.length;
    document.querySelectorAll('.tick').forEach((t, i) => t.classList.toggle('on', i < answered));
    for (const d of all) {
      const q = pads.get(d.id)?.closest('.q');
      if (q) {
        q.querySelector('.redo').disabled = busy || !(d.text || d.compared);
        q.querySelector('.history-link').textContent = '历史作答（' + histories(d.id).length + '）';
      }
    }
  }
  function histories(id) {
    return client.state.attempts.filter(a => a.issue === SHEET_DATE && (!id || a.id === id));
  }
  function draw() {
    list.innerHTML = DATA.map((q, i) => {
      const d = client.drafts.get(q.id);
      return '<li class="q" data-id="' + esc(q.id) + '"><div class="q-no">' + (i + 1) + '</div><div class="q-body">' +
        '<div class="q-meta"><span class="chapter" style="--dot:' + esc(q.dot) + '">' + esc(q.chapter) + '</span>' +
        '<span class="ref">' + (isTopic ? esc(q.difficulty) : '题库 ' + esc(q.id) + (q.page ? ' / PDF p' + esc(String(q.page)) : '')) +
        '</span><span class="state" hidden>已对照 · 补写标绿</span></div>' +
        '<h2 class="q-title">' + esc(q.q) + '</h2><p class="q-focus"><span>考察点：</span>' + esc(q.focus) + '</p>' +
        '<div class="pad-wrap"><div class="pad-head"><label class="pad-label" for="pad-' + i + '">我的作答</label>' +
        '<span><button class="redo" type="button">重做本题</button><button class="linkbtn history-link" type="button">历史作答（0）</button></span></div>' +
        '<div class="pad-shell"><div class="pad-backdrop" aria-hidden="true"></div><textarea class="pad" id="pad-' + i + '" data-id="' + esc(q.id) +
        '" aria-describedby="saved-' + i + '" placeholder="先写下思路，再展开答案要点对照…">' + esc(d.text) + '</textarea></div>' +
        '<span class="pad-status" id="saved-' + i + '"></span></div>' +
        '<button class="answer-toggle" type="button" aria-expanded="false" aria-controls="ans-' + i + '">查看答案要点</button>' +
        '<div class="answer" id="ans-' + i + '" hidden><ul>' + q.points.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul>' +
        (q.sources ? '<div class="practice-citations">' + L.citations(q.sources) + '</div>' : '') + '</div>' +
        '<details class="practice-notes"><summary>关联笔记</summary><div class="practice-note-list"></div></details>' +
        '<div class="q-foot"><input class="check" type="checkbox" id="m-' + i + '"><label class="check-label" for="m-' + i +
        '"><span class="box"></span>已掌握</label></div></div></li>';
    }).join('');
    list.querySelectorAll('.pad').forEach(pad => {
      const id = pad.dataset.id;
      pads.set(id, pad);
      resetUndo(id);
      pad.addEventListener('scroll', () => { pad.previousElementSibling.scrollTop = pad.scrollTop; });
      pad.addEventListener('blur', () => client.flush(id).catch(() => {}));
      pad.addEventListener('focus', () => {
        try {localStorage.setItem(resumeKey,id);} catch (_) {}
        if (pad.getBoundingClientRect().bottom > innerHeight - 160) pad.scrollIntoView({block:'center'});
      });
    });
    if (!isTopic) document.getElementById('idList').textContent = DATA.map(q => q.id).join(' · ');
    list.querySelectorAll('.practice-notes').forEach(notes => notes.addEventListener('toggle',() => {
      if (notes.open) loadNotes(notes.closest('.q').dataset.id);
    }));
  }
  const notesDialog = document.createElement('dialog');
  notesDialog.className = 'mi-dialog study-writing-dialog';
  notesDialog.setAttribute('aria-labelledby','practice-note-title');
  notesDialog.innerHTML = '<form><div class="dialog-title"><h2 id="practice-note-title">新建学习笔记</h2></div>' +
    '<label>标题<input name="title" maxlength="160" placeholder="可留空，使用正文首行"></label>' +
    '<label for="practice-note-content">正文</label><textarea id="practice-note-content" name="content" rows="7" maxlength="100000" required></textarea>' +
    '<p class="form-error" role="status"></p><footer><button class="btn" type="button">取消</button>' +
    '<button class="btn primary" type="submit">保存笔记</button></footer></form>';
  document.body.append(notesDialog);
  const noteEditor = StudyMarkdown.editor(notesDialog.querySelector('textarea'));
  async function loadNotes(id) {
    const target = pads.get(id).closest('.q').querySelector('.practice-note-list');
    const noteParams = {issue:SHEET_DATE,qid:id};
    target.textContent = '正在加载笔记…';
    try {
      const notes = await S.api('study/notes?' + new URLSearchParams({...noteParams,limit:6}));
      target.innerHTML = notes.items.map(note => '<a href="' + esc(L.href('notes',{...noteParams,id:note.id})) +
        '">' + esc(note.title) + '</a>').join('') || '<span class="subtle">这道题还没有笔记。</span>';
      if (notes.total > 6) target.insertAdjacentHTML('beforeend','<a href="' +
        esc(L.href('notes',noteParams)) + '">查看全部 ' + notes.total + ' 条笔记</a>');
      const add = document.createElement('button');
      add.type = 'button';
      add.className = 'linkbtn';
      add.textContent = '＋ 新建笔记';
      add.onclick = () => newNote(id);
      target.append(add);
    } catch (error) {target.textContent = error.message;}
  }
  function newNote(questionId) {
    const form = notesDialog.querySelector('form'), cancel = form.querySelector('footer [type=button]');
    const submit = form.querySelector('[type=submit]'), state = form.querySelector('[role=status]');
    const id = S.token();
    let fingerprint, mutationId;
    form.reset();
    noteEditor.show('write');
    state.textContent = '';
    const discard = () => !form.elements.content.value.trim() || confirm('放弃这条尚未保存的笔记？');
    cancel.onclick = () => {if (discard()) notesDialog.close();};
    notesDialog.oncancel = event => {if (submit.disabled || !discard()) event.preventDefault();};
    form.onsubmit = async event => {
      event.preventDefault();
      const data = {...Object.fromEntries(new FormData(form)),id,questionId,issue:SHEET_DATE,revision:0};
      const key = JSON.stringify(data);
      if (key !== fingerprint) {fingerprint = key; mutationId = S.token();}
      cancel.disabled = submit.disabled = true;
      form.elements.title.readOnly = form.elements.content.readOnly = true;
      state.textContent = '正在保存…';
      try {
        await S.api('study/notes',{method:'PUT',body:JSON.stringify({...data,mutationId})});
        notesDialog.close();
        loadNotes(questionId);
      } catch (error) {state.textContent = error.message;}
      finally {cancel.disabled = submit.disabled = form.elements.title.readOnly = form.elements.content.readOnly = false;}
    };
    notesDialog.showModal();
    form.elements.title.focus();
  }
  function resetUndo(id) {
    const d = client.drafts.get(id);
    undo.set(pads.get(id), {cursor: 0, stack: [{text: d.text, marks: structuredClone(d.marks)}]});
  }
  function input(pad, event) {
    const id = pad.dataset.id, d = client.drafts.get(id), u = undo.get(pad);
    let marks, target = -1;
    if (event.inputType === 'historyUndo') {
      for (let i = u.cursor - 1; i >= 0; i--) if (u.stack[i].text === pad.value) { target = i; break; }
    } else if (event.inputType === 'historyRedo') {
      for (let i = u.cursor + 1; i < u.stack.length; i++) if (u.stack[i].text === pad.value) { target = i; break; }
    }
    if (target >= 0) { marks = structuredClone(u.stack[target].marks); u.cursor = target; }
    else {
      marks = H.edit(d.text, pad.value, d.marks, d.compared, edits.get(pad));
      u.stack.splice(u.cursor + 1); u.stack.push({text: pad.value, marks: structuredClone(marks)});
      // Bound the extra color-undo snapshots. Native textarea undo still works beyond this window.
      if (u.stack.length > 150) u.stack.shift();
      u.cursor = u.stack.length - 1;
    }
    edits.delete(pad);
    client.update(id, {text: pad.value, marks});
  }
  function openAnswer(button, open) {
    const q = button.closest('.q'), id = q.dataset.id;
    document.getElementById(button.getAttribute('aria-controls')).hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    button.textContent = open ? '收起答案要点' : '查看答案要点';
    if (open && !client.drafts.get(id).compared) client.update(id, {compared: true});
  }
  function lock(on) {
    busy = on;
    list.querySelectorAll('textarea').forEach(p => p.readOnly = on);
    document.querySelectorAll('.toolbar button,.answer-toggle,.check,.rv-restore').forEach(b => b.disabled = on);
    changed();
  }
  async function restart(ids) {
    if (busy) return;
    let failure;
    lock(true);
    try {
      const result = await client.restart(ids);
      ids.forEach(id => {
        const pad = pads.get(id); pad.value = ''; pad.scrollTop = 0;
        openAnswer(pad.closest('.q').querySelector('.answer-toggle'), false);
        resetUndo(id); sync(id);
      });
      renderHistory();
      window.dispatchEvent(new CustomEvent('daily10-practice-restarted', {detail: {ids}}));
      return result;
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      lock(false);
      if (failure) notice(failure.message + ' 本次未清空答题区。', 'error');
    }
  }
  function showHistory(id, attemptId) {
    const box = document.getElementById('review');
    box.hidden = false; document.getElementById('reviewBtn').setAttribute('aria-expanded', 'true');
    if (id) {
      document.getElementById('reviewSearch').value = id;
      document.getElementById('onlyCurrent').checked = true;
    }
    renderHistory();
    const specific = attemptId && [...box.querySelectorAll('[data-attempt]')].find(a => a.dataset.attempt === attemptId);
    if (specific) {specific.scrollIntoView({block:'center'}); specific.focus({preventScroll:true});}
    else box.scrollIntoView({block:'start'});
  }
  function stamp(value) { return new Date(value).toLocaleString('zh-CN', {hour12: false}); }
  function renderHistory() {
    const all = client.state.attempts;
    document.getElementById('reviewBtn').textContent = '历史作答（' + all.length + '）';
    const kw = document.getElementById('reviewSearch').value.trim().toLowerCase();
    const current = document.getElementById('onlyCurrent').checked;
    const filtered = all.filter(a => (!current || a.issue === SHEET_DATE) && (!kw || (a.id + ' ' + a.q).toLowerCase().includes(kw)));
    document.getElementById('reviewStats').textContent = '共 ' + all.length + ' 条历史作答 · 本期 ' + histories().length + ' 条 · 当前显示 ' + filtered.length + ' 条';
    const groups = new Map();
    [...filtered].reverse().forEach(a => {
      const key = a.issue + ':' + a.id;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    });
    document.getElementById('reviewList').innerHTML = groups.size ? [...groups.values()].map(entries => {
      const q = entries[0];
      return '<details class="rv-group" open><summary>' + esc(q.q) + '<span class="rv-meta">' + esc(q.issue) + ' · 题库 ' + esc(q.id) + ' · ' + entries.length + ' 次</span></summary>' +
        '<div class="rv-entries">' + entries.map(a => '<div class="rv-entry" tabindex="-1" data-attempt="' + esc(a.aid) + '"><div class="rv-tag"><span class="tag redo">' + esc(a.reason) + '</span><span>' + esc(stamp(a.ts)) +
          '</span></div><pre class="rv-text">' + H.render(a.text, a.marks, 'rv-add') + '</pre><div class="rv-actions">' +
          '<button class="linkbtn rv-copy" data-aid="' + esc(a.aid) + '" type="button">复制作答</button>' +
          (a.issue === SHEET_DATE ? '<button class="linkbtn rv-restore" data-aid="' + esc(a.aid) + '" type="button">回填并继续作答</button>' :
            '<a class="nav-lnk" href="' + esc(L.sheet(a.issue,{attempt:a.aid})) + '">查看该期</a>') + '</div></div>').join('') + '</div></details>';
    }).join('') : '<p class="rv-empty">暂无匹配记录。重做前的作答会保存在这里，文字和绿色标记都会保留。</p>';
  }
  function renderNavigation(issues) {
    if (isTopic) {
      ['prevIssue','nextIssue','issueJump'].forEach(id => {document.getElementById(id).hidden = true;});
      document.getElementById('onlyCurrent').closest('label').hidden = true;
      document.getElementById('redoAll').textContent = '重做本组';
      return;
    }
    const index = issues.findIndex(i => i.date === SHEET_DATE);
    document.getElementById('issueJump').innerHTML = issues.map(i => '<option value="' + i.date + '">第 ' + String(i.n).padStart(2, '0') + ' 期 · ' + i.date + '</option>').join('');
    document.getElementById('issueJump').value = SHEET_DATE;
    document.getElementById('issueJump').onchange = e => { location.href = 'daily-10-' + e.target.value + '.html'; };
    [['prevIssue', index - 1], ['nextIssue', index + 1]].forEach(([id, pos]) => {
      const link = document.getElementById(id);
      if (issues[pos]) { link.href = 'daily-10-' + issues[pos].date + '.html'; link.removeAttribute('aria-disabled'); }
      else { link.removeAttribute('href'); link.setAttribute('aria-disabled', 'true'); }
    });
  }
  async function refreshNavigation() {
    if (!ready || isTopic) return;
    try { renderNavigation((await S.api('issues')).issues); } catch (_) {}
  }
  window.addEventListener('focus', refreshNavigation);
  window.addEventListener('daily10-issues-updated', refreshNavigation);
  try {
    client = new S.Client(SHEET_DATE, changed);
    await client.init(); draw(); ready = true;
    renderNavigation(client.state.issues);
    document.getElementById('onlyCurrent').checked = true;
    changed(); renderHistory();
    list.addEventListener('beforeinput', e => {
      if (e.target.matches('.pad')) edits.set(e.target, {start: e.target.selectionStart, end: e.target.selectionEnd});
    });
    list.addEventListener('input', e => { if (e.target.matches('.pad')) input(e.target, e); });
    list.addEventListener('change', e => {
      if (e.target.matches('.check')) client.update(e.target.closest('.q').dataset.id, {mastered: e.target.checked});
    });
    list.addEventListener('click', async e => {
      if (busy) return;
      const q = e.target.closest('.q'); if (!q) return;
      if (e.target.closest('.answer-toggle')) openAnswer(e.target.closest('.answer-toggle'), e.target.closest('.answer-toggle').getAttribute('aria-expanded') !== 'true');
      if (e.target.closest('.history-link')) showHistory(q.dataset.id);
      if (e.target.closest('.redo')) {
        try { await restart([q.dataset.id]); pads.get(q.dataset.id).focus(); } catch (_) {}
      }
    });
    document.getElementById('expandAll').onclick = () => list.querySelectorAll('.answer-toggle').forEach(b => openAnswer(b, true));
    document.getElementById('collapseAll').onclick = () => list.querySelectorAll('.answer-toggle').forEach(b => openAnswer(b, false));
    document.getElementById('redoAll').onclick = async () => { try { await restart([...pads.keys()]); } catch (_) {} };
    document.getElementById('printBtn').onclick = () => window.print();
    document.getElementById('reviewBtn').onclick = () => {
      const box = document.getElementById('review');
      if (box.hidden) showHistory();
      else { box.hidden = true; document.getElementById('reviewBtn').setAttribute('aria-expanded', 'false'); }
    };
    document.getElementById('reviewSearch').oninput = renderHistory;
    document.getElementById('onlyCurrent').onchange = renderHistory;
    document.getElementById('reviewList').onclick = async e => {
      const button = e.target.closest('button[data-aid]'); if (!button || busy) return;
      const a = client.state.attempts.find(a => a.aid === button.dataset.aid); if (!a) return;
      if (button.classList.contains('rv-copy')) {
        try { await navigator.clipboard.writeText(a.text); button.textContent = '已复制'; }
        catch (_) { notice('无法自动复制，请直接选择历史作答文字进行复制。', 'error'); }
      } else {
        // Archive the current draft before replacing it with a historical answer.
        try {
          await restart([a.id]);
          client.update(a.id, {text: a.text, marks: structuredClone(a.marks), compared: a.compared});
          const pad = pads.get(a.id); pad.value = a.text; resetUndo(a.id); sync(a.id);
          await client.flush(a.id);
          pad.scrollIntoView({block: 'center'}); pad.focus();
        } catch (_) {}
      }
    };
    window.addEventListener('beforeprint', () => pads.forEach(p => { p.style.height = Math.max(96, p.scrollHeight) + 'px'; }));
    window.addEventListener('afterprint', () => pads.forEach(p => { p.style.height = ''; }));
    const historyId = params.get('history'), attemptId = params.get('attempt');
    window.DailyPracticeAgent = {
      async context(id, explain) {
        if (busy) throw new Error('正在存档，请稍后再打开 Agent');
        const d = client.drafts.get(id);
        if (!d) throw new Error('请选择本期的一道题');
        if (explain && !d.compared) openAnswer(pads.get(id).closest('.q').querySelector('.answer-toggle'), true);
        await client.flushAll();
        return {issue: SHEET_DATE, questionId: id, compared: d.compared};
      }
    };
    window.dispatchEvent(new Event('daily10-practice-ready'));
    window.addEventListener('miora-note-saved',() => {
      for (const [id,pad] of pads) {
        if (pad.closest('.q').querySelector('.practice-notes').open) loadNotes(id);
      }
    });
    if (attemptId) showHistory(client.state.attempts.find(a => a.aid === attemptId)?.id,attemptId);
    else if (historyId) showHistory(historyId);
    else {
      let id = params.get('question');
      if (!id && params.get('continue') === '1') {
        try {id = localStorage.getItem(resumeKey);} catch (_) {}
        id = pads.has(id) ? id : DATA.find(q => !client.drafts.get(q.id).text.trim())?.id;
      }
      if (pads.has(id)) {
        pads.get(id).closest('.q').scrollIntoView({block:'start'});
        if (params.get('question')) pads.get(id).focus({preventScroll:true});
      }
    }
    client.flushAll().catch(() => {});
  } catch (error) {
    notice(error.message + ' 请双击项目中的 start.vbs 打开练习窗口。', 'error');
    document.querySelectorAll('.toolbar button').forEach(b => b.disabled = true);
  }
})();
