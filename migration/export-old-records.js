/* 在旧版网页的浏览器开发者工具中执行。只读，不修改或上传任何记录。 */
(() => {
  const read = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; } };
  const marks = (text, base) => Number.isInteger(base) && base >= 0 && base < text.length ? [[base, text.length]] : [];
  const dates = new Set();
  for (let i = 0; i < localStorage.length; i++) {
    const match = /^daily10-(\d{4}-\d{2}-\d{2})-mastered/.exec(localStorage.key(i));
    if (match) dates.add(match[1]);
  }
  const drafts = [], attempts = [];
  for (const issue of dates) {
    const key = 'daily10-' + issue + '-mastered';
    const notes = read(key + '-notes', {}), compared = read(key + '-compared', {}), split = read(key + '-split', {}), mastered = read(key, []);
    const ids = new Set([...Object.keys(notes || {}), ...Object.keys(compared || {}), ...(Array.isArray(mastered) ? mastered : [])]);
    for (const id of ids) {
      const text = typeof notes?.[id] === 'string' ? notes[id] : '';
      drafts.push({issue, id, text, marks: marks(text, split?.[id]), compared: !!compared?.[id], mastered: Array.isArray(mastered) && mastered.includes(id)});
    }
  }
  const old = read('daily10-review-v1', []);
  if (Array.isArray(old)) for (const a of old) {
    let issue = a.date;
    if (!issue) {
      const m = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(a.issue || '');
      if (m) issue = m[1] + '-' + m[2].padStart(2,'0') + '-' + m[3].padStart(2,'0');
    }
    const date = new Date(a.ts || 0), text = String(a.text || '');
    if (issue && !isNaN(date)) attempts.push({issue, id:a.id, text, marks:marks(text,a.base), compared:a.base != null, ts:date.toISOString(), reason:a.reason || '旧版导入'});
  }
  const url = URL.createObjectURL(new Blob([JSON.stringify({drafts, attempts}, null, 2)], {type:'application/json'}));
  const link = document.createElement('a');
  link.href = url; link.download = 'daily10-legacy-records.json'; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  console.log('已导出 ' + drafts.length + ' 题草稿与 ' + attempts.length + ' 条历史记录。旧版记录保持原样。');
})();
