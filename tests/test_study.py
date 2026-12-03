import base64
from contextlib import closing
import io
from pathlib import Path
import sqlite3
import tempfile
import unittest
from uuid import uuid4
from zipfile import ZipFile

from agent_backend import AgentData
from server import Store
from study_backend import StudyConflict
from study_documents import extract


class StudyTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name) / 'study.sqlite3'
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('CREATE TABLE agent_notes(id TEXT PRIMARY KEY,issue TEXT,qid TEXT,content TEXT,created_at TEXT)')
            db.execute("INSERT INTO agent_notes VALUES('old',NULL,NULL,'原来的笔记','2026-12-01T01:02:03Z')")
        self.store = Store(self.path)
        self.study = self.store.study

    def upload(self, text, name='工具调用.md', ident=None, folder=None):
        return self.study.put_file({'id': ident or str(uuid4()), 'name': name,
                                    'data': base64.b64encode(text.encode()).decode(), 'folderId': folder})

    def test_folders_scope_uploads_and_moving_keeps_content_versions(self):
        first = self.study.save_folder({'id': str(uuid4()), 'name': '后端', 'revision': 0})
        second = self.study.save_folder({'id': str(uuid4()), 'name': '面试', 'revision': 0})
        source = self.upload('工具调用与超时处理', folder=first['id'])
        unfiled = self.upload('工具调用用语', name='未分类资料.txt')
        self.assertEqual(source['folder_name'], '后端')
        entry = self.study.sources('', '', 0, 10, first['id'])['items'][0]
        self.assertIn('工具调用与超时处理', entry['preview'])
        self.assertNotIn('parts', entry)
        self.assertEqual(self.study.sources('工具调用', '', 0, 10)['total'], 2)
        self.assertEqual([item['id'] for item in self.study.sources('工具调用', '', 0, 10, first['id'])['items']], [source['id']])
        self.assertEqual([item['id'] for item in self.study.sources('', '', 0, 10, 'unfiled')['items']], [unfiled['id']])
        with self.assertRaisesRegex(ValueError, '找不到所选文件夹'):
            self.upload('未保存的数据', folder=str(uuid4()))
        move = {'id': source['id'], 'folderId': second['id'], 'revision': source['folder_revision']}
        moved = self.study.move_source(move)
        self.assertEqual(self.study.move_source(move), moved)
        with self.assertRaises(StudyConflict):
            self.study.move_source({**move, 'folderId': None})
        self.assertEqual(self.study.source(source['id'], 1)['folder_id'], second['id'])
        self.assertEqual(self.study.context([source], '超时')[0]['version'], 1)

        renamed = self.study.save_folder({**second, 'name': '面试复习'})
        with self.assertRaises(StudyConflict):
            self.study.save_folder({**second, 'name': '旧名称更新'})
        with self.assertRaises(StudyConflict):
            self.study.save_folder({'id': str(uuid4()), 'name': ' 面试复习 ', 'revision': 0})
        self.assertEqual(self.study.source(source['id'])['folder_name'], renamed['name'])
        restored = Store(Path(self.temp.name) / 'folder-restore.sqlite3').study
        restored.restore(self.study.export())
        self.assertEqual(restored.source(source['id'])['folder_id'], second['id'])
        self.assertEqual(restored.source(source['id'])['version'], 1)

    def test_existing_source_table_migrates_to_unfiled(self):
        path = Path(self.temp.name) / 'old-study.sqlite3'
        with closing(sqlite3.connect(path)) as db, db:
            db.execute('''CREATE TABLE study_sources (
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, note_id TEXT UNIQUE, version INTEGER NOT NULL,
                removed INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL)''')
            db.execute("INSERT INTO study_sources VALUES('old','file',NULL,1,0,'2026-12-01T01:02:03Z')")
        store = Store(path)
        with store.connect() as db:
            migrated = db.execute("SELECT folder_id,folder_revision FROM study_sources WHERE id='old'").fetchone()
        self.assertEqual(tuple(migrated), (None, 0))

    def test_legacy_notes_and_explicit_sync(self):
        old = self.study.notes('', 0, 10)['items'][0]
        self.assertEqual((old['title'], old['revision']), ('原来的笔记', 1))
        initial = self.study.import_note({'id': 'old', 'revision': 1})
        self.assertEqual(self.study.import_note({'id': 'old', 'revision': 1})['id'], initial['id'])
        edit = {'id': 'old', 'revision': 1, 'title': '调用', 'content': '重试前核对操作回执。', 'mutationId': 'note-edit'}
        edited = self.study.save_note(edit)
        self.assertTrue(edited['source']['outdated'])
        self.assertEqual(self.study.save_note(edit), edited)
        with self.assertRaises(StudyConflict):
            self.study.save_note({**edit, 'mutationId': 'outdated'})
        self.assertFalse(self.study.context([initial], '重试'))
        current = self.study.import_note({'id': 'old', 'revision': 2})
        self.assertEqual((current['id'], current['version']), (initial['id'], 2))
        self.assertIn('重试', self.study.context([current], '重试')[0]['text'])
        self.study.remove_source({'id': current['id'], 'version': 2})
        self.assertEqual(self.study.sources('', '', 0, 10)['total'], 0)
        with self.assertRaises(StudyConflict):
            self.study.context([current], '重试')
        self.assertEqual(self.study.source(current['id'], 1)['parts'][0]['text'], '原来的笔记')
        self.assertEqual(self.study.notes('', 0, 1, ident='old')['content'], edit['content'])

    def test_scoped_search_and_topic_history_survive_backup(self):
        text = '# 重试策略\nI/O 超时后核对回执，再决定是否重试。'
        ident = str(uuid4())
        source = self.upload(text, ident=ident)
        self.assertEqual(self.upload(text, ident=ident)['id'], source['id'])
        outsider = self.upload('# 重试\n这个片段来自其他文档', '其他资料.md')
        self.assertNotEqual(outsider['id'], source['id'])
        self.assertEqual(self.study.sources('回执', '', 0, 10)['total'], 1)
        refs = self.study.context([source], '超时后的重试机制')
        self.assertEqual({r['id'] for r in refs}, {source['id']})
        self.assertEqual(refs[0]['label'], '重试策略')
        topic_id = 'topic-' + str(uuid4())
        body = {'id': topic_id, 'title': '工具调用专题',
                'questions': [{'q': '超时后如何判断是否重试？', 'focus': '先查回执',
                               'points': ['查询状态并确认结果。'], 'sources': refs, 'difficulty': '进阶'}]}
        topic = self.study.save_topic(body)
        self.assertEqual(self.study.save_topic(body), topic)
        qid = topic_id + '-1'
        self.assertIn('工具调用专题', self.study.topic(topic_id)['title'])
        self.store.save({'issue': topic_id, 'id': qid, 'text': '应先查询回执。', 'marks': [[1, 3]],
                         'revision': 0, 'mutationId': 'answer', 'compared': True})
        note = self.study.save_note({'id': 'from-topic', 'mutationId': 'n1', 'revision': 0, 'issue': topic_id,
                                    'questionId': qid, 'content': '查询回执可避免重复写入。'})
        self.assertEqual(note['qid'], qid)
        archive = self.store.restart({'issue': topic_id, 'ids': [qid], 'expected': {qid: 1}, 'requestId': 'redo'})
        self.assertEqual(archive['archived'], 1)
        self.assertFalse(any(r['issue'] == topic_id for r in self.store.state()['drafts']))
        result = self.study.review('超时', '', 'topic', False, '', '', 0, 10)
        self.assertEqual(result['items'][0][0]['archives'], 1)
        self.study.remove_source({'id': source['id'], 'version': source['version']})
        self.assertEqual(self.study.save_topic(body), topic)
        with self.assertRaises(StudyConflict):
            self.study.save_topic({**body, 'id': 'topic-' + str(uuid4())})
        other = Store(Path(self.temp.name) / 'restore.sqlite3')
        other.study.restore(self.study.export())
        other.import_legacy(self.store.state(include_topics=True))
        AgentData(other).import_records(AgentData(self.store).export())
        restored = other.study.review_item(topic_id, qid, 0, 5)
        self.assertEqual(restored['archives'][0]['aid'], archive['attempts'][0]['aid'])
        self.assertEqual(restored['archives'][0]['marks'], [[1, 3]])
        self.assertEqual(restored['notes'][0]['id'], note['id'])
        self.assertEqual(restored['sources'][0]['version'], 1)
        self.assertEqual(other.study.source(source['id'], 1, download=True)[1], text.encode())

    def test_upload_replacement_retains_the_cited_version(self):
        source = self.upload('# 第一版\n原来的回执规则')
        update = {'id': str(uuid4()), 'replace': source['id'], 'version': 1, 'name': '新版.md',
                  'data': base64.b64encode('# 第二版\n超时后查流水号'.encode()).decode()}
        updated = self.study.put_file(update)
        self.assertEqual(updated['version'], 2)
        self.assertEqual(self.study.put_file(update), updated)
        self.assertEqual(self.study.source(source['id'], 1)['parts'][0]['label'], '第一版')
        self.assertEqual(self.study.context([updated], '超时')[0]['version'], 2)
        with self.assertRaises(StudyConflict):
            self.study.context([source], '超时')
        with self.assertRaises(StudyConflict):
            self.study.put_file({**update, 'id': str(uuid4())})

    def test_markdown_reading_preserves_original_text_and_note_versions(self):
        first = '# 示例\n\n```python\n' + '    print("测试")\n' * 110 + '```\n'
        file = self.upload(first, '示例.markdown')
        self.assertGreater(len(file['parts']), 1)
        self.assertEqual(file['markdown'], first)

        note = self.study.save_note({'id': 'markdown-note', 'revision': 0, 'mutationId': 'create-note', 'content': first})
        saved = self.study.import_note({'id': note['id'], 'revision': 1})
        self.assertFalse(saved['has_file'])
        self.assertEqual(saved['markdown'], first)
        revised = self.study.save_note({'id': note['id'], 'revision': 1, 'mutationId': 'update-note', 'content': '新版正文'})
        self.study.import_note({'id': note['id'], 'revision': revised['revision']})
        restored = Store(Path(self.temp.name) / 'markdown-restore.sqlite3')
        restored.study.restore(self.study.export())
        self.assertEqual(restored.study.source(saved['id'], 1)['markdown'], first)
        self.assertEqual(restored.study.source(saved['id'])['markdown'], '新版正文')
        with self.assertRaisesRegex(ValueError, '没有上传文件'):
            restored.study.source(saved['id'], 1, download=True)

    def test_card_preview_reads_past_heading_only_sections(self):
        file = self.upload('# 大模型面试经历\n\n## 应用开发篇\n\n### 工具调用\n\n' +
                           '超时后检查回执，避免重复执行。\n' * 100)
        entry = self.study.sources('', '', 0, 10)['items'][0]
        self.assertEqual(entry['id'], file['id'])
        self.assertTrue(entry['preview'].startswith('超时后检查回执'))
        self.assertLessEqual(len(entry['preview']), 720)

    def test_document_formats(self):
        docx = io.BytesIO()
        with ZipFile(docx, 'w') as archive:
            archive.writestr('word/document.xml',
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
                '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>重试条件</w:t></w:r></w:p>'
                '<w:p><w:r><w:t>先检查是否已有回执</w:t></w:r></w:p></w:body></w:document>')
        self.assertEqual(extract('test.docx', docx.getvalue())[0]['label'], '重试条件')
        self.assertEqual(extract('test.txt', '中文文本'.encode('utf-16'))[0]['text'], '中文文本')
        with self.assertRaisesRegex(ValueError, '没有可提取'):
            extract('empty.txt', b' ')
        with self.assertRaisesRegex(ValueError, '无法解析 DOCX'):
            extract('bad.docx', b'not a docx')
