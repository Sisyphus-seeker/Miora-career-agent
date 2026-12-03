(function () {
  'use strict';
  const status = document.getElementById('daily-status');
  const open = document.getElementById('daily-open');
  const check = document.getElementById('daily-check');
  const homeLink = document.getElementById('home-daily-open');
  let busy = false, published = '';
  function render(value, progress, error = '') {
    if (!status) return;
    const issue = value?.issue;
    const available = !!issue;
    const count = issue?.count || 0, answered = progress?.answered || 0;
    const complete = available && answered >= count;
    const label = complete ? '复盘今日' : answered ? '继续作答' : '开始练习';
    const href = complete ? StudyLinks.href('review',{kind:'daily',after:issue.date,before:issue.date}) :
      available ? StudyLinks.sheet(issue.date,{continue:1}) : StudyLinks.href('practice');
    status.dataset.state = available ? '' : 'error';
    status.textContent = available ? issue.date + ' · 第 ' + String(issue.n).padStart(2,'0') + ' 期' :
      error || (value?.error ? '今日选题暂未完成：' + value.error : '今日题目尚未就绪，可稍后重试。');
    check.hidden = available;
    open.hidden = !available;
    open.href = href;
    open.textContent = label;
    document.getElementById('daily-progress-wrap').hidden = !available;
    if (available) {
      const bar = document.getElementById('daily-progress');
      bar.max = count;
      bar.value = answered;
      document.getElementById('daily-progress-text').textContent = '已作答 ' + answered + ' / ' + count + ' · 已掌握 ' + (progress?.mastered || 0);
    }
    homeLink.href = href;
    document.getElementById('home-daily-progress').textContent = available ? '已作答 ' + answered + ' / ' + count : '查看今日练习状态';
    document.getElementById('home-daily-action').textContent = available ? label : '查看练习';
  }
  async function refresh(manual = false) {
    if (busy) return;
    busy = true;
    if (check) check.disabled = true;
    if (manual && status) status.textContent = '正在检查今日题目…';
    try {
      let value = await DailyStorage.api(manual ? 'daily/check' : 'daily/status',
        manual ? {method: 'POST', body: '{}'} : {});
      // A foreground tab can beat the server's midnight timer by a few seconds.
      if (!value.ready && !manual && !value.error) {
        value = await DailyStorage.api('daily/check', {method: 'POST', body: '{}'});
      }
      if (status) {
        const progress = value.ready ? await DailyStorage.api('study/daily-progress?id=' + encodeURIComponent(value.date)) : null;
        render(value,progress?.items[0]);
      }
      if (value.ready && published !== value.issue.date) {
        published = value.issue.date;
        window.dispatchEvent(new Event('daily10-issues-updated'));
      }
    } catch (error) {
      if (status) render(null,null,error.message);
    } finally {
      busy = false;
      if (check) check.disabled = false;
    }
  }
  if (check) check.onclick = () => refresh(true);
  window.addEventListener('focus', () => refresh());
  window.addEventListener('pageshow', () => refresh());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  refresh();
})();
