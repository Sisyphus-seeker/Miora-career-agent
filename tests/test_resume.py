import copy
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from urllib.request import Request,urlopen
from urllib.error import HTTPError
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from server import Store,Handler,ThreadingHTTPServer
from resume_backend import validate,ResumeConflict

def document(**changes):
    data=dict(id='resume-1',title='我的简历',basic=dict(name='测试用户',photo='',customFields=[],fieldOrder=[]),
              education=[],experience=[],projects=[],menuSections=[dict(id='basic',title='基本信息',icon='',enabled=True,order=0)],customData={},certificates=[],globalSettings={},skillContent='<p>Python</p>')
    data.update(changes);return data

class ResumeTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.store=Store(Path(self.temp.name)/'db.sqlite3');self.r=self.store.resumes
    def tearDown(self):self.temp.cleanup()
    def save(self,**changes):
        body=dict(id='resume-1',revision=0,mutationId='save-1',data=document());body.update(changes);return self.r.save(body)
    def test_save_reopen_and_idempotency(self):
        saved=self.save();self.assertEqual(self.save(),saved)
        self.assertEqual(Store(self.store.path).resumes.export(),[saved])
    def test_conflict_cannot_overwrite(self):
        self.save()
        with self.assertRaises(ResumeConflict):self.save(mutationId='stale',data=document(title='旧页面'))
        self.assertEqual(self.r.export()[0]['data']['title'],'我的简历')
    def test_inflight_followup_after_reload(self):
        self.save();new=self.save(mutationId='follow',parentMutationId='save-1',data=document(title='继续输入'))
        self.assertEqual(new['revision'],2);self.assertEqual(new['data']['title'],'继续输入')
    def test_delete_and_old_backup_do_not_resurrect(self):
        saved=self.save();backup=self.r.export()
        self.r.save(dict(id=saved['id'],revision=1,mutationId='delete',deleted=True))
        self.r.import_records(backup);self.assertTrue(self.r.export()[0]['deleted'])
        with self.assertRaises(ResumeConflict):self.save(revision=2,mutationId='resurrect')
    def test_backup_restore_and_merge_does_not_overwrite(self):
        self.save();other=Store(Path(self.temp.name)/'other.sqlite3').resumes
        other.import_records(self.r.export());other.import_records(self.r.export());self.assertEqual(other.export(),self.r.export())
        self.save(revision=1,mutationId='edit',data=document(title='修改后'))
        other.import_records(self.r.export());self.assertEqual(other.export()[0]['data']['title'],'我的简历')
    def test_rich_text_keeps_format_and_blocks_active_content(self):
        raw=document(skillContent='<p style="font-size:18px;color:#123456;position:fixed" onclick="alert(1)"><strong>技能</strong><script>alert(1)</script><img src=x onerror=alert(1)><a href="javascript:alert(1)">链接</a></p>')
        text=validate(raw)['skillContent']
        self.assertIn('<strong>技能</strong>',text);self.assertIn('font-size:18px',text)
        for bad in ('script','alert','onerror','onclick','position:fixed','javascript:'):self.assertNotIn(bad,text)
    def test_images_links_and_tokens_are_safe(self):
        raw=document();raw['basic'].update(photo='https://example.invalid/pixel.png',githubKey='private-key',githubContributionsVisible=True)
        raw['projects']=[dict(id='p',name='项目',description='文字',link='javascript:alert(1)')]
        cleaned=validate(raw);self.assertEqual(cleaned['basic']['photo'],'');self.assertEqual(cleaned['basic']['githubKey'],'')
        self.assertFalse(cleaned['basic']['githubContributionsVisible']);self.assertEqual(cleaned['projects'][0]['link'],'')
        raw['basic']['photo']='data:image/png;base64,aGVsbG8=';self.assertIn('data:image/png',validate(raw)['basic']['photo'])
    def test_invalid_nested_data_and_values_fail(self):
        for changes in [dict(basic=[]),dict(projects=[1]),dict(customData={'x':{}}),dict(menuSections=[dict(id='x',order='bad')]),dict(globalSettings={'baseFontSize':1000}),dict(title='')]:
            with self.assertRaises(ValueError):validate(document(**changes))
        with self.assertRaises(ValueError):self.save(id='../../bad')
        with self.assertRaises(ValueError):self.save(data=document(id='different'))
    def test_invalid_backup_rolls_back_new_records(self):
        saved=self.save();other=Store(Path(self.temp.name)/'other.sqlite3').resumes
        with self.assertRaises(ValueError):other.import_records([saved,dict(saved,data={})])
        self.assertEqual(other.export(),[])
    def test_practice_and_planner_untouched(self):
        before=self.store.state();planner=self.store.planner.state();self.save()
        self.assertEqual(self.store.state(),before);self.assertEqual(self.store.planner.state(),planner)
    def test_http_export_restore_contract_and_conflict(self):
        core=ThreadingHTTPServer(('127.0.0.1',0),Handler);core.store=self.store;t=threading.Thread(target=core.serve_forever,daemon=True);t.start()
        base='http://127.0.0.1:'+str(core.server_port)
        def api(path,body=None,method=None):
            req=Request(base+path,None if body is None else json.dumps(body).encode(),method=method,headers={'Content-Type':'application/json'})
            with urlopen(req,timeout=5) as response:return json.load(response)
        try:
            checked=api('/api/resumes/validate',{'data':document()});self.assertEqual(checked['data']['basic']['name'],'测试用户')
            body=dict(id='resume-1',revision=0,mutationId='http',data=document());saved=api('/api/resumes/document',body,'PUT')
            self.assertEqual(api('/api/resumes')['documents'],[saved]);export=api('/api/export');self.assertEqual(export['resumes'],[saved])
            api('/api/import',export);self.assertEqual(len(self.r.export()),1)
            body['mutationId']='stale'
            with self.assertRaises(HTTPError) as error:api('/api/resumes/document',body,'PUT')
            self.assertEqual(error.exception.code,409)
        finally:
            if getattr(core,'agent',None):core.agent.close()
            core.shutdown();core.server_close();t.join()

if __name__=='__main__':unittest.main(verbosity=2)
