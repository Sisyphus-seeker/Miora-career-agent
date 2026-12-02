"""Daily publication/rotation regression tests. Only isolated databases and local HTTP."""
import copy
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import datetime as dt
import json
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
from urllib.request import Request, urlopen
from urllib.error import HTTPError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import Store, SCHEMA, CATALOG, Handler, ThreadingHTTPServer
from daily_issues import IssueCatalog, DailyScheduler, chapter_id, today


class DailyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / 'daily.sqlite3')

    def tearDown(self):
        self.temp.cleanup()

    def fresh(self, bank):
        store = Store.__new__(Store)
        store.path = Path(self.temp.name) / 'custom.sqlite3'
        with store.connect() as db: db.executescript(SCHEMA)
        store.catalog = IssueCatalog(store, [], bank)
        return store

    def test_balanced_today_and_repeated_start_are_immutable(self):
        old = self.store.catalog.issues()
        issue, created = self.store.catalog.ensure('2026-12-01')
        self.assertTrue(created)
        self.assertEqual(issue['n'], len(old) + 1)
        self.assertEqual(Counter(chapter_id(q['chapter']) for q in issue['questions']), {str(i): 2 for i in range(1, 6)})
        self.assertEqual(len({q['id'] for q in issue['questions']}), 10)
        originals = {q['id'] for i in old for q in i['questions']}
        self.assertTrue(originals.isdisjoint(q['id'] for q in issue['questions']))
        self.assertEqual(self.store.catalog.ensure('2026-12-01'), (issue, False))
        reopened = Store(self.store.path)
        self.assertEqual(reopened.catalog.ensure('2026-12-01'), (issue, False))
        self.assertEqual(reopened.catalog.issues()[:len(old)], old)
        self.assertEqual(len(reopened.state()['drafts']), len(originals) + 10)

    def test_concurrent_publication_has_one_winner(self):
        with ThreadPoolExecutor(max_workers=6) as pool:
            results = list(pool.map(lambda _: self.store.catalog.ensure('2026-12-01'), range(12)))
        self.assertEqual(sum(created for _, created in results), 1)
        self.assertTrue(all(issue == results[0][0] for issue, _ in results))
        self.assertEqual(len(self.store.issues()), len(CATALOG) + 1)

    def test_entire_bank_finishes_before_next_cycle_and_exhausted_chapters_fill(self):
        bank = self.store.catalog.bank
        size = len(bank)
        remaining = size - sum(len(issue['questions']) for issue in CATALOG)
        for n in range((remaining + 9) // 10 + 1):
            self.store.catalog.ensure((dt.date(2026, 12, 1) + dt.timedelta(days=n)).isoformat())
        with self.store.connect() as db:
            rows = db.execute('SELECT cycle,qid,chapter FROM daily_questions ORDER BY issue').fetchall()
        first = [r for r in rows if r['cycle'] == 1]
        self.assertEqual(len(first), size)
        self.assertEqual(len({r['qid'] for r in first}), size)
        self.assertEqual({r['qid'] for r in first}, set(self.store.catalog.bank_by_id))
        self.assertTrue(all(r['cycle'] == 1 for r in rows[:size]))
        self.assertTrue(all(r['cycle'] == 2 for r in rows[size:]))
        self.assertEqual(Counter(r['chapter'] for r in first), Counter(chapter_id(q['chapter']) for q in bank))
        uneven = self.fresh([{'id': str(i), 'q': str(i), 'chapter': '1' if i < 24 else '2'} for i in range(26)])
        uneven.catalog.ensure('2026-12-01')
        later, _ = uneven.catalog.ensure('2026-12-02')
        self.assertEqual(len(later['questions']), 10)
        self.assertNotIn('2', [chapter_id(q['chapter']) for q in later['questions']])

    def test_partial_cycle_boundary_never_duplicates_within_issue(self):
        bank = [{'id':str(n),'q':'题 '+str(n),'chapter':'1','page':1,'answer':'原文'} for n in range(13)]
        store = self.fresh(bank)
        first, _ = store.catalog.ensure('2026-12-01')
        second, _ = store.catalog.ensure('2026-12-02')
        self.assertEqual(len({q['id'] for q in second['questions']}), 10)
        self.assertEqual(Counter(q['cycle'] for q in second['questions']), {1:3,2:7})
        self.assertEqual(len({q['id'] for q in first['questions'] + [q for q in second['questions'] if q['cycle'] == 1]}), 13)

    def test_old_drafts_marks_history_survive_daily_publication(self):
        old = CATALOG[-1]; qid = old['questions'][0]['id']
        data = dict(issue=old['date'], id=qid, text='原答案补充', marks=[[3,5]], compared=True,
                    mastered=True, revision=0, mutationId='before-day')
        self.store.save(data)
        self.store.restart(dict(issue=old['date'], ids=[qid], expected={qid:1}, requestId='archive'))
        data.update(text='继续写', marks=[[1,3]], revision=2, mutationId='continue')
        self.store.save(data)
        before = self.store.state()
        self.store.catalog.ensure('2026-12-01')
        after = self.store.state()
        self.assertEqual([d for d in after['drafts'] if d['issue'] <= '2026-11-30'], before['drafts'])
        self.assertEqual(after['attempts'], before['attempts'])

    def test_new_issue_answers_history_and_backup_restore(self):
        issue, _ = self.store.catalog.ensure('2026-12-01'); q = issue['questions'][0]
        self.store.save(dict(issue=issue['date'], id=q['id'], text='本期新增', marks=[[2,4]], compared=True,
                             revision=0, mutationId='new'))
        self.store.restart(dict(issue=issue['date'], ids=[q['id']], expected={q['id']:1}, requestId='redo'))
        state = self.store.state(); state['issueCatalog'] = self.store.catalog.issues()
        other = Store(Path(self.temp.name) / 'restored.sqlite3')
        other.import_legacy(state); other.import_legacy(state)
        self.assertEqual(other.catalog.get(issue['date']), issue)
        self.assertEqual(other.state()['attempts'], state['attempts'])
        self.assertEqual(other.state()['attempts'][0]['q'], q['q'])
        self.assertIn(q['id'], other.catalog.render(issue['date']))
        self.assertFalse(other.catalog.ensure(issue['date'])[1])

    def test_snapshots_outlive_source_changes_and_render_script_safely(self):
        issue, _ = self.store.catalog.ensure('2026-12-01')
        original = self.store.catalog.bank_by_id[issue['questions'][0]['id']]['q']
        self.store.catalog.bank_by_id[issue['questions'][0]['id']]['q'] = 'changed'
        self.assertNotEqual(self.store.catalog.get('2026-12-01')['questions'][0]['q'], 'changed')
        self.store.catalog.bank_by_id[issue['questions'][0]['id']]['q'] = original
        exported = copy.deepcopy(self.store.catalog.get('2026-12-01'))
        exported['questions'][0]['q'] = '</script><script>alert(1)</script>{{NUMBER}}'
        other = Store(Path(self.temp.name) / 'unsafe.sqlite3')
        other.catalog.import_issues([exported])
        html = other.catalog.render('2026-12-01')
        self.assertNotIn('</script><script>alert(1)', html)
        self.assertIn('\\u003c/script\\u003e', html)
        self.assertIn('{{NUMBER}}', html)  # Replacements never re-process question text.

    def test_import_cannot_replace_existing_and_rejects_cycle_conflicts(self):
        issue, _ = self.store.catalog.ensure('2026-12-01')
        changed = copy.deepcopy(issue); changed['questions'][0]['q'] = 'overwrite'
        self.store.catalog.import_issues([changed])
        self.assertEqual(self.store.catalog.get('2026-12-01'), issue)
        changed['date'] = '2026-12-02'
        with self.assertRaises(ValueError): self.store.catalog.import_issues([changed])
        self.assertIsNone(self.store.catalog.get('2026-12-02'))
        changed['questions'][0]['id'] = 'unknown'
        with self.assertRaises(ValueError): self.store.catalog.import_issues([changed])

    def test_startup_midnight_no_backfill_and_shutdown(self):
        day = ['2026-12-01']
        scheduler = DailyScheduler(self.store, lambda: day[0], .02)
        scheduler.start()
        try:
            self.assertTrue(scheduler.status()['ready'])
            self.assertEqual(len(self.store.issues()), len(CATALOG) + 1)
            day[0] = '2026-12-02'
            deadline = time.monotonic() + 2
            while not self.store.catalog.get(day[0]) and time.monotonic() < deadline: time.sleep(.02)
            self.assertTrue(scheduler.status()['ready'])
        finally: scheduler.close()
        self.assertFalse(scheduler.thread.is_alive())
        day[0] = '2026-12-06'
        with self.assertRaises(ValueError): scheduler.check()
        self.assertIsNone(self.store.catalog.get(day[0]))
        reopened = DailyScheduler(self.store, lambda: day[0], .02)
        reopened.start(); reopened.close()
        self.assertIsNone(self.store.catalog.get('2026-12-03'))
        self.assertEqual(len(self.store.issues()), len(CATALOG) + 3)

    def test_generation_failure_is_retryable_and_keeps_old_issues(self):
        scheduler = DailyScheduler(self.store, lambda: '2026-12-01')
        with patch.object(self.store.catalog, 'ensure', side_effect=ValueError('test unavailable')):
            with self.assertRaises(ValueError): scheduler.check()
        self.assertIn('test unavailable', scheduler.status()['error'])
        self.assertEqual(len(self.store.issues()), len(CATALOG))
        self.assertTrue(scheduler.check()['ready'])
        self.assertEqual(scheduler.status()['error'], '')

    def test_check_date_stays_consistent_at_the_midnight_boundary(self):
        clock = iter(['2026-12-01', '2026-12-02'])
        scheduler = DailyScheduler(self.store, lambda: next(clock))
        result = scheduler.check()
        self.assertEqual(result['date'], result['issue']['date'])
        self.assertEqual(result['date'], '2026-12-01')

    def test_timezone_and_dates(self):
        with patch('daily_issues.dt') as clock:
            clock.datetime.now.return_value = dt.datetime(2026,12,2,0,0,tzinfo=dt.timezone(dt.timedelta(hours=8)))
            self.assertEqual(today(), '2026-12-02')
        for day in ['2026-02-30','../foo','2026-1-01',None]:
            with self.assertRaises(ValueError): self.store.catalog.ensure(day)

    def test_http_dynamic_page_daily_check_export_and_agent_tool(self):
        core = ThreadingHTTPServer(('127.0.0.1',0), Handler); core.store = self.store
        core.daily = DailyScheduler(self.store, lambda: '2026-12-01')
        thread = threading.Thread(target=core.serve_forever, daemon=True); thread.start()
        url = 'http://127.0.0.1:' + str(core.server_port)
        def get(path, body=None):
            req = Request(url+path, data=None if body is None else json.dumps(body).encode(), headers={'Content-Type':'application/json'})
            with urlopen(req, timeout=5) as response: return json.load(response)
        try:
            self.assertFalse(get('/api/daily/status')['ready'])
            self.assertTrue(get('/api/daily/check', {})['ready'])
            self.assertFalse(get('/api/daily/check', {})['created'])
            with urlopen(url+'/daily-10-2026-12-01.html') as response:
                html = response.read().decode()
                self.assertIn('const SHEET_DATE = "2026-12-01"', html)
                self.assertIn(f'第 <strong>{len(CATALOG) + 1:02d}</strong> 期', html)
                self.assertIn('assets/daily.js', html)
            with self.assertRaises(HTTPError): urlopen(url+'/daily-10-2099-01-01.html')
            exported = get('/api/export')
            self.assertEqual(len(exported['issueCatalog']), len(CATALOG) + 1)
            self.assertEqual(len(get('/api/issues')['issues']), len(CATALOG) + 1)
            from agent_backend import get_agent
            agent = get_agent(core)
            daily = agent.tool({'name':'get_daily_issue'}, {'mode':'hint'})
            self.assertEqual(len(daily['questions']),10)
            self.assertNotIn('answer', str(daily['questions']))
            qid = daily['questions'][0]['id']
            ref = agent.tool({'name':'get_question','args':{'id':qid}}, {'issue':daily['date'],'mode':'explain'})
            self.assertEqual(ref['points'], self.store.catalog.question(daily['date'], qid)['points'])
            self.assertIsNone(agent.process)  # Daily checks don't start Node or call any model.
        finally:
            core.daily.close()
            if getattr(core,'agent',None): core.agent.close()
            core.shutdown(); core.server_close(); thread.join()


if __name__ == '__main__': unittest.main(verbosity=2)
