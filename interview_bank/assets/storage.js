(function () {
  'use strict';
  const PREFIX = 'daily10-v2-pending:';
  const H = DailyHighlight;
  const token = () => crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2);
  function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch (_) { return fallback; }
  }
  async function api(path, options = {}) {
    const {timeoutMs = 6000, ...fetchOptions} = options;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch('/api/' + path, {...fetchOptions, signal: controller.signal,
        headers: {'Content-Type': 'application/json'}, cache: 'no-store'});
      const value = await response.json();
      if (!response.ok) {
        const error = new Error(value.error || '保存失败');
        error.status = response.status;
        throw error;
      }
      return value;
    } catch (error) {
      if (error.status) throw error;
      throw new Error('无法连接本机服务，请通过 start.vbs 打开练习窗口。');
    } finally { clearTimeout(timeout); }
  }
  function download(value, name) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function legacyPayload(state) {
    const drafts = [], attempts = [];
    state.issues.forEach(issue => {
      const key = 'daily10-' + issue.date + '-mastered';
      const notes = read(key + '-notes', {}), compared = read(key + '-compared', {}), split = read(key + '-split', {});
      const mastered = read(key, []);
      state.drafts.filter(d => d.issue === issue.date).forEach(d => {
        const text = typeof notes?.[d.id] === 'string' ? notes[d.id] : '';
        const done = Array.isArray(mastered) && mastered.includes(d.id);
        if (text || compared?.[d.id] || done) drafts.push({...d, text, mastered: done,
          compared: !!compared?.[d.id], marks: H.legacy(text, split?.[d.id])});
      });
    });
    const old = read('daily10-review-v1', []);
    if (Array.isArray(old)) old.forEach(a => {
      let issue = a.date;
      if (!issue) {
        const m = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(a.issue || '');
        if (m) issue = m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0');
      }
      const text = String(a.text || '');
      const time = new Date(a.ts || 0);
      if (issue && !isNaN(time)) attempts.push({issue, id: a.id, text, marks: H.legacy(text, a.base),
        compared: a.base != null, ts: time.toISOString()});
    });
    return {drafts, attempts};
  }
  class Client {
    constructor(issue, onChange) {
      this.issue = issue; this.onChange = onChange || (() => {});
      this.drafts = new Map(); this.state = null; this.cacheError = false;
    }
    key(id) { return PREFIX + this.issue + ':' + id; }
    cache(d) {
      try {
        if (d.pending) localStorage.setItem(this.key(d.id), JSON.stringify(this.payload(d)));
        else localStorage.removeItem(this.key(d.id));
      } catch (_) { this.cacheError = true; }
    }
    payload(d) {
      return {issue: d.issue, id: d.id, text: d.text, marks: H.normalize(d.marks, d.text.length),
        compared: d.compared, mastered: d.mastered, revision: d.revision, mutationId: d.mutationId,
        parentMutationId: d.parentMutationId};
    }
    async init() {
      const topic = this.issue.startsWith('topic-');
      let state = await api(topic ? 'study/sheet?id=' + encodeURIComponent(this.issue) : 'state');
      if (!topic) {
        const legacy = legacyPayload(state);
        if (legacy.drafts.length || legacy.attempts.length) {
          await api('import', {method: 'POST', body: JSON.stringify(legacy)});
          state = await api('state');
        }
      }
      this.state = state;
      for (const saved of state.drafts.filter(d => d.issue === this.issue)) {
        const cached = read(this.key(saved.id), null);
        let d = {...saved, pending: false};
        if (cached && typeof cached.text === 'string') {
          if (cached.mutationId === saved.mutationId) {
            try { localStorage.removeItem(this.key(saved.id)); } catch (_) {}
          } else {
            d = {...saved, ...cached, marks: H.normalize(cached.marks, cached.text.length), pending: true};
            if (cached.revision !== saved.revision) {
              if (cached.parentMutationId === saved.mutationId && cached.revision + 1 === saved.revision) {
                d.revision = saved.revision; delete d.parentMutationId;
              } else d.conflict = true;
            }
          }
        }
        this.drafts.set(d.id, d);
      }
      this.onChange();
      this.retryTimer = setInterval(() => this.flushAll().catch(() => {}), 3000);
      window.addEventListener('online', () => this.flushAll().catch(() => {}));
      window.addEventListener('pagehide', () => {
        for (const d of this.drafts.values()) {
          if (!d.pending || d.conflict) continue;
          const body = JSON.stringify(this.payload(d));
          if (new Blob([body]).size < 60000) fetch('/api/draft', {method: 'PUT',
            headers: {'Content-Type': 'application/json'}, body, keepalive: true}).catch(() => {});
        }
      });
      return this;
    }
    update(id, changes) {
      const d = this.drafts.get(id);
      if (d.inflight) d.parentMutationId = d.sentMutationId;
      Object.assign(d, changes, {pending: true, mutationId: token()});
      this.cache(d); this.onChange(id);
      clearTimeout(d.timer);
      d.timer = setTimeout(() => this.flush(id).catch(() => {}), 300);
    }
    async flush(id) {
      const d = this.drafts.get(id);
      clearTimeout(d.timer);
      if (d.conflict) throw new Error('本题存在版本冲突，请先导出暂存并读取数据库版本。');
      if (d.inflight) {
        await d.inflight;
        return this.flush(id);
      }
      if (!d.pending) return;
      const sent = this.payload(d);
      d.sentMutationId = sent.mutationId;
      d.inflight = (async () => {
        try {
          const saved = await api('draft', {method: 'PUT', body: JSON.stringify(sent)});
          d.revision = saved.revision;
          d.error = null;
          if (sent.mutationId === d.mutationId) d.pending = false;
          delete d.parentMutationId;
          this.cache(d);
        } catch (error) {
          d.error = error.message;
          if (error.status === 409) d.conflict = true;
          throw error;
        } finally { d.inflight = null; this.onChange(id); }
      })();
      await d.inflight;
      if (d.pending) return this.flush(id);
    }
    async flushAll() { await Promise.all([...this.drafts.keys()].map(id => this.flush(id))); }
    async restart(ids) {
      await this.flushAll();
      const expected = Object.fromEntries(ids.map(id => [id, this.drafts.get(id).revision]));
      const result = await api('restart', {method: 'POST', body: JSON.stringify({issue: this.issue,
        ids, expected, requestId: token()})});
      result.drafts.forEach(d => { this.drafts.set(d.id, {...d, pending: false}); this.cache(d); });
      this.state.attempts = result.attempts;
      this.onChange();
      return result;
    }
    exportPending() {
      const drafts = [...this.drafts.values()].filter(d => d.pending).map(d => this.payload(d));
      const ts = new Date().toISOString();
      download({drafts, attempts: drafts.map(d => ({...d, ts, reason: '本机暂存'})), savedAt: ts}, 'daily10-unsynced-' + this.issue + '.json');
    }
    resolveConflicts() {
      this.exportPending();
      for (const d of this.drafts.values()) if (d.conflict) localStorage.removeItem(this.key(d.id));
      location.reload();
    }
  }
  window.DailyStorage = {api, Client, download, token};
})();
