"""Reusable resume content and private notes in the local resume database."""

import json
import re

from resume_backend import ResumeConflict, dump, html, ident, link, now, validate


FIELDS = {
    'basic': ('name', 'title', 'email', 'phone', 'location', 'birthDate', 'employementStatus'),
    'education': ('school', 'major', 'degree', 'startDate', 'endDate', 'gpa', 'description'),
    'experience': ('company', 'position', 'date', 'details'),
    'projects': ('name', 'role', 'date', 'description', 'link', 'linkLabel'),
    'skills': ('skillContent',),
    'selfEvaluation': ('selfEvaluationContent',),
    'publications': ('title', 'authors', 'highlightedAuthor', 'venue', 'date', 'status', 'link', 'description'),
}
RICH_FIELDS = {'description', 'details', 'skillContent', 'selfEvaluationContent'}
SOURCE_KEY = '_resumeSources'


def validate_sources(sources):
    if not isinstance(sources, list) or len(sources) > 1000:
        raise ValueError('素材的简历来源记录格式错误')
    records = {}
    for source in sources:
        if not isinstance(source, dict):
            raise ValueError('素材的简历来源记录格式错误')
        resume_id = ident(source.get('resumeId'))
        row_id = source.get('rowId')
        fingerprint = source.get('fingerprint')
        if (not isinstance(row_id, str) or not 1 <= len(row_id) <= 200
                or not isinstance(fingerprint, str) or not re.fullmatch('[0-9a-f]{64}', fingerprint)):
            raise ValueError('素材的简历来源记录格式错误')
        records[(resume_id, row_id)] = dict(resumeId=resume_id, rowId=row_id, fingerprint=fingerprint)
    return list(records.values())


class ResumeMaterials:
    def __init__(self, store):
        self.store = store
        with store.connect() as db:
            db.execute('''CREATE TABLE IF NOT EXISTS resume_materials(
                id TEXT PRIMARY KEY, kind TEXT NOT NULL, label TEXT NOT NULL, note TEXT NOT NULL,
                content TEXT NOT NULL, revision INTEGER NOT NULL, updated_at TEXT NOT NULL,
                deleted INTEGER NOT NULL DEFAULT 0)''')

    @staticmethod
    def record(row):
        content = json.loads(row['content'])
        sources = content.pop(SOURCE_KEY, [])
        record = dict(id=row['id'], kind=row['kind'], label=row['label'], note=row['note'],
                      content=content, revision=row['revision'],
                      updatedAt=row['updated_at'], deleted=bool(row['deleted']))
        if sources:
            record['sources'] = sources
        return record

    def records(self, include_deleted=False):
        with self.store.connect() as db:
            rows = db.execute('SELECT * FROM resume_materials WHERE deleted=0 OR ? ORDER BY updated_at DESC,id',
                              (include_deleted,))
            return [self.record(row) for row in rows]

    @staticmethod
    def checked(raw):
        if not isinstance(raw, dict):
            raise ValueError('素材格式错误')
        key, kind = ident(raw.get('id')), raw.get('kind')
        if not isinstance(kind, str) or kind not in FIELDS or (key == 'basic') != (kind == 'basic'):
            raise ValueError('素材类别错误')
        revision, deleted = raw.get('revision', 0), raw.get('deleted', False)
        if type(revision) is not int or revision < 0 or type(deleted) is not bool:
            raise ValueError('素材版本错误')
        label, note = raw.get('label', ''), raw.get('note', '')
        if not isinstance(label, str) or len(label) > 300 or not isinstance(note, str) or len(note) > 4000:
            raise ValueError('素材名称最多 300 字，备注最多 4,000 字')
        raw_content = raw.get('content')
        if not isinstance(raw_content, dict):
            raise ValueError('素材字段格式错误')
        content = {}
        for field in FIELDS[kind]:
            value = raw_content.get(field, '')
            if not isinstance(value, str) or len(value) > (200_000 if field in RICH_FIELDS else 4000):
                raise ValueError('素材字段格式错误或过长')
            value = value.strip()
            if field in RICH_FIELDS:
                value = html(value)
            elif field == 'link':
                value = link(value)
            elif field == 'status' and value not in ('', 'published', 'accepted', 'preprint', 'submitted'):
                raise ValueError('论文状态错误')
            content[field] = value
        if not any(content.values()):
            raise ValueError('请至少填写一个简历字段')
        sources = validate_sources(raw.get('sources', []))
        if sources:
            content[SOURCE_KEY] = sources
        return key, kind, label.strip(), note, dump(content), revision, deleted

    def write(self, db, raw):
        key, kind, label, note, content, revision, deleted = self.checked(raw)
        old = db.execute('SELECT * FROM resume_materials WHERE id=?', (key,)).fetchone()
        if kind == 'basic' and revision == 0 and old and old['deleted'] and not deleted:
            revision = old['revision']
        if old and not old['deleted']:
            prior_sources = json.loads(old['content']).get(SOURCE_KEY, [])
            if prior_sources:
                next_content = json.loads(content)
                sources = {(source['resumeId'], source['rowId']): source for source in prior_sources}
                sources.update({(source['resumeId'], source['rowId']): source
                                for source in next_content.get(SOURCE_KEY, [])})
                next_content[SOURCE_KEY] = validate_sources(list(sources.values()))
                content = dump(next_content)
        if old and kind == old['kind'] and revision <= old['revision'] <= revision + 1:
            if (label, note, content, deleted) == (old['label'], old['note'], old['content'], bool(old['deleted'])):
                return self.record(old)
        if (old and (revision != old['revision'] or old['kind'] != kind)) or (not old and (revision or deleted)):
            raise ResumeConflict('这条素材已在其他页面更新，请重新打开素材库后再试。')
        db.execute('INSERT OR REPLACE INTO resume_materials VALUES(?,?,?,?,?,?,?,?)',
                   (key, kind, label, note, content, revision + 1, now(), deleted))
        return self.record(db.execute('SELECT * FROM resume_materials WHERE id=?', (key,)).fetchone())

    def save(self, body):
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            return self.write(db, body.get('material'))

    def import_candidate(self, body):
        """Commit the new resume and selected materials together."""
        resume = body.get('resume')
        resume = validate(resume) if resume is not None else None
        materials = body.get('materials', [])
        if not isinstance(materials, list) or len(materials) > 500:
            raise ValueError('本次导入的素材过多')
        result = {}
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            if resume:
                key = resume['id']
                payload = dump(resume)
                old = db.execute('SELECT * FROM resume_documents WHERE id=?', (key,)).fetchone()
                if old and (old['deleted'] or old['mutation'] != key or old['payload'] != payload):
                    raise ResumeConflict('这份导入简历已被修改，请重新导入文件。')
                if old is None:
                    db.execute('INSERT INTO resume_documents VALUES(?,?,?,?,?,?)', (key, 1, key, 0, payload, now()))
                    old = db.execute('SELECT * FROM resume_documents WHERE id=?', (key,)).fetchone()
                result['document'] = self.store.resumes.record(old)
            result['materials'] = [self.write(db, raw) for raw in materials]
        return result

    def restore(self, records):
        if not isinstance(records, list) or len(records) > 5000:
            raise ValueError('素材库备份格式错误')
        checked = []
        for raw in records:
            key, kind, label, note, content, revision, deleted = self.checked(raw)
            stamp = raw.get('updatedAt') or now()
            if not revision or not isinstance(stamp, str) or len(stamp) > 100:
                raise ValueError('素材库备份版本错误')
            checked.append((key, kind, label, note, content, revision, stamp, deleted))
        with self.store.connect() as db:
            db.executemany('INSERT OR IGNORE INTO resume_materials VALUES(?,?,?,?,?,?,?,?)', checked)
