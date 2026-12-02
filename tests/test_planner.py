import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from server import Store, Handler, ThreadingHTTPServer
from planner_backend import PlannerConflict


class PlannerTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.store=Store(Path(self.temp.name)/'test.sqlite3');self.p=self.store.planner
    def tearDown(self): self.temp.cleanup()
    def event(self, **kwargs): return dict(id='event-1',kind='event',title='面试',date='2026-12-01',start='10:00',end='11:00',revision=0,**kwargs)
    def test_create_edit_reopen(self):
        saved=self.p.save(self.event());saved.update(title='技术面',notes='复习 RAG',location='线上')
        edited=self.p.save(saved)
        self.assertEqual(edited['revision'],2)
        self.assertEqual(Store(self.store.path).planner.state()['items'],[edited])
    def test_complete_and_undo_todo(self):
        item=self.p.save(dict(id='todo-1',kind='todo',title='复习',date='',revision=0))
        done=self.p.save(dict(item,done=True));self.assertTrue(done['done'])
        self.assertFalse(self.p.save(dict(done,done=False))['done'])
    def test_conflicts_dont_overwrite(self):
        initial=self.event();self.p.save(initial)
        with self.assertRaises(PlannerConflict): self.p.save(dict(initial,title='旧内容'))
        with self.assertRaises(PlannerConflict): self.p.delete(dict(id='event-1',revision=0))
        self.assertEqual(self.p.state()['items'][0]['title'],'面试')
    def test_delete_and_import_do_not_resurrect(self):
        saved=self.p.save(self.event());backup=self.p.export();self.p.delete(saved)
        self.assertEqual(self.p.state()['items'],[])
        self.p.import_records(backup);self.assertEqual(self.p.state()['items'],[])
        with self.assertRaises(PlannerConflict): self.p.save(saved)
    def test_backup_merge_into_fresh_database(self):
        self.p.save(self.event());self.p.save(dict(kind='todo',title='完善简历',date='2026-12-02'))
        other=Store(Path(self.temp.name)/'other.sqlite3').planner
        other.import_records(self.p.export());other.import_records(self.p.export())
        self.assertEqual(other.state(),self.p.state())
    def test_invalid_schedule_and_limits(self):
        for change in [dict(title=' '),dict(date='2026-02-30'),dict(start='25:00'),dict(end='09:00'),dict(end=''),dict(title='a'*301)]:
            body=self.event();body.update(change)
            with self.assertRaises(ValueError): self.p.save(body)
        self.assertEqual(self.p.state()['items'],[])
        body=self.event();body.update(start='',end='');self.assertEqual(self.p.save(body)['start'],'')
    def test_invalid_import_is_atomic(self):
        item=self.p.save(self.event());other=Store(Path(self.temp.name)/'other.sqlite3').planner
        with self.assertRaises(ValueError): other.import_records([item,dict(item,id='other',date='bad')])
        self.assertEqual(other.state()['items'],[])
    def test_existing_practice_is_untouched(self):
        before=self.store.state();self.p.save(self.event());self.assertEqual(self.store.state(),before)
    def test_http_roundtrip_export_and_import(self):
        core=ThreadingHTTPServer(('127.0.0.1',0),Handler);core.store=self.store
        t=threading.Thread(target=core.serve_forever,daemon=True);t.start();base='http://127.0.0.1:'+str(core.server_port)
        def api(path,data=None,method=None):
            req=Request(base+path,None if data is None else json.dumps(data).encode(),method=method,headers={'Content-Type':'application/json'})
            with urlopen(req,timeout=4) as r:return json.load(r)
        try:
            saved=api('/api/planner/item',self.event(),'PUT')
            self.assertEqual(api('/api/planner')['items'],[saved])
            with self.assertRaises(HTTPError) as e:api('/api/planner/item',self.event(),'PUT')
            self.assertEqual(e.exception.code,409)
            exported=api('/api/export');self.assertEqual(exported['planner'],[saved])
            api('/api/import',exported);self.assertEqual(len(self.p.state()['items']),1)
            api('/api/planner/delete',saved);self.assertEqual(api('/api/planner')['items'],[])
        finally:
            if getattr(core,'agent',None):core.agent.close()
            core.shutdown();core.server_close();t.join()


if __name__=='__main__':unittest.main(verbosity=2)
