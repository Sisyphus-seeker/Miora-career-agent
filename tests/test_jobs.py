import json
from pathlib import Path
import tempfile
import unittest
from uuid import uuid4

from job_applications import JobConflict
from server import Store
from test_resume import document


class JobApplicationsTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.store = Store(Path(self.temp.name) / 'jobs.sqlite3')
        self.jobs = self.store.jobs
        self.job = self.write('edit', company='ACME', title='Agent', jd='需要 Python 和工具调用')
        self.resume = self.store.resumes.save({
            'id': 'r1', 'revision': 0, 'mutationId': 'resume-initial',
            'data': document(id='r1', basic={'name': '用户', 'email': 'private@example.invalid'},
                             projects=[{'name': '已有项目', 'description': '<p>使用 Python 实现工具调用</p>'}]),
        })
        self.ref = self.jobs.resume_ref(self.resume)

    def body(self, action, **fields):
        job = getattr(self, 'job', None)
        return dict(id=job['id'] if job else 'job1', revision=job['revision'] if job else 0,
                    action=action, mutationId=str(uuid4()), **fields)

    def write(self, action, **fields):
        self.job = self.jobs.write(self.body(action, **fields))['job']
        return self.job

    def resume_change(self):
        self.store.resumes.save({
            'id': 'r1', 'revision': 1, 'mutationId': 'resume-next',
            'data': {**self.resume['data'], 'title': '更新后的简历'},
        })

    def test_confirmed_send_is_idempotent_and_snapshot_is_immutable(self):
        self.write('select', resume=self.ref)
        request = self.body('event', kind='resume_sent', resume=self.ref, variant='original',
                            at='2026-12-02T15:00:00+08:00')
        result = self.jobs.write(request)
        self.assertEqual(self.jobs.write(request), result)
        self.assertEqual(result['job']['stage'], 'applied')
        self.assertNotIn('data', result['job']['events'][0]['resume'])
        with self.assertRaises(JobConflict):
            self.jobs.write({**request, 'note': 'different parameters'})
        self.resume_change()
        snapshot = self.jobs.preview('job1', 'original', request['mutationId'])
        self.assertEqual(snapshot['title'], self.ref['title'])
        with self.assertRaises(JobConflict):
            self.jobs.preview('job1', 'original')
        other = Store(Path(self.temp.name) / 'restore.sqlite3').jobs
        other.restore(self.jobs.export())
        self.assertEqual(other.preview('job1', 'original', request['mutationId']), snapshot)

    def test_scoped_context_and_versioned_draft(self):
        self.write('select', resume=self.ref)
        material = self.store.resume_materials.save({'material': {
            'id': 'other-source', 'kind': 'projects', 'note': '敏感内部备注',
            'content': {'name': '工具项目', 'description': '<p>Python 实现工具调用</p>'},
        }})
        context = self.jobs.context('job1', self.job['revision'], self.ref, 'optimize', '')
        self.assertEqual(context['projects'][0]['id'], material['id'])
        self.assertNotIn('private@example.invalid', json.dumps(context))
        self.assertNotIn('敏感内部备注', json.dumps(context, ensure_ascii=False))
        original = context['fields']['projects:0']['text']
        rewrite = dict(kind='rewrite', target='projects:0', original=original, replacement='用 Python 实现工具调用。',
                       jd='需要 Python', reason='突出岗位要求')
        source = dict(kind='project', id=material['id'], revision=material['revision'],
                      jd='工具调用', reason='对应岗位要求')
        stale = self.body('apply', resume=self.ref, suggestions=[rewrite])
        self.write('apply', resume=self.ref, suggestions=[rewrite, source])
        with self.assertRaises(JobConflict):
            self.jobs.write(stale)
        preview = self.jobs.preview('job1', 'draft')
        self.assertEqual(preview['projects'][0]['description'], '<p>用 Python 实现工具调用。</p>')
        self.assertEqual(preview['projects'][1]['name'], '工具项目')
        copy = self.write('save_copy')
        self.assertNotEqual(copy['resume']['id'], 'r1')
        self.assertEqual(self.store.resumes.export()[0]['data'], self.resume['data'])
        self.assertEqual(copy['draft']['applied'][1]['revision'], material['revision'])

    def test_changed_jd_and_material_block_use_of_old_suggestions(self):
        self.write('select', resume=self.ref)
        material = self.store.resume_materials.save({'material': {
            'id':'source', 'kind':'projects', 'content':{'name':'Python 项目'},
        }})
        proposal = dict(kind='project', id='source', revision=material['revision'],
                        jd='Python', reason='推荐理由')
        pending = self.body('apply', resume=self.ref, suggestions=[proposal])
        self.store.resume_materials.save({'material': {**material, 'content':{'name':'更新内容'}}})
        with self.assertRaises(JobConflict):
            self.jobs.write(pending)
        self.write('edit', company='ACME', title='Agent', jd='新的岗位要求')
        with self.assertRaises(JobConflict):
            self.jobs.write(pending)
        self.assertIsNone(self.job['draft'])

    def test_original_resume_is_available_when_no_ai_profile_exists(self):
        self.write('select', resume=self.ref)
        self.assertEqual(self.jobs.preview('job1', 'original'), self.resume['data'])
        self.write('event', kind='reply_received', at='2026-12-02T16:00:00+08:00')
        self.assertEqual(self.job['status'], 'preparing')
        self.write('event', kind='contacted', at='2026-12-02T15:00:00+08:00')
        self.assertEqual(self.job['status'], 'contacted')
        self.assertEqual(self.job['stage'], 'pending')
        self.assertEqual(len(self.job['events']), 2)

    def test_editor_only_delivery_and_copy_keep_versions_separate(self):
        self.write('select', resume=self.ref)
        self.assertEqual(self.jobs.editor('job1')['data'], self.resume['data'])
        changed = {**self.resume['data'], 'projects': [
            {**self.resume['data']['projects'][0], 'description': '<p>人工补充 Python 和失败恢复</p>'}
        ]}
        self.write('editor_save', data=changed)
        self.assertEqual(self.jobs.editor('job1')['data'], changed)
        self.assertEqual(self.jobs.preview('job1', 'original'), self.resume['data'])
        context = self.jobs.context('job1', self.job['revision'], self.ref, 'optimize', '', editor=True)
        suggest = dict(kind='rewrite', target='projects:0', original=context['fields']['projects:0']['text'],
                       jd='Python', replacement='使用 Python 实现失败恢复', reason='突出岗位技术要求')
        outdated = self.body('editor_apply', suggestion=suggest)
        self.write('editor_save', data=changed)
        with self.assertRaises(JobConflict):
            self.jobs.write(outdated)
        receipt = self.jobs.write(self.body('editor_apply', suggestion=suggest))
        self.job = receipt['job']
        self.assertIn('使用 Python', receipt['data']['projects'][0]['description'])

        only = self.body('editor_commit', saveToLibrary=False)
        self.job = self.jobs.write(only)['job']
        self.assertEqual(self.jobs.write(only)['job'], self.job)
        self.assertIsNone(self.job['draft'])
        self.assertFalse(self.job['hasEditorDraft'])
        self.assertEqual(self.store.resumes.export(), [self.resume])
        self.assertEqual(self.jobs.preview('job1', 'delivery'), self.jobs.editor('job1')['data'])
        self.assertNotEqual(self.job['delivery']['id'], self.ref['id'])
        self.assertEqual(self.job['stage'], 'pending')

        self.write('event', kind='resume_sent', resume=self.ref, variant='delivery',
                   at='2026-12-02T15:00:00+08:00')
        snapshot_id = self.job['events'][0]['id']
        selected = self.jobs.preview('job1', 'delivery')
        self.write('editor_save', data={**selected, 'skillContent': '<p>修改后技能</p>'})
        request = self.body('editor_commit', saveToLibrary=True, title='新投递简历')
        self.job = self.jobs.write(request)['job']
        self.assertEqual(self.jobs.write(request)['job'], self.job)
        self.assertEqual(len(self.store.resumes.export()), 2)
        self.assertEqual(self.job['resume'], self.job['delivery'])
        self.assertEqual(self.job['resume']['title'], '新投递简历')
        self.assertEqual(self.jobs.preview('job1', 'delivery')['skillContent'], '<p>修改后技能</p>')
        self.assertEqual(self.jobs.preview('job1', 'original', snapshot_id), selected)
        self.assertIn('使用 Python', self.jobs.preview('job1', 'delivery')['projects'][0]['description'])

        restored = Store(Path(self.temp.name) / 'restored-editor.sqlite3').jobs
        restored.restore(self.jobs.export())
        self.assertEqual(restored.preview('job1', 'delivery'), self.jobs.preview('job1', 'delivery'))
        self.assertEqual(restored.preview('job1', 'original', snapshot_id), selected)

    def test_board_stages_keep_revision_checks_and_legacy_sends(self):
        self.write('select', resume=self.ref)
        self.write('event', kind='resume_sent', resume=self.ref, variant='original',
                   at='2026-12-02T15:00:00+08:00')
        legacy = dict(self.jobs.export()[0], status='contacted')
        other = Store(Path(self.temp.name) / 'legacy.sqlite3').jobs
        other.restore([legacy])
        self.assertEqual(other.list()[0]['stage'], 'applied')
        self.assertEqual(other.list()[0]['revision'], legacy['revision'])

        for stage in ('assessment', 'interviewing', 'offer', 'closed', 'pending'):
            request = self.body('status', status=stage)
            self.write('status', status=stage)
            self.assertEqual(self.jobs.list()[0]['stage'], stage)
            with self.assertRaises(JobConflict):
                self.jobs.write(request)
        self.assertEqual(len(self.job['events']), 1)
        with self.assertRaises(ValueError):
            self.write('status', status='unknown')

