"""Source metadata must survive saves without becoming outward-facing resume content."""
import copy
from pathlib import Path
import tempfile
import unittest

from server import Store
from resume_backend import ResumeConflict, validate
from test_resume import document


def reference(**changes):
    result = dict(materialId='material-project', materialRevision=1, kind='projects', targetId='row-1',
                  content=dict(name='原素材项目', description='<p>实现检索与质量校验</p>'))
    result.update(changes)
    return result


class ResumeAIIntegrationTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(Path(self.temp.name) / 'resume.sqlite3')

    def tearDown(self):
        self.temp.cleanup()

    def test_sources_survive_save_edit_and_backup_as_independent_snapshots(self):
        material = self.store.resume_materials.save({'material': dict(
            id='material-project', kind='projects', note='私人备注，不得对外生成',
            content=dict(name='原素材项目', description='<p>实现检索与质量校验</p>'))})
        doc = document(projects=[dict(id='row-1', name='简历中的项目', description='<p>实现检索与质量校验</p>')],
                       materialReferences=[reference()])
        body = dict(id=doc['id'], revision=0, mutationId='apply-material', data=doc)
        saved = self.store.resumes.save(body)
        self.assertEqual(self.store.resumes.save(body), saved)
        self.assertNotIn(material['note'], str(saved))
        doc['projects'][0]['description'] = '<p>经过用户审核的新表述</p>'
        updated = self.store.resumes.save(dict(body, revision=1, mutationId='apply-polish', data=doc))
        self.assertEqual(updated['data']['materialReferences'], [reference()])
        original = self.store.resume_materials.records()[0]
        self.assertEqual(original, material)
        self.store.resume_materials.save({'material': dict(material, content=dict(name='素材已更新'))})
        self.assertEqual(self.store.resumes.export()[0]['data']['materialReferences'], [reference()])
        with self.assertRaises(ResumeConflict):
            self.store.resumes.save(dict(body, mutationId='stale-write'))
        restored = Store(Path(self.temp.name) / 'restored.sqlite3')
        restored.resumes.import_records(self.store.resumes.export())
        self.assertEqual(restored.resumes.export(), self.store.resumes.export())
        self.assertEqual(Store(self.store.path).resumes.export(), self.store.resumes.export())

    def test_source_payload_is_validated_and_private_fields_are_rejected(self):
        invalid = [None, {}, [None], [reference(materialRevision=True)], [reference(materialRevision=0)],
                   [reference(kind=[])], [reference(kind='unknown')], [reference(targetId='')],
                   [reference(materialId='../private')], [reference(content=dict(note='private'))],
                   [reference(content=dict(name=[]))], [reference(note='private')],
                   [reference(kind='skills', targetId='wrong', content=dict(skillContent='Python'))]]
        for refs in invalid:
            with self.subTest(refs=refs), self.assertRaises(ValueError):
                validate(document(materialReferences=refs))
        doc = validate(document(materialReferences=[reference(content=dict(description='<p>安全<script>secret()</script></p>'))]))
        self.assertEqual(doc['materialReferences'][0]['content']['description'], '<p>安全</p>')
        self.assertEqual(self.store.resumes.export(), [])

    def test_legacy_resume_remains_compatible_without_invented_sources(self):
        old = document()
        original = copy.deepcopy(old)
        saved = self.store.resumes.save(dict(id=old['id'], revision=0, mutationId='legacy', data=old))
        self.assertNotIn('materialReferences', saved['data'])
        self.assertEqual(old, original)

    def test_same_save_identifier_cannot_report_success_for_different_content(self):
        body = dict(id='resume-1', revision=0, mutationId='stable-operation', data=document())
        saved = self.store.resumes.save(body)
        self.assertEqual(self.store.resumes.save(body), saved)
        for changes in [dict(data=document(title='不同的内容')), dict(deleted=True, data=None)]:
            with self.subTest(changes=changes), self.assertRaises(ResumeConflict):
                self.store.resumes.save(dict(body, **changes))
        self.assertEqual(self.store.resumes.export(), [saved])


if __name__ == '__main__':
    unittest.main()
