(async function () {
  'use strict';
  const H = DailyHighlight, S = DailyStorage, esc = H.escape;
  const status = document.getElementById('saveStatus');
  let state;
  function render() {
    const issues = state.issues, attempts = state.attempts;
    const covered = new Set(attempts.map(a => a.id));
    const stats = [[issues.length, '累计期数'], [issues.reduce((n, i) => n + i.count, 0), '累计题目'],
      [attempts.length, '历史作答'], [covered.size, '历史覆盖题目'], [state.drafts.filter(d => d.mastered).length, '已掌握']];
    document.getElementById('stats').innerHTML = stats.map(([n, label]) => '<div class="stat"><b>' + n + '</b><span>' + label + '</span></div>').join('');
    const select = document.getElementById('jumpSel'), previous = select.value;
    select.innerHTML = issues.map(i => '<option value="' + i.date + '">第 ' + String(i.n).padStart(2, '0') + ' 期 · ' + i.date + '</option>').join('');
    select.value = issues.some(i => i.date === previous) ? previous : issues[issues.length - 1].date;
    document.getElementById('openBtn').onclick = () => { location.href = 'daily-10-' + select.value + '.html'; };
    document.getElementById('cards').innerHTML = [...issues].reverse().map((issue, index) => {
      const drafts = state.drafts.filter(d => d.issue === issue.date);
      const mastered = drafts.filter(d => d.mastered).length;
      const count = attempts.filter(a => a.issue === issue.date).length;
      return '<a class="card' + (index === 0 ? ' latest' : '') + '" href="daily-10-' + issue.date + '.html">' +
        '<div class="card-top"><span class="card-n">第 ' + String(issue.n).padStart(2, '0') + ' 期</span>' + (index === 0 ? '<span class="tag">最新</span>' : '') +
        '</div><div class="card-date">' + issue.date + '</div><div class="bar"><i style="width:' + mastered / issue.count * 100 + '%"></i></div>' +
        '<div class="card-meta">已掌握 ' + mastered + ' / ' + issue.count + ' · 历史 ' + count + ' 条 · 草稿 ' + drafts.filter(d => d.text.trim()).length + ' 题</div>' +
        '<div class="card-cta">打开试卷</div></a>';
    }).join('');
    document.getElementById('timeline').innerHTML = attempts.length ? attempts.slice(-12).reverse().map(a => {
      const cut = a.text.slice(0, 160);
      return '<a class="tl-item" href="daily-10-' + a.issue + '.html?history=' + encodeURIComponent(a.id) + '">' +
        '<span class="tl-time">' + esc(new Date(a.ts).toLocaleString('zh-CN', {hour12: false})) + '</span>' +
        '<span class="tl-tag redo">' + esc(a.reason) + '</span><span class="tl-q">' + esc(a.q) + '</span>' +
        '<span class="tl-txt">' + H.render(cut, H.normalize(a.marks, cut.length), 'rv-add') + (a.text.length > 160 ? '…' : '') + '</span></a>';
    }).join('') : '<p class="empty">还没有历史作答。重做本题或本期后，可以在这里查看此前的答案和绿色标记。</p>';
  }
  async function refresh() {
    try {
      state = await S.api('state'); render();
      status.textContent = ''; status.dataset.state = 'saved';
    } catch (error) { status.textContent = error.message + ' 请双击 start.vbs 启动。'; status.dataset.state = 'error'; }
  }
  document.getElementById('exportBtn').onclick = async () => {
    try { await window.MioraResume?.flush(); S.download(await S.api('export'), 'miora-backup-' + new Date().toISOString().slice(0, 10) + '.json'); }
    catch (error) { status.textContent = error.message; status.dataset.state = 'error'; }
  };
  document.getElementById('importFile').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (file.size > 50000000) throw new Error('备份文件需小于 50 MB。');
      await window.MioraResume?.flush();
      await S.api('import', {method: 'POST', body: await file.text()});
      await refresh();
      window.dispatchEvent(new Event('daily10-issues-updated'));
      status.textContent = '导入完成，已有内容已保留。'; status.dataset.state = 'success';
    } catch (error) { status.textContent = '导入失败：' + error.message; status.dataset.state = 'error'; }
    finally { e.target.value = ''; }
  };
  window.addEventListener('pageshow', refresh);
  window.addEventListener('focus', refresh);
  window.addEventListener('daily10-issues-updated', refresh);
  async function loadNotes() {
    try {
      const notes = await S.api('agent/notes');
      document.getElementById('workspace-notes').innerHTML = notes.length ? notes.map(n => '<details class="workspace-note"><summary>' + esc(new Date(n.created_at).toLocaleString('zh-CN')) + (n.qid ? ' · 题目 ' + esc(n.qid) : '') + '</summary><pre>' + esc(n.content) + '</pre></details>').join('') : '<div class="panel empty-state"><p>还没有学习笔记</p><small>与 miora 聊聊，把值得回看的讲解保存下来。</small></div>';
    } catch (error) {document.getElementById('workspace-notes').textContent = error.message;}
  }
  window.addEventListener('miora-view-change', e => {if (e.detail.view === 'notes') loadNotes();});
  loadNotes();
  await refresh();
})();
