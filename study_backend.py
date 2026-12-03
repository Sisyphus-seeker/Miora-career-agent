"""Study notes, versioned learning sources, and immutable topic exercises."""
import base64
from collections import defaultdict
from datetime import datetime
import hashlib
import json
import re
import sqlite3
from uuid import uuid4

from agent_backend import SCHEMA as AGENT_SCHEMA, encoded, stamp
from daily_issues import SHANGHAI
from study_documents import decode_text, document_preview, extract, file_bytes, filename, is_markdown, normalized, passages, relevance, terms, text_sections


SCHEMA = '''
CREATE TABLE IF NOT EXISTS study_folders (
 id TEXT PRIMARY KEY, name TEXT NOT NULL, name_key TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS study_sources (
 id TEXT PRIMARY KEY, kind TEXT NOT NULL, note_id TEXT UNIQUE, version INTEGER NOT NULL,
 removed INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL,
 folder_id TEXT REFERENCES study_folders(id), folder_revision INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS study_source_versions (
 source_id TEXT NOT NULL, version INTEGER NOT NULL, title TEXT NOT NULL,
 note_revision INTEGER, original BLOB, PRIMARY KEY(source_id,version));
CREATE TABLE IF NOT EXISTS study_passages (
 source_id TEXT NOT NULL, version INTEGER NOT NULL, part INTEGER NOT NULL,
 label TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(source_id,version,part));
CREATE TABLE IF NOT EXISTS study_file_updates (
 id TEXT PRIMARY KEY, source_id TEXT NOT NULL, version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS study_topics (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at TEXT NOT NULL, fingerprint TEXT NOT NULL,
 questions TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS study_attempts_feed ON attempts(created_at,aid);
CREATE INDEX IF NOT EXISTS study_notes_question ON agent_notes(issue,qid);
'''
TOPIC_ID = re.compile(r'topic-[0-9a-f-]{36}\Z')
SOURCE_ID = re.compile(r'[0-9a-f-]{36}\Z')
DIFFICULTIES = {'基础', '进阶', '综合'}


class StudyConflict(Exception):
    pass


def field(value, limit, label):
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit or len(value) > limit:
        raise ValueError(f'{label}须包含 1 至 {limit} 个字符')
    return value.strip()


def source_key(ref):
    if not isinstance(ref, dict):
        raise ValueError('资料引用格式错误')
    ident, version, part = ref.get('id'), ref.get('version'), ref.get('part')
    if (not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident) or type(version) is not int
            or not 1 <= version < 2**53 or type(part) is not int or not 1 <= part <= 3000):
        raise ValueError('资料引用格式错误')
    return ident, version, part


def source_ref(row):
    return {k: row[k] for k in ('id', 'version', 'part', 'title', 'label')}


def note_title(content):
    return next((line.strip().lstrip('#').strip()[:160] for line in content.splitlines()
                 if line.strip().lstrip('#').strip()), '学习笔记')

def folder_name(value):
    name = field(value, 80, '文件夹名称')
    if re.search(r'[\x00-\x1f]', name) or normalized(name) in ('全部文件夹', '未分类'):
        raise ValueError('请选择其他文件夹名称')
    return name


class Study:
    def __init__(self, store):
        self.store = store
        with store.connect() as db:
            db.executescript(AGENT_SCHEMA + SCHEMA)
            db.execute('BEGIN IMMEDIATE')
            columns = {r['name'] for r in db.execute('PRAGMA table_info(agent_notes)')}
            for key, definition in [('title', "TEXT NOT NULL DEFAULT ''"), ('revision', 'INTEGER NOT NULL DEFAULT 1'),
                                    ('updated_at', "TEXT NOT NULL DEFAULT ''"), ('mutation', "TEXT NOT NULL DEFAULT ''")]:
                if key not in columns:
                    db.execute(f'ALTER TABLE agent_notes ADD COLUMN {key} {definition}')
            source_columns = {r['name'] for r in db.execute('PRAGMA table_info(study_sources)')}
            if 'folder_id' not in source_columns:
                db.execute('ALTER TABLE study_sources ADD COLUMN folder_id TEXT REFERENCES study_folders(id)')
            if 'folder_revision' not in source_columns:
                db.execute('ALTER TABLE study_sources ADD COLUMN folder_revision INTEGER NOT NULL DEFAULT 0')
            db.execute('CREATE INDEX IF NOT EXISTS study_sources_folder ON study_sources(folder_id,removed)')
            try:
                db.execute('CREATE VIRTUAL TABLE IF NOT EXISTS study_search USING fts5(tokens)')
            except sqlite3.OperationalError as error:
                if 'no such module: fts5' not in str(error).lower():
                    raise
                self.fulltext = False
            else:
                self.fulltext = True
                self._index(db, db.execute('''SELECT p.rowid,p.label,p.text FROM study_passages p
                    WHERE NOT EXISTS (SELECT 1 FROM study_search f WHERE f.rowid=p.rowid)'''))

    def folders(self):
        with self.store.connect() as db:
            return [dict(row) for row in db.execute('SELECT id,name,revision FROM study_folders ORDER BY name_key,id')]

    def save_folder(self, body):
        ident, revision = body.get('id'), body.get('revision')
        name = folder_name(body.get('name'))
        if not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident) or type(revision) is not int or revision < 0:
            raise ValueError('文件夹标识或版本不正确')
        name_key = normalized(name)
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT id,name,revision FROM study_folders WHERE id=?', (ident,)).fetchone()
            current = row['revision'] if row else 0
            if row and row['name'] == name and current in (revision, revision + 1):
                return dict(row)
            if current != revision:
                raise StudyConflict('文件夹名称已经变化，请刷新后再修改')
            if db.execute('SELECT 1 FROM study_folders WHERE name_key=? AND id!=?', (name_key, ident)).fetchone():
                raise StudyConflict('已有同名文件夹')
            if row:
                db.execute('UPDATE study_folders SET name=?,name_key=?,revision=revision+1 WHERE id=?', (name, name_key, ident))
            else:
                db.execute('INSERT INTO study_folders VALUES(?,?,?,1)', (ident, name, name_key))
        return {'id': ident, 'name': name, 'revision': revision + 1}

    def require_folder(self, db, ident):
        if ident is None:
            return None
        if not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident):
            raise ValueError('文件夹标识无效')
        if not db.execute('SELECT 1 FROM study_folders WHERE id=?', (ident,)).fetchone():
            raise ValueError('找不到所选文件夹，请刷新后重试')
        return ident

    def move_source(self, body):
        ident, revision = body.get('id'), body.get('revision')
        if (not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident) or 'folderId' not in body
                or type(revision) is not int or revision < 0):
            raise ValueError('资料标识或分类版本不正确')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            folder = self.require_folder(db, body['folderId'])
            row = db.execute('SELECT folder_id,folder_revision FROM study_sources WHERE id=? AND removed=0', (ident,)).fetchone()
            if not row:
                raise ValueError('找不到可移动的资料')
            current = row['folder_revision']
            if row['folder_id'] == folder and current in (revision, revision + 1):
                return {'id': ident, 'folder_id': folder, 'folder_revision': current}
            if current != revision:
                raise StudyConflict('资料所在文件夹已有变化，请刷新后移动')
            db.execute('UPDATE study_sources SET folder_id=?,folder_revision=folder_revision+1 WHERE id=?', (folder, ident))
        return {'id': ident, 'folder_id': folder, 'folder_revision': revision + 1}

    def _index(self, db, rows):
        db.executemany('INSERT INTO study_search(rowid,tokens) VALUES(?,?)',
                       [(row['rowid'], ' '.join(sorted(terms(row['label'] + '\n' + row['text'])))) for row in rows])

    def _passage_rows(self, db, ident, version, keywords):
        rows = 'SELECT p.part,p.label,p.text FROM study_passages p WHERE p.source_id=? AND p.version=?'
        if self.fulltext and keywords:
            expression = ' OR '.join('"' + keyword + '"' for keyword in sorted(keywords))
            hits = db.execute(rows + ''' AND p.rowid IN (SELECT rowid FROM study_search WHERE study_search MATCH ?)
                ORDER BY p.part''', (ident, version, expression)).fetchall()
            if hits:
                return hits
        return db.execute(rows + ' ORDER BY p.part', (ident, version)).fetchall()

    def note_record(self, row, compact=False):
        result = {k: row[k] for k in ('id', 'issue', 'qid', 'created_at', 'revision')}
        result.update(title=row['title'] or note_title(row['content']), updated_at=row['updated_at'] or row['created_at'])
        result['content'] = row['content'][:180] if compact else row['content']
        if 'source_id' in row.keys() and row['source_id']:
            result['source'] = {'id': row['source_id'], 'version': row['source_version'],
                                'outdated': row['note_revision'] != row['revision']}
        return result

    def notes(self, query, page, limit, ident='', issue='', qid=''):
        with self.store.connect() as db:
            rows = db.execute('''SELECT n.*,s.id AS source_id,s.version AS source_version,v.note_revision
                FROM agent_notes n LEFT JOIN study_sources s ON s.note_id=n.id AND s.removed=0
                LEFT JOIN study_source_versions v ON v.source_id=s.id AND v.version=s.version
                WHERE (?='' OR n.id=?) AND (?='' OR n.issue=?) AND (?='' OR n.qid=?)
                ORDER BY COALESCE(NULLIF(n.updated_at,''),n.created_at) DESC,n.id''',
                (ident, ident, issue, issue, qid, qid))
            if ident:
                row = rows.fetchone()
                if not row:
                    raise ValueError('找不到这条学习笔记')
                return self.note_record(row)
            needle = normalized(query)
            start = page * limit
            matches, total = [], 0
            for row in rows:
                if needle and needle not in normalized(row['title'] + '\n' + row['content']):
                    continue
                if start <= total < start + limit:
                    matches.append(self.note_record(row, compact=True))
                total += 1
            return {'items': matches, 'total': total}

    def save_note(self, body, legacy=False):
        content = body.get('content')
        field(content, 100_000, '笔记正文')
        title = field(body.get('title') or note_title(content), 160, '笔记标题')
        ident = body.get('id') or (str(uuid4()) if legacy else None)
        mutation = body.get('mutationId') or (str(uuid4()) if legacy else None)
        revision = body.get('revision', 0)
        if (not isinstance(ident, str) or not 1 <= len(ident) <= 100 or not isinstance(mutation, str)
                or not 1 <= len(mutation) <= 100 or type(revision) is not int or revision < 0):
            raise ValueError('笔记保存标识无效')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM agent_notes WHERE id=?', (ident,)).fetchone()
            if row and row['mutation'] == mutation:
                if (title, content) != (row['title'], row['content']):
                    raise StudyConflict('同一保存标识对应了不同笔记内容')
            elif row and row['revision'] == revision:
                db.execute('''UPDATE agent_notes SET title=?,content=?,updated_at=?,revision=revision+1,mutation=?
                    WHERE id=?''', (title, content, stamp(), mutation, ident))
            elif not row and revision == 0:
                issue, qid = body.get('issue') or None, body.get('questionId') or None
                if (issue or qid) and (not isinstance(issue, str) or not isinstance(qid, str)
                                       or not self.store.question(issue, qid, db)):
                    if not legacy or qid:
                        raise ValueError('笔记关联的题目不存在')
                    issue = None
                time = stamp()
                db.execute('''INSERT INTO agent_notes(id,issue,qid,content,created_at,title,revision,updated_at,mutation)
                    VALUES(?,?,?,?,?,?,1,?,?)''', (ident, issue, qid, content, time, title, time, mutation))
            else:
                raise StudyConflict('笔记已经更新，请重新打开最新版本。当前编辑内容仍在编辑框内。')
        return self.notes('', 0, 1, ident=ident)

    def _save_version(self, db, ident, version, title, sections, note_revision=None, original=None):
        db.execute('INSERT INTO study_source_versions VALUES(?,?,?,?,?)',
                   (ident, version, title, note_revision, original))
        db.executemany('INSERT INTO study_passages VALUES(?,?,?,?,?)',
                       [(ident, version, s['part'], s['label'], s['text']) for s in sections])
        if self.fulltext:
            self._index(db, db.execute('SELECT rowid,label,text FROM study_passages WHERE source_id=? AND version=?',
                                       (ident, version)))

    def put_file(self, body):
        name, raw = filename(body.get('name')), file_bytes(body.get('data'))
        ident = body.get('id')
        if not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident):
            raise ValueError('上传标识无效')
        replace = body.get('replace')
        if replace:
            if not isinstance(replace, str) or not SOURCE_ID.fullmatch(replace) or type(body.get('version')) is not int:
                raise ValueError('更新资料的版本标识无效')
            return self.replace_file(replace, body['version'], ident, name, raw)
        sections = extract(name, raw)
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            folder = self.require_folder(db, body.get('folderId'))
            row = db.execute('''SELECT s.kind,v.title,v.original FROM study_sources s
                JOIN study_source_versions v ON v.source_id=s.id AND v.version=s.version WHERE s.id=?''', (ident,)).fetchone()
            if row:
                if row['kind'] != 'file' or row['title'] != name or row['original'] != raw:
                    raise StudyConflict('该上传标识已用于不同资料')
            else:
                db.execute("INSERT INTO study_sources(id,kind,version,updated_at,folder_id) VALUES(?,'file',1,?,?)",
                           (ident, stamp(), folder))
                self._save_version(db, ident, 1, name, sections, original=raw)
        return self.source(ident)

    def replace_file(self, ident, expected, mutation, name, raw):
        sections = extract(name, raw)
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            receipt = db.execute('''SELECT o.source_id,o.version,v.title,v.original FROM study_file_updates o
                JOIN study_source_versions v ON v.source_id=o.source_id AND v.version=o.version WHERE o.id=?''',
                (mutation,)).fetchone()
            if receipt:
                if (receipt['source_id'], receipt['version'], receipt['title'], receipt['original']) != (ident, expected + 1, name, raw):
                    raise StudyConflict('该更新标识已用于不同文件')
                version = receipt['version']
            else:
                current = db.execute("SELECT version FROM study_sources WHERE id=? AND kind='file' AND removed=0",
                                     (ident,)).fetchone()
                if not current or current['version'] != expected:
                    raise StudyConflict('资料已经变化，请重新打开当前版本后再更新')
                version = expected + 1
                self._save_version(db, ident, version, name, sections, original=raw)
                db.execute('UPDATE study_sources SET version=?,updated_at=? WHERE id=?', (version, stamp(), ident))
                db.execute('INSERT INTO study_file_updates VALUES(?,?,?)', (mutation, ident, version))
        return self.source(ident, version)

    def import_note(self, body):
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            note = db.execute('SELECT * FROM agent_notes WHERE id=?', (body.get('id'),)).fetchone()
            if not note:
                raise ValueError('找不到这条学习笔记')
            if type(body.get('revision')) is not int or note['revision'] != body['revision']:
                raise StudyConflict('笔记已更新，请从最新版本重新加入知识库')
            existing = db.execute('''SELECT s.*,v.note_revision FROM study_sources s JOIN study_source_versions v
                ON v.source_id=s.id AND v.version=s.version WHERE s.note_id=?''', (note['id'],)).fetchone()
            ident = existing['id'] if existing else str(uuid4())
            if not existing or existing['note_revision'] != note['revision']:
                version = existing['version'] + 1 if existing else 1
                sections = passages(text_sections(note['content'], markdown=True))
                self._save_version(db, ident, version, note['title'] or note_title(note['content']),
                                   sections, note['revision'], note['content'].encode('utf-8'))
                if existing:
                    db.execute('UPDATE study_sources SET version=?,removed=0,updated_at=? WHERE id=?',
                               (version, stamp(), ident))
                else:
                    db.execute("INSERT INTO study_sources(id,kind,note_id,version,updated_at) VALUES(?,'note',?,1,?)",
                               (ident, note['id'], stamp()))
            elif existing['removed']:
                db.execute('UPDATE study_sources SET removed=0,updated_at=? WHERE id=?', (stamp(), ident))
        return self.source(ident)

    def remove_source(self, body):
        ident = body.get('id')
        version = body.get('version')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT version FROM study_sources WHERE id=?', (ident,)).fetchone()
            if not row or type(version) is not int or row['version'] != version:
                raise StudyConflict('资料已经变化，请重新打开后再移除')
            db.execute('UPDATE study_sources SET removed=1,updated_at=? WHERE id=? AND removed=0', (stamp(), ident))
        return {'id': ident, 'removed': True}

    def source(self, ident, version=None, download=False):
        with self.store.connect() as db:
            row = db.execute('''SELECT s.id,s.kind,s.note_id,s.updated_at,s.removed,s.version AS current_version,
                s.folder_id,s.folder_revision,f.name AS folder_name,
                v.version,v.title,v.note_revision, (s.kind='file' AND v.original IS NOT NULL) AS has_file
                FROM study_sources s JOIN study_source_versions v ON v.source_id=s.id
                AND v.version=COALESCE(?,s.version) LEFT JOIN study_folders f ON f.id=s.folder_id WHERE s.id=?''',
                (version, ident)).fetchone()
            if not row or (row['removed'] and version is None):
                raise ValueError('资料不可用或已移除')
            markdown = row['kind'] == 'note' or is_markdown(row['title'])
            original = None
            if markdown or download:
                original = db.execute('SELECT original FROM study_source_versions WHERE source_id=? AND version=?',
                                      (ident, row['version'])).fetchone()[0]
            if download:
                if not row['has_file']:
                    raise ValueError('该资料没有上传文件')
                return row['title'], original
            parts = [dict(p) for p in db.execute('''SELECT part,label,text FROM study_passages
                WHERE source_id=? AND version=? ORDER BY part''', (ident, row['version']))]
            result = {**dict(row), 'parts': parts}
            if row['kind'] == 'note':
                if original is not None:
                    result['markdown'] = original.decode('utf-8')
                else:
                    note = db.execute('SELECT content FROM agent_notes WHERE id=? AND revision=?',
                                      (row['note_id'], row['note_revision'])).fetchone()
                    if note and note['content'].strip() and passages(text_sections(note['content'], markdown=True)) == parts:
                        result['markdown'] = note['content']
                    else:
                        result['markdown'] = '\n'.join(part['text'] for part in parts)
            elif markdown and original is not None:
                result['markdown'] = decode_text(original)
            return result

    def sources(self, query, kind, page, limit, folder=''):
        needle, keywords = normalized(query), terms(query)
        with self.store.connect() as db:
            folder_id = self.require_folder(db, folder) if folder not in ('', 'unfiled') else None
            rows = db.execute('''SELECT s.id,s.kind,s.note_id,s.version,s.updated_at,v.title,v.note_revision,
                s.folder_id,f.name AS folder_name,
                n.revision AS current_note_revision FROM study_sources s JOIN study_source_versions v
                ON v.source_id=s.id AND v.version=s.version LEFT JOIN agent_notes n ON n.id=s.note_id
                LEFT JOIN study_folders f ON f.id=s.folder_id
                WHERE s.removed=0 AND (?='' OR s.kind=?) AND (?='' OR s.folder_id IS ?)
                ORDER BY s.updated_at DESC,s.id''', (kind, kind, folder, folder_id))
            matches, total = [], 0
            start = page * limit
            for row in rows:
                hit = None
                if needle and needle not in normalized(row['title']):
                    hits = self._passage_rows(db, row['id'], row['version'], keywords)
                    hit = max(hits, key=lambda p: relevance(needle, '', p['label'], p['text'], keywords), default=None)
                    if not hit or not relevance(needle, '', hit['label'], hit['text'], keywords):
                        continue
                if start <= total < start + limit:
                    parts = db.execute('''SELECT text FROM study_passages WHERE source_id=? AND version=? ORDER BY part''',
                                       (row['id'], row['version']))
                    preview = document_preview((part['text'] for part in parts),
                                               row['kind'] == 'note' or is_markdown(row['title']))
                    matches.append({**dict(row), 'part': hit['part'] if hit else None,
                                    'excerpt': hit['text'][:160] if hit else '', 'preview': preview})
                total += 1
            return {'items': matches, 'total': total}

    def context(self, selected, query):
        if (not isinstance(selected, list) or not 1 <= len(selected) <= 8
                or any(not isinstance(ref, dict) for ref in selected)):
            raise ValueError('请选择 1 至 8 份资料')
        selection = [source_key({**ref, 'part': 1})[:2] for ref in selected]
        if len({ident for ident, _ in selection}) != len(selection):
            raise ValueError('请为每份资料选择一个版本')
        needle, keywords = normalized(query), terms(query)
        broad = bool(re.search(r'两份|几份|各份|总结|概括|对比|比较|共同点|差异|主要内容', needle))
        groups = []
        with self.store.connect() as db:
            db.execute('BEGIN')
            for ident, version in selection:
                source = db.execute('''SELECT s.id,s.version,v.title
                    FROM study_sources s JOIN study_source_versions v ON v.source_id=s.id AND v.version=s.version
                    WHERE s.id=? AND s.removed=0''', (ident,)).fetchone()
                if not source or source['version'] != version:
                    raise StudyConflict('所选资料已经更新或移除，请重新选择当前版本')
                def pack(rows):
                    return [{**dict(source), **dict(row)} for row in rows]
                rows = self._passage_rows(db, ident, source['version'], keywords)
                if query:
                    ranked = sorted(((relevance(needle, '', row['label'], row['text'], keywords), row) for row in rows),
                                    key=lambda item: item[0], reverse=True)
                    matched = [row for score, row in ranked if score > 0]
                    if matched:
                        groups.append(pack(matched[:14]))
                    elif broad:
                        groups.append(pack(self._passage_rows(db, ident, source['version'], set())[:2]))
                elif rows:
                    step = max(1, len(rows) // 8)
                    groups.append(pack(rows[::step][:14]))
        result = []
        for index in range(14):
            for group in groups:
                if index < len(group):
                    result.append(group[index])
                if len(result) == 14:
                    return result
        return result

    def topics(self):
        with self.store.connect() as db:
            return [dict(r) for r in db.execute('''SELECT t.id,t.title,t.created_at,
                (SELECT COUNT(*) FROM drafts d WHERE d.issue=t.id) AS count,
                (SELECT COUNT(*) FROM drafts d WHERE d.issue=t.id AND trim(d.text,char(9)||char(10)||char(13)||' ')!='') AS answered,
                (SELECT COALESCE(SUM(d.mastered),0) FROM drafts d WHERE d.issue=t.id) AS mastered
                FROM study_topics t ORDER BY t.created_at DESC,t.id''')]

    def topic(self, ident, db=None):
        if db is None:
            with self.store.connect() as connection:
                return self.topic(ident, connection)
        row = db.execute('SELECT * FROM study_topics WHERE id=?', (ident,)).fetchone()
        return {**dict(row), 'questions': json.loads(row['questions'])} if row else None

    def topic_question(self, issue, ident, db=None):
        topic = self.topic(issue, db)
        return next((q for q in topic['questions'] if q['id'] == ident), None) if topic else None

    def _insert_topic(self, db, topic):
        db.execute('INSERT INTO study_topics VALUES(?,?,?,?,?)', (topic['id'], topic['title'], topic['created_at'],
                   topic['fingerprint'], encoded(topic['questions'])))
        db.executemany('INSERT INTO drafts(issue,qid,updated_at) VALUES(?,?,?)',
                       [(topic['id'], q['id'], topic['created_at']) for q in topic['questions']])

    def save_topic(self, body):
        ident = body.get('id')
        title = field(body.get('title'), 160, '专题名称')
        questions = body.get('questions')
        if (not isinstance(ident, str) or not TOPIC_ID.fullmatch(ident)
                or not isinstance(questions, list) or not 1 <= len(questions) <= 10):
            raise ValueError('请选择 1 至 10 道题保存')
        prepared, seen = [], set()
        for item in questions:
            if not isinstance(item, dict):
                raise ValueError('题目格式错误')
            question = field(item.get('q'), 500, '题干')
            focus = field(item.get('focus'), 500, '考察点')
            points, refs = item.get('points'), item.get('sources')
            difficulty = item.get('difficulty')
            if (not isinstance(difficulty, str) or difficulty not in DIFFICULTIES
                    or not isinstance(points, list) or not 1 <= len(points) <= 8
                    or not isinstance(refs, list) or not 1 <= len(refs) <= 6):
                raise ValueError('每题需有难度、参考要点和资料出处')
            key = normalized(question)
            if key in seen:
                raise ValueError('所选题目有重复题干')
            seen.add(key)
            prepared.append({'q': question, 'focus': focus, 'difficulty': difficulty,
                             'points': [field(point, 600, '参考要点') for point in points],
                             'refs': list(dict.fromkeys(source_key(ref) for ref in refs))})
        fingerprint = hashlib.sha256(encoded([title, prepared]).encode('utf-8')).hexdigest()
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            current = self.topic(ident, db)
            if current:
                if current['fingerprint'] != fingerprint:
                    raise StudyConflict('该保存标识已用于不同题目')
                return {'id': ident, 'title': title}
            for index, question in enumerate(prepared, 1):
                refs = question.pop('refs')
                question.update(id=f'{ident}-{index}', chapter=title, dot='var(--accent)', page='')
                question['sources'] = []
                for key in refs:
                    row = db.execute('''SELECT s.id,s.version,v.title,p.label,p.part FROM study_sources s
                        JOIN study_source_versions v ON v.source_id=s.id AND v.version=s.version
                        JOIN study_passages p ON p.source_id=s.id AND p.version=s.version
                        WHERE s.id=? AND s.version=? AND p.part=? AND s.removed=0''', key).fetchone()
                    if not row:
                        raise StudyConflict('出题所用资料已更新或移除，请用当前资料重新出题')
                    question['sources'].append(source_ref(row))
            self._insert_topic(db, {'id': ident, 'title': title, 'created_at': stamp(),
                                    'fingerprint': fingerprint, 'questions': prepared})
        return {'id': ident, 'title': title}

    def review(self, query, chapter, source, mastered, before, after, page, limit):
        with self.store.connect() as db:
            rows = db.execute('''SELECT d.issue,d.qid,d.compared,d.mastered,d.updated_at,
                (length(trim(d.text,char(9)||char(10)||char(13)||' '))>0) AS answered,
                (SELECT count(*) FROM attempts a WHERE a.issue=d.issue AND a.qid=d.qid) AS archives,
                (SELECT max(a.created_at) FROM attempts a WHERE a.issue=d.issue AND a.qid=d.qid) AS archived_at,
                (SELECT count(*) FROM agent_notes n WHERE n.issue=d.issue AND n.qid=d.qid) AS notes
                FROM drafts d WHERE answered OR d.compared OR d.mastered OR archives>0 OR notes>0''')
            groups, chapters = defaultdict(list), set()
            needle = normalized(query)
            for row in rows:
                item = dict(row)
                question = self.store.question(item['issue'], item['qid'], db)
                if not question:
                    continue
                kind = 'topic' if item['issue'].startswith('topic-') else 'daily'
                label = question['chapter']
                recent = max(item['updated_at'], item['archived_at'] or '')
                day = item['issue'] if kind == 'daily' else datetime.fromisoformat(
                    self.topic(item['issue'], db)['created_at']).astimezone(SHANGHAI).date().isoformat()
                chapters.add(label)
                if (source and kind != source or chapter and chapter != label or mastered and not item['mastered']
                        or before and day > before or after and day < after
                        or needle and needle not in normalized(question['q'] + ' ' + label + ' ' + item['qid'])):
                    continue
                item.update(kind=kind, chapter=label, title=question['q'], day=day, recent=recent)
                groups[item['qid']].append(item)
            ordered = [sorted(group, key=lambda r: r['recent'], reverse=True) for group in groups.values()]
            ordered.sort(key=lambda group: group[0]['recent'], reverse=True)
            start = page * limit
            return {'items': ordered[start:start + limit], 'total': len(ordered), 'chapters': sorted(chapters)}

    def review_item(self, issue, qid, page, limit):
        from server import attempt, draft
        with self.store.connect() as db:
            question = self.store.question(issue, qid, db)
            if not question:
                raise ValueError('找不到这道题')
            row = db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', (issue, qid)).fetchone()
            notes = [self.note_record(n, compact=True) for n in db.execute(
                'SELECT * FROM agent_notes WHERE issue=? AND qid=? ORDER BY created_at DESC LIMIT 12', (issue, qid))]
            rows = db.execute('SELECT * FROM attempts WHERE issue=? AND qid=? ORDER BY created_at DESC,aid DESC LIMIT ? OFFSET ?',
                              (issue, qid, limit, page * limit))
            archives = [attempt(a, question) for a in rows]
            count = db.execute('SELECT COUNT(*) FROM attempts WHERE issue=? AND qid=?', (issue, qid)).fetchone()[0]
            return {'draft': draft(row), 'archives': archives, 'total': count, 'notes': notes,
                    'points': question['points'], 'sources': question.get('sources', [])}

    def export(self):
        with self.store.connect() as db:
            db.execute('BEGIN')
            sources = []
            for row in db.execute('SELECT * FROM study_sources ORDER BY id'):
                versions = []
                for entry in db.execute('SELECT * FROM study_source_versions WHERE source_id=? ORDER BY version', (row['id'],)):
                    item = dict(entry)
                    raw = item.pop('original')
                    item['original'] = base64.b64encode(raw).decode('ascii') if raw is not None else None
                    item['parts'] = [dict(p) for p in db.execute('''SELECT part,label,text FROM study_passages
                        WHERE source_id=? AND version=? ORDER BY part''', (row['id'], item['version']))]
                    versions.append(item)
                sources.append({**dict(row), 'versions': versions})
            topics = [self.topic(r['id'], db) for r in db.execute('SELECT id FROM study_topics ORDER BY id')]
            folders = [dict(row) for row in db.execute('SELECT id,name,revision FROM study_folders ORDER BY id')]
            return {'sources': sources, 'topics': topics, 'folders': folders}

    def restore(self, data):
        if not isinstance(data, dict) or any(not isinstance(data.get(k), list) for k in ('sources', 'topics')):
            raise ValueError('学习准备备份格式有误')
        folders = data.get('folders', [])
        if not isinstance(folders, list):
            raise ValueError('知识库文件夹备份格式错误')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            folder_ids = {None: None}
            for folder in folders:
                if not isinstance(folder, dict):
                    raise ValueError('知识库文件夹备份格式错误')
                ident, revision = folder.get('id'), folder.get('revision')
                name = folder_name(folder.get('name'))
                if (not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident) or ident in folder_ids
                        or type(revision) is not int or not 1 <= revision < 2**53):
                    raise ValueError('知识库文件夹备份格式错误')
                name_key = normalized(name)
                existing = db.execute('SELECT id FROM study_folders WHERE id=? OR name_key=? ORDER BY id=? DESC LIMIT 1',
                                      (ident, name_key, ident)).fetchone()
                folder_ids[ident] = existing['id'] if existing else ident
                if not existing:
                    db.execute('INSERT INTO study_folders VALUES(?,?,?,?)', (ident, name, name_key, revision))
            for item in data['sources']:
                if not isinstance(item, dict):
                    raise ValueError('备份资料格式有误')
                ident = item['id']
                if (not isinstance(ident, str) or not SOURCE_ID.fullmatch(ident) or item['kind'] not in ('note', 'file')
                        or type(item['version']) is not int or item['version'] < 1
                        or item['removed'] not in (0, 1)):
                    raise ValueError('备份资料格式有误')
                if db.execute('SELECT 1 FROM study_sources WHERE id=? OR note_id=?', (ident, item['note_id'])).fetchone():
                    continue
                versions = item['versions']
                if (not isinstance(versions, list) or len(versions) != item['version']
                        or any(not isinstance(v, dict) or v.get('version') != i for i, v in enumerate(versions, 1))):
                    raise ValueError('备份资料版本不完整')
                folder, revision = item.get('folder_id'), item.get('folder_revision', 0)
                if folder not in folder_ids or type(revision) is not int or not 0 <= revision < 2**53:
                    raise ValueError('备份资料的文件夹归属无效')
                db.execute('''INSERT INTO study_sources(id,kind,note_id,version,removed,updated_at,folder_id,folder_revision)
                    VALUES(?,?,?,?,?,?,?,?)''', (ident, item['kind'], item['note_id'], item['version'],
                                                 item['removed'], item['updated_at'], folder_ids[folder], revision))
                for entry in versions:
                    title = field(entry['title'], 240, '资料标题')
                    original = file_bytes(entry['original']) if item['kind'] == 'file' or entry.get('original') is not None else None
                    if item['kind'] == 'note' and original is not None:
                        field(original.decode('utf-8'), 100_000, '备份笔记正文')
                    parts = entry['parts']
                    if (not isinstance(parts, list) or not 1 <= len(parts) <= 3000
                            or any(not isinstance(p, dict) or p.get('part') != i for i, p in enumerate(parts, 1))):
                        raise ValueError('备份资料正文格式错误')
                    for part in parts:
                        field(part['label'], 160, '段落标题')
                        field(part['text'], 1200, '段落正文')
                    self._save_version(db, ident, entry['version'], title, parts, entry['note_revision'], original)
            for topic in data['topics']:
                if not isinstance(topic, dict):
                    raise ValueError('备份专题格式错误')
                ident, questions = topic['id'], topic['questions']
                if not isinstance(ident, str) or not TOPIC_ID.fullmatch(ident) or not isinstance(questions, list) or not 1 <= len(questions) <= 10:
                    raise ValueError('备份专题格式错误')
                if self.topic(ident, db):
                    continue
                field(topic['title'], 160, '专题名称')
                datetime.fromisoformat(topic['created_at'])
                for index, question in enumerate(questions, 1):
                    if (not isinstance(question, dict) or question['id'] != f'{ident}-{index}' or question['dot'] != 'var(--accent)'
                            or not isinstance(question['points'], list) or not 1 <= len(question['points']) <= 8
                            or not isinstance(question.get('sources'), list) or not 1 <= len(question['sources']) <= 6):
                        raise ValueError('备份题目格式错误')
                    for key in ('q', 'focus', 'chapter'):
                        field(question[key], 500, '题目字段')
                    for point in question['points']:
                        field(point, 600, '参考要点')
                    for ref in question['sources']:
                        source_key(ref)
                        field(ref.get('title'), 240, '出处标题')
                        field(ref.get('label'), 160, '出处位置')
                self._insert_topic(db, topic)
