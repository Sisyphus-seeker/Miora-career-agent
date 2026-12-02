import importlib.util
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('daily10_server', ROOT / 'server.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class BackendTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'test.sqlite3'
        self.store = m.Store(self.path)
        self.key = next(iter(m.QUESTIONS))

    def tearDown(self):
        self.temp.cleanup()

    def item(self, **changes):
        return dict(issue=self.key[0], id=self.key[1], text='原答案补充', marks=[[3, 5]],
                    compared=True, mastered=True, revision=0, mutationId='save-1', **changes)

    def test_built_in_questions_have_drafts(self):
        self.assertEqual(len(self.store.state()['drafts']), len(m.QUESTIONS))
        self.assertEqual(len(self.store.state()['issues']), len(m.CATALOG))

    def test_save_and_reopen_database(self):
        saved = self.store.save(self.item())
        state = m.Store(self.path).state()
        restored = next(d for d in state['drafts'] if (d['issue'], d['id']) == self.key)
        self.assertEqual(restored, saved)
        self.assertEqual(restored['marks'], [[3, 5]])

    def test_duplicate_save_is_idempotent(self):
        self.assertEqual(self.store.save(self.item()), self.store.save(self.item()))

    def test_stale_tab_cannot_overwrite(self):
        self.store.save(self.item())
        stale = self.item(); stale.update(text='旧页面', marks=[], mutationId='save-2')
        with self.assertRaises(m.Conflict): self.store.save(stale)
        self.assertEqual(self.store.state()['drafts'][0]['text'], '原答案补充')

    def test_inflight_followup_after_reload(self):
        self.store.save(self.item())
        followup = self.item(); followup.update(text='继续输入', marks=[], mutationId='save-2', parentMutationId='save-1')
        self.assertEqual(self.store.save(followup)['text'], '继续输入')

    def test_restart_archives_and_resets(self):
        saved = self.store.save(self.item())
        request = dict(issue=self.key[0], ids=[self.key[1]], expected={self.key[1]: saved['revision']}, requestId='reset-1')
        result = self.store.restart(request)
        d, a = result['drafts'][0], result['attempts'][0]
        self.assertEqual(d['text'], '')
        self.assertEqual(d['marks'], [])
        self.assertFalse(d['compared'])
        self.assertTrue(d['mastered'])
        self.assertEqual(a['text'], saved['text'])
        self.assertEqual(a['marks'], saved['marks'])
        self.assertEqual(self.store.restart(request), result)
        self.assertEqual(len(self.store.state()['attempts']), 1)

    def test_bulk_reset_is_atomic(self):
        self.store.save(self.item())
        ids = [qid for issue, qid in m.QUESTIONS if issue == self.key[0]]
        expected = {qid: 0 for qid in ids}
        with self.assertRaises(m.Conflict):
            self.store.restart(dict(issue=self.key[0], ids=ids, expected=expected, requestId='atomic'))
        self.assertEqual(len(self.store.state()['attempts']), 0)
        self.assertEqual(self.store.state()['drafts'][0]['text'], '原答案补充')

    def test_multiple_rounds_preserved(self):
        first = self.store.save(self.item())
        self.store.restart(dict(issue=self.key[0], ids=[self.key[1]], expected={self.key[1]: 1}, requestId='r1'))
        second = self.item(); second.update(revision=2, mutationId='s2', text='第二轮', marks=[[0, 3]])
        self.store.save(second)
        self.store.restart(dict(issue=self.key[0], ids=[self.key[1]], expected={self.key[1]: 3}, requestId='r2'))
        attempts = self.store.state()['attempts']
        self.assertEqual([a['text'] for a in attempts], [first['text'], '第二轮'])

    def test_utf16_and_invalid_marks(self):
        data = self.item(); data.update(text='😀补充', marks=[[2, 4]])
        self.assertEqual(self.store.save(data)['marks'], [[2, 4]])
        data.update(revision=1, mutationId='bad', marks=[[0, 5]])
        with self.assertRaises(ValueError): self.store.save(data)

    def test_import_does_not_overwrite_or_duplicate(self):
        self.store.save(self.item())
        legacy = self.item(); legacy.update(text='旧内容', marks=[])
        a = dict(legacy, aid='historical', ts='2026-11-30T00:00:00Z')
        self.store.import_legacy(dict(drafts=[legacy], attempts=[a]))
        self.store.import_legacy(dict(drafts=[legacy], attempts=[a]))
        state = self.store.state()
        self.assertEqual(state['drafts'][0]['text'], '原答案补充')
        self.assertEqual(len(state['attempts']), 1)

    def test_export_restores_fresh_database(self):
        self.store.save(self.item())
        self.store.restart(dict(issue=self.key[0], ids=[self.key[1]], expected={self.key[1]: 1}, requestId='backup'))
        state = self.store.state()
        other = m.Store(Path(self.temp.name) / 'other.sqlite3')
        other.import_legacy(state)
        self.assertEqual(other.state()['attempts'], state['attempts'])

    def test_http_contract_and_origin(self):
        server = m.ThreadingHTTPServer(('127.0.0.1', 0), m.Handler)
        server.store = self.store
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        url = 'http://127.0.0.1:' + str(server.server_port)
        try:
            with urlopen(url + '/api/state') as response:
                self.assertEqual(len(json.load(response)['drafts']), len(m.QUESTIONS))
            req = Request(url + '/api/draft', json.dumps(self.item()).encode(), method='PUT', headers={'Content-Type': 'application/json'})
            with urlopen(req) as response: self.assertEqual(json.load(response)['revision'], 1)
            req.add_header('Origin', 'https://example.com')
            with self.assertRaises(HTTPError) as error: urlopen(req)
            self.assertEqual(error.exception.code, 403)
            with self.assertRaises(HTTPError): urlopen(url + '/data/daily10.sqlite3')
        finally:
            server.shutdown(); server.server_close(); thread.join()


if __name__ == '__main__': unittest.main(verbosity=2)
