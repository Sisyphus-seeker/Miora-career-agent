(function () {
  'use strict';
  const status = document.getElementById('daily-status');
  const open = document.getElementById('daily-open');
  const check = document.getElementById('daily-check');
  let busy = false, published = '';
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
        status.dataset.state = value.error ? 'error' : '';
        if (value.error) status.textContent = '今日选题暂未完成：' + value.error + '。可点击检查重试，历史期次仍可练习。';
        else if (value.ready) {
          const issue = value.issue;
          status.textContent = value.date + ' · 第 ' + String(issue.n).padStart(2, '0') + ' 期';
        } else status.textContent = '今日题目尚未就绪，请点击检查重试。';
      }
      if (open) {
        open.hidden = !value.ready;
        if (value.ready) open.href = value.issue.url;
      }
      const homeLink = document.getElementById('home-daily-open');
      if (homeLink && value.ready) homeLink.href = value.issue.url;
      if (value.ready && published !== value.issue.date) {
        published = value.issue.date;
        window.dispatchEvent(new Event('daily10-issues-updated'));
      }
    } catch (error) {
      if (status) { status.textContent = error.message; status.dataset.state = 'error'; }
    } finally {
      busy = false;
      if (check) check.disabled = false;
    }
  }
  if (check) check.onclick = () => refresh(true);
  window.addEventListener('focus', () => refresh());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
  refresh();
})();
