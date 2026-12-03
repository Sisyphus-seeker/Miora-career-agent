(function () {
  'use strict';
  const S = DailyStorage;
  const status = document.getElementById('saveStatus');
  document.getElementById('exportBtn').onclick = async () => {
    try { await window.MioraResume?.flush(); S.download(await S.api('export',{timeoutMs:60000}), 'miora-backup-' + new Date().toISOString().slice(0, 10) + '.json'); }
    catch (error) { status.textContent = error.message; status.dataset.state = 'error'; }
  };
  document.getElementById('importFile').onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      if (file.size > 100000000) throw new Error('JSON 备份文件需小于 100 MB。');
      await window.MioraResume?.flush();
      await S.api('import', {method: 'POST', body: await file.text(), timeoutMs: 60000});
      window.dispatchEvent(new Event('daily10-issues-updated'));
      status.textContent = '导入完成，已有内容已保留。'; status.dataset.state = 'success';
    } catch (error) { status.textContent = '导入失败：' + error.message; status.dataset.state = 'error'; }
    finally { e.target.value = ''; }
  };
})();
