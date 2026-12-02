/* Character ranges use textarea/Selection UTF-16 offsets. No HTML is stored. */
(function (root) {
  'use strict';
  function escape(text) {
    return String(text).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function normalize(ranges, length) {
    const out = [];
    (Array.isArray(ranges) ? ranges : []).filter(r => Array.isArray(r) && r.length === 2 && r.every(Number.isInteger))
      .map(r => [Math.max(0, r[0]), Math.min(length, r[1])]).filter(r => r[1] > r[0])
      .sort((a, b) => a[0] - b[0]).forEach(r => {
        const last = out[out.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
        else out.push(r);
      });
    return out;
  }
  function legacy(text, base) {
    return Number.isInteger(base) && base >= 0 && base < text.length ? [[base, text.length]] : [];
  }
  function render(text, ranges, cls = 'add') {
    let pos = 0, html = '';
    normalize(ranges, text.length).forEach(([start, end]) => {
      html += escape(text.slice(pos, start)) + '<span class="' + cls + '">' + escape(text.slice(start, end)) + '</span>';
      pos = end;
    });
    return html + escape(text.slice(pos));
  }
  function edit(oldText, text, ranges, compared, selection) {
    if (oldText === text && !(compared && selection && selection.end > selection.start)) return normalize(ranges, text.length);
    let start, oldEnd, newEnd;
    // beforeinput disambiguates edits in repeated text (e.g. inserting 'a' in 'aaa').
    if (selection && Number.isInteger(selection.start) && Number.isInteger(selection.end)) {
      const s = selection.start, e = selection.end, n = text.length - (oldText.length - (e - s));
      if (n >= 0 && oldText.slice(0, s) === text.slice(0, s) && oldText.slice(e) === text.slice(s + n)) {
        start = s; oldEnd = e; newEnd = s + n;
      }
    }
    if (start == null) {
      start = 0;
      while (start < oldText.length && start < text.length && oldText[start] === text[start]) start++;
      let suffix = 0;
      while (suffix < oldText.length - start && suffix < text.length - start &&
             oldText[oldText.length - 1 - suffix] === text[text.length - 1 - suffix]) suffix++;
      oldEnd = oldText.length - suffix; newEnd = text.length - suffix;
    }
    const delta = newEnd - oldEnd, result = [];
    normalize(ranges, oldText.length).forEach(([s, e]) => {
      if (s < start) result.push([s, Math.min(e, start)]);
      if (e > oldEnd) result.push([Math.max(s, oldEnd) + delta, e + delta]);
    });
    if (compared && newEnd > start) result.push([start, newEnd]);
    return normalize(result, text.length);
  }
  const api = { escape, normalize, legacy, render, edit };
  root.DailyHighlight = api;
  if (typeof module !== 'undefined') module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
