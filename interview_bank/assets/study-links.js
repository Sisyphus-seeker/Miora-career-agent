(function () {
  'use strict';
  const esc = DailyHighlight.escape;
  function href(tab, params = {}) {
    const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value != null && value !== ''));
    return 'index.html#study/' + tab + (query.size ? '?' + query : '');
  }
  function sheet(issue, params = {}) {
    const filename = /^topic-[0-9a-f-]{36}$/.test(issue) ? issue : /^\d{4}-\d{2}-\d{2}$/.test(issue) ? 'daily-10-' + issue : '';
    if (!filename) return '';
    const query = new URLSearchParams(params);
    return filename + '.html' + (query.size ? '?' + query : '');
  }
  function citations(sources) {
    return (sources || []).map(ref => '<a class="study-citation" href="' +
      esc(href('knowledge',{id:ref.id,version:ref.version,part:ref.part})) + '">' +
      esc(ref.title + ' · ' + ref.label) + '</a>').join(' ');
  }
  window.StudyLinks = {href, sheet, citations};
})();
