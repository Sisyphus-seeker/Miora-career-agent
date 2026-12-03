"""Local application records and version-bound resume preparation."""

from copy import deepcopy
from datetime import datetime
from hashlib import sha256
from html import escape, unescape
import json
import re
from urllib.parse import urlsplit
from uuid import NAMESPACE_URL, uuid4, uuid5

from resume_backend import dump, ident, now, validate

STAGES = {'pending', 'applied', 'assessment', 'interviewing', 'offer', 'closed'}
STATUSES = STAGES | {'saved', 'preparing', 'contacted'}
EVENTS = {'contacted', 'resume_sent', 'reply_received'}
CAPABILITY = 'job-application.optimize@1'
SCHEMA = '''
CREATE TABLE IF NOT EXISTS job_applications (
    id TEXT PRIMARY KEY, revision INTEGER NOT NULL, updated_at TEXT NOT NULL, payload TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_application_operations (
    id TEXT PRIMARY KEY, application_id TEXT NOT NULL, digest TEXT NOT NULL, revision INTEGER NOT NULL
);
'''


class JobConflict(Exception):
    pass


def field(value, limit, label, required=False):
    if not isinstance(value, str) or len(value) > limit or (required and not value.strip()):
        raise ValueError(f'{label}格式错误或超过 {limit:,} 字')
    return value.strip()


def revision(value, minimum=1):
    if type(value) is not int or value < minimum:
        raise ValueError('缺少有效的数据版本')
    return value


def timestamp(value):
    value = field(value, 64, '发生时间', True)
    if datetime.fromisoformat(value).utcoffset() is None:
        raise ValueError('请提供带时区的发生时间')
    return value


def job_fields(body):
    url = field(body.get('url', ''), 2000, '原站链接')
    parsed = urlsplit(url)
    if url and (parsed.scheme not in ('https', 'http') or not parsed.hostname
                or parsed.username or parsed.password or re.search(r'[\s\\\x00-\x1f]', url)):
        raise ValueError('原站链接需为有效的 HTTP 或 HTTPS 网址')
    return {
        'company': field(body.get('company'), 200, '公司', True),
        'title': field(body.get('title'), 200, '岗位名称', True),
        'jd': field(body.get('jd'), 30000, '岗位描述', True),
        'source': field(body.get('source', ''), 100, '来源'),
        'url': url,
        'note': field(body.get('note', ''), 4000, '个人备注'),
    }


def plain(rich):
    return unescape(re.sub(r'<[^>]+>', '', re.sub(r'</(?:p|li|div)>|<br\s*/?>', '\n', rich))).strip()


def resume_fields(document):
    """Return only visible experience, project and skill fields for model input."""
    menu = document.get('menuSections', [])
    disabled = {section['id'] for section in menu if section.get('enabled') is False}
    fields = {}
    for kind, name, key in (('experience', 'position', 'details'), ('projects', 'name', 'description')):
        if kind in disabled:
            continue
        for index, item in enumerate(document.get(kind, [])):
            text = plain(item.get(key, ''))
            if item.get('visible') is not False and 0 < len(text) <= 4000:
                fields[f'{kind}:{index}'] = {'label': item.get(name, '')[:160], 'text': text}
    skills = plain(document.get('skillContent', ''))
    if 'skills' not in disabled and 0 < len(skills) <= 4000:
        fields['skills'] = {'label': '专业技能', 'text': skills}
    return fields


def terms(value):
    words = re.findall(r'[a-z][a-z0-9+#.-]+', value.lower())
    for word in re.findall(r'[\u4e00-\u9fff]+', value):
        words.extend(word[i:i+2] for i in range(len(word) - 1))
    return set(words) - {'负责', '以及', '项目', '能力', '具有', '经验', '相关', '工作'}


class JobApplications:
    def __init__(self, store):
        self.store = store
        with store.connect() as db:
            db.executescript(SCHEMA)

    @staticmethod
    def record(row):
        return {**json.loads(row['payload']), 'id': row['id'], 'revision': row['revision'],
                'updatedAt': row['updated_at']}

    def read(self, db, key):
        row = db.execute('SELECT * FROM job_applications WHERE id=?', (ident(key),)).fetchone()
        if not row:
            raise ValueError('岗位不存在')
        return self.record(row)

    @staticmethod
    def stage(job):
        status = job['status']
        if status == 'contacted' and any(event['kind'] == 'resume_sent' for event in job['events']):
            return 'applied'
        return status if status in STAGES else 'pending'

    @staticmethod
    def summary(job):
        result = {k: v for k, v in job.items() if k not in ('draft', 'events', 'editor', 'delivery')}
        delivery = job.get('delivery')
        result['delivery'] = {key: delivery[key] for key in ('id', 'revision', 'title')} if delivery else None
        result['hasEditorDraft'] = bool(job.get('editor'))
        result['stage'] = JobApplications.stage(job)
        result['draft'] = job['draft'] and {
            'applied': job['draft']['applied'], 'saved': job['draft'].get('saved', False),
        }
        result['events'] = [{**event, 'resume': event['resume'] and {
            k: event['resume'].get(k) for k in ('id', 'revision', 'title', 'variant')
        }} for event in job['events']]
        return result

    def get(self, key):
        with self.store.connect() as db:
            return self.summary(self.read(db, key))

    def list(self):
        with self.store.connect() as db:
            return [dict({key: job[key] for key in ('id', 'company', 'title', 'source',
                                                   'status', 'revision', 'updatedAt')},
                         stage=self.stage(job))
                    for row in db.execute('SELECT * FROM job_applications ORDER BY updated_at DESC, id')
                    for job in (self.record(row),)]

    def resume(self, db, ref):
        if not isinstance(ref, dict):
            raise ValueError('请先选择一份简历')
        key, rev = ident(ref.get('id')), revision(ref.get('revision'))
        record = self.store.resumes.get(key, db)
        if not record or record['deleted'] or record['revision'] != rev:
            raise JobConflict('所选简历已更新或删除，请重新选择简历。')
        return record

    @staticmethod
    def resume_ref(record):
        return {'id': record['id'], 'revision': record['revision'], 'title': record['data']['title']}

    def current_document(self, db, job, variant):
        if variant == 'delivery' and job.get('delivery'):
            return {key: job['delivery'][key] for key in ('id', 'revision', 'title', 'data')}
        record = self.resume(db, job['resume'])
        if variant == 'original':
            return {**self.resume_ref(record), 'data': record['data']}
        if variant == 'draft' and job['draft']:
            return {**self.resume_ref(record), 'data': job['draft']['data']}
        raise ValueError('当前岗位没有这份简历草稿')

    def preview(self, key, variant, event_id=None, expected_revision=None):
        with self.store.connect() as db:
            db.execute('BEGIN')
            job = self.read(db, key)
            if event_id:
                event = next((item for item in job['events'] if item['id'] == event_id), None)
                if not event or not event['resume']:
                    raise ValueError('发送记录没有简历快照')
                return event['resume']['data']
            if expected_revision is not None and job['revision'] != expected_revision:
                raise JobConflict('岗位准备内容已更新，请重新打开岗位后再预览。')
            return self.current_document(db, job, variant)['data']

    def editable(self, db, job):
        if job.get('editor'):
            return job['editor']
        variant = 'delivery' if job.get('delivery') else 'draft' if job['draft'] and not job['draft'].get('saved') else 'original'
        legacy_sources = job['draft']['applied'] if job['draft'] else []
        sources = job['delivery']['sources'] if variant == 'delivery' else legacy_sources
        return {'data': self.current_document(db, job, variant)['data'], 'sources': sources}

    def editor(self, key):
        with self.store.connect() as db:
            db.execute('BEGIN')
            job = self.read(db, key)
            return {'job': self.summary(job), 'data': self.editable(db, job)['data']}

    def context(self, key, job_rev, supplied_resume, task, facts, editor=False):
        with self.store.connect() as db:
            db.execute('BEGIN')
            job = self.read(db, key)
            if job['revision'] != revision(job_rev):
                raise JobConflict('岗位准备内容已更新，请重新打开后再生成。')
            ref = job['resume']
            if not ref or ref != supplied_resume:
                raise JobConflict('使用的简历已变更，请重新选择。')
            if editor:
                document = self.editable(db, job)['data']
            elif task == 'greeting' and job.get('delivery'):
                document = job['delivery']['data']
            else:
                document = self.resume(db, ref)['data']
            fields, available = {}, 24000
            for target, value in resume_fields(document).items():
                if len(fields) == 24:
                    break
                if len(value['text']) <= available:
                    fields[target] = value
                    available -= len(value['text'])
            projects = []
            if task == 'optimize':
                wanted = terms(job['jd'])
                existing = {item.get('name', '').strip() for item in document.get('projects', [])}
                for row in db.execute("SELECT id,revision,content FROM resume_materials WHERE kind='projects' AND deleted=0"):
                    item = json.loads(row['content'])
                    name, description = item['name'], plain(item['description'])
                    if not name or name in existing:
                        continue
                    score = len(wanted & terms(name + ' ' + item['role'] + ' ' + description[:5000]))
                    if score:
                        projects.append((score, {'id': row['id'], 'revision': row['revision'],
                            'name': name[:200], 'role': item['role'][:160], 'description': description[:1200]}))
            projects.sort(key=lambda item: (-item[0], item[1]['id']))
            return {
                'job': {'id': job['id'], 'revision': job['revision'], 'company': job['company'],
                        'title': job['title'], 'jd': job['jd']},
                'resume': {'id': ref['id'], 'revision': ref['revision']},
                'fields': fields, 'projects': [item for _, item in projects[:5]],
                'facts': field(facts, 2000, '补充事实'),
            }

    def apply(self, db, job, suggestions, base=None):
        if not isinstance(suggestions, list) or len(suggestions) > 12:
            raise ValueError('简历优化建议格式错误')
        if base is None:
            base = self.resume(db, job['resume'])['data']
        document = deepcopy(base)
        original = resume_fields(document)
        applied, seen = [], set()
        for raw in suggestions:
            if not isinstance(raw, dict):
                raise ValueError('建议条目必须为对象')
            jd = field(raw.get('jd'), 800, 'JD 引用', True)
            if jd not in job['jd']:
                raise ValueError('建议的岗位要求缺少原文依据')
            reason = field(raw.get('reason'), 800, '建议原因', True)
            if raw.get('kind') == 'rewrite':
                target = field(raw.get('target'), 40, '简历字段', True)
                item = original.get(target)
                if not item or item['text'] != raw.get('original') or target in seen:
                    raise JobConflict('建议对应的简历原文已变化或重复，请重新生成。')
                seen.add(target)
                value = field(raw.get('replacement'), 5000, '改写正文', True)
                markup = ''.join(f'<p>{escape(line)}</p>' for line in value.splitlines() if line.strip())
                if target == 'skills':
                    document['skillContent'] = markup
                else:
                    kind, index = target.split(':')
                    key = 'details' if kind == 'experience' else 'description'
                    document[kind][int(index)][key] = markup
                applied.append(dict(kind='rewrite', target=target, jd=jd, reason=reason,
                                    original=item['text'], replacement=value))
            elif raw.get('kind') == 'project':
                key, rev = ident(raw.get('id')), revision(raw.get('revision'))
                row = db.execute("SELECT revision,content FROM resume_materials WHERE id=? AND kind='projects' AND deleted=0",
                                 (key,)).fetchone()
                if not row or row['revision'] != rev:
                    raise JobConflict('建议引用的项目素材已更新或移除，请重新生成。')
                item = json.loads(row['content'])
                if any(project.get('name') == item['name'] for project in document['projects']):
                    raise ValueError('该项目已在简历中')
                project_id = str(uuid5(NAMESPACE_URL, f"miora:{document['id']}:{key}"))
                document['projects'].append({**item, 'id': project_id, 'visible': True})
                for section in document['menuSections']:
                    if section['id'] == 'projects':
                        section['enabled'] = True
                if not any(section['id'] == 'projects' for section in document['menuSections']):
                    order = max((section['order'] for section in document['menuSections']), default=-1) + 1
                    document['menuSections'].append({'id': 'projects', 'title': '项目经历', 'icon': '',
                                                     'order': order, 'enabled': True})
                applied.append(dict(kind='project', id=key, revision=rev, jd=jd, reason=reason, name=item['name']))
            else:
                raise ValueError('该建议不可直接采纳')
        return {'data': validate(document), 'applied': applied} if applied else None

    def write(self, body):
        key, operation = ident(body.get('id')), ident(body.get('mutationId'))
        expected = revision(body.get('revision'), 0)
        digest = sha256(json.dumps(body, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT * FROM job_application_operations WHERE id=?', (operation,)).fetchone()
            if previous:
                if previous['application_id'] != key or previous['digest'] != digest:
                    raise JobConflict('同一保存标识不能用于不同操作。')
                return self.receipt(self.read(db, key), previous['revision'], body.get('action'))

            action = body.get('action')
            if expected == 0 and action == 'edit':
                if db.execute('SELECT 1 FROM job_applications WHERE id=?', (key,)).fetchone():
                    raise JobConflict('这个岗位已存在，请重新打开。')
                job = {**job_fields(body), 'status': 'saved', 'resume': None,
                       'draft': None, 'greeting': '', 'events': []}
            else:
                job = self.read(db, key)
                if job['revision'] != expected:
                    raise JobConflict('岗位已在其他页面更新，请重新打开后再保存。')
                self.update(db, job, body, operation)
            stamp = now()
            job.update(id=key, revision=expected+1, updatedAt=stamp)
            db.execute('INSERT OR REPLACE INTO job_applications VALUES(?,?,?,?)',
                       (key, job['revision'], stamp, dump(job)))
            db.execute('INSERT INTO job_application_operations VALUES(?,?,?,?)',
                       (operation, key, digest, job['revision']))
            return self.receipt(job, job['revision'], action)

    def receipt(self, job, committed, action):
        result = {'job': self.summary(job), 'committedRevision': committed}
        if action == 'editor_apply' and job.get('editor') and job['revision'] == committed:
            result['data'] = job['editor']['data']
        return result

    def update(self, db, job, body, operation):
        action = body.get('action')
        if action == 'edit':
            updated = job_fields(body)
            if updated['jd'] != job['jd']:
                job['draft'] = None
            job.update(updated)
        elif action == 'select':
            chosen = self.resume_ref(self.resume(db, body.get('resume')))
            if job['resume'] != chosen or job.get('delivery'):
                job['draft'] = None
                job['editor'] = None
                job['delivery'] = None
            job['resume'] = chosen
            if job['status'] == 'saved':
                job['status'] = 'preparing'
        elif action in ('editor_save', 'editor_apply', 'editor_commit'):
            self.update_editor(db, job, body, operation)
        elif action == 'apply':
            if body.get('resume') != job['resume']:
                raise JobConflict('所选简历版本已变化，请重新生成。')
            job['draft'] = self.apply(db, job, body.get('suggestions'))
        elif action == 'save_copy':
            if job['draft'] and job['draft'].get('saved'):
                raise JobConflict('这份草稿已经另存为简历。')
            draft = self.current_document(db, job, 'draft')
            # Recheck any source material since adoption before creating a library copy.
            self.apply(db, job, job['draft']['applied'])
            key = str(uuid4())
            title = f"{job['company']} · {job['title']}"[:300]
            doc = {**draft['data'], 'id': key, 'title': title, 'createdAt': now(), 'updatedAt': now()}
            record = self.store.resumes.save({'id': key, 'revision': 0, 'mutationId': operation, 'data': doc}, db=db)
            job['resume'] = self.resume_ref(record)
            # Keep the approved source mapping with the copy.
            job['draft'] = {'data': record['data'], 'applied': job['draft']['applied'], 'saved': True}
        elif action == 'greeting':
            job['greeting'] = field(body.get('greeting'), 2000, '开场白')
        elif action == 'status':
            status = body.get('status')
            if not isinstance(status, str) or status not in STAGES:
                raise ValueError('请选择有效的跟进进度')
            job['status'] = status
        elif action == 'event':
            event = body.get('kind')
            if not isinstance(event, str) or event not in EVENTS:
                raise ValueError('跟进记录类型无效')
            snapshot = None
            if event == 'resume_sent':
                if body.get('resume') != job['resume']:
                    raise JobConflict('实际发送的简历版本需要重新确认。')
                variant = body.get('variant')
                if variant == 'draft' and job['draft'] and not job['draft'].get('saved'):
                    self.apply(db, job, job['draft']['applied'])
                snapshot = self.current_document(db, job, variant)
                snapshot['variant'] = variant
                if variant == 'delivery':
                    snapshot['sources'] = job['delivery']['sources']
                else:
                    snapshot['sources'] = (job['draft']['applied'] if job['draft'] and
                                           (variant == 'draft' or job['draft'].get('saved')) else [])
            stage = self.stage(job)
            job['events'].append({'id': operation, 'kind': event, 'at': timestamp(body.get('at')),
                                  'note': field(body.get('note', ''), 4000, '跟进备注'), 'resume': snapshot})
            if event == 'resume_sent' and stage == 'pending':
                job['status'] = 'applied'
            elif event == 'contacted' and job['status'] in ('saved', 'preparing'):
                job['status'] = 'contacted'
        else:
            raise ValueError('未知的岗位操作')

    def update_editor(self, db, job, body, operation):
        action = body['action']
        editor = self.editable(db, job)
        base = editor['data']
        if action == 'editor_save':
            document = validate(body.get('data'))
            if document['id'] != base['id']:
                raise JobConflict('编辑稿与当前投递简历不匹配，请重新打开优化页。')
            job['editor'] = {'data': document, 'sources': editor['sources']}
        elif action == 'editor_apply':
            applied = self.apply(db, job, [body.get('suggestion')], base=base)
            current = applied['applied'][0]
            key = 'target' if current['kind'] == 'rewrite' else 'id'
            sources = [item for item in editor['sources']
                       if item['kind'] != current['kind'] or item.get(key) != current[key]]
            job['editor'] = {'data': applied['data'], 'sources': [*sources[-99:], current]}
        else:
            save_to_library = body.get('saveToLibrary')
            if type(save_to_library) is not bool:
                raise ValueError('请选择投递方式')
            title = field(body.get('title'), 300, '简历名称', True) if save_to_library else base['title']
            key, stamp = str(uuid4()), now()
            document = {**base, 'id': key, 'title': title, 'createdAt': stamp, 'updatedAt': stamp}
            if save_to_library:
                record = self.store.resumes.save({'id': key, 'revision': 0, 'mutationId': operation,
                                                  'data': document}, db=db)
                job['resume'] = self.resume_ref(record)
                document = record['data']
            job['delivery'] = {'id': key, 'title': title, 'revision': 1, 'data': document,
                               'sources': editor['sources']}
            job['editor'] = None
            job['draft'] = None

    def export(self):
        with self.store.connect() as db:
            return [self.record(row) for row in db.execute('SELECT * FROM job_applications ORDER BY id')]

    def restore(self, values):
        if not isinstance(values, list) or len(values) > 5000:
            raise ValueError('岗位投递备份格式错误')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            for raw in values:
                key = ident(raw['id'])
                rev, stamp = revision(raw['revision']), timestamp(raw['updatedAt'])
                if raw['status'] not in STATUSES or not isinstance(raw['events'], list):
                    raise ValueError('岗位投递备份状态错误')
                job = {**job_fields(raw), 'status': raw['status'], 'resume': None, 'draft': None,
                       'greeting': field(raw['greeting'], 2000, '开场白'), 'events': []}
                if raw['resume']:
                    job['resume'] = checked_ref(raw['resume'])
                if raw['draft'] and job['resume']:
                    job['draft'] = {'data': validate(raw['draft']['data']),
                                    'applied': checked_sources(raw['draft']['applied']),
                                    'saved': raw['draft'].get('saved') is True}
                if raw.get('editor') and job['resume']:
                    editor = raw['editor']
                    job['editor'] = {'data': validate(editor['data']), 'sources': checked_sources(editor['sources'], 100)}
                if raw.get('delivery') and job['resume']:
                    delivery = raw['delivery']
                    document = validate(delivery['data'])
                    ref = checked_ref(delivery)
                    if document['id'] != ref['id'] or document['title'] != ref['title']:
                        raise ValueError('投递版本和简历内容不一致')
                    job['delivery'] = {**ref, 'data': document, 'sources': checked_sources(delivery['sources'], 100)}
                for event in raw['events']:
                    if event['kind'] not in EVENTS:
                        raise ValueError('岗位投递备份事件类型错误')
                    snapshot = None
                    if event['kind'] == 'resume_sent':
                        resume = event['resume']
                        snapshot = {**checked_ref(resume), 'data': validate(resume['data']),
                                    'variant': resume['variant'] if resume.get('variant') in ('draft', 'delivery') else 'original',
                                    'sources': checked_sources(resume.get('sources', []), 100)}
                    job['events'].append({'id': ident(event['id']), 'kind': event['kind'],
                                          'at': timestamp(event['at']), 'resume': snapshot,
                                          'note': field(event['note'], 4000, '跟进备注')})
                db.execute('INSERT OR IGNORE INTO job_applications VALUES(?,?,?,?)',
                           (key, rev, stamp, dump(job)))


def checked_ref(raw):
    return {'id': ident(raw['id']), 'revision': revision(raw['revision']),
            'title': field(raw['title'], 300, '简历名称', True)}


def checked_sources(raw, maximum=12):
    if not isinstance(raw, list) or len(raw) > maximum:
        raise ValueError('优化建议备份格式错误')
    result = []
    for item in raw:
        value = {'kind': item['kind'], 'jd': field(item['jd'], 800, 'JD 引用', True),
                 'reason': field(item['reason'], 800, '建议原因', True)}
        if item['kind'] == 'project':
            value.update(id=ident(item['id']), revision=revision(item['revision']),
                         name=field(item['name'], 4000, '项目名称'))
        elif item['kind'] == 'rewrite':
            value.update(target=field(item['target'], 40, '字段'), original=field(item['original'], 4000, '原文'),
                         replacement=field(item['replacement'], 5000, '改写'))
        else:
            raise ValueError('优化建议类型错误')
        result.append(value)
    return result
