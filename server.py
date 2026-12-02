"""Daily10 local server. Python 3.9+, standard library only."""
import argparse
import datetime as dt
import hashlib
import json
import re
import sqlite3
import sys
import threading
import uuid
import webbrowser
from contextlib import contextmanager
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse
from planner_backend import PlannerConflict
from resume_backend import ResumeConflict
from daily_issues import load_builtin_issues

ROOT = Path(__file__).resolve().parent
WEB = ROOT / 'interview_bank'
CATALOG = load_builtin_issues()
QUESTIONS = {(issue['date'], q['id']): q for issue in CATALOG for q in issue['questions']}
SCHEMA = '''
CREATE TABLE IF NOT EXISTS drafts (
 issue TEXT NOT NULL, qid TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
 marks TEXT NOT NULL DEFAULT '[]', compared INTEGER NOT NULL DEFAULT 0,
 mastered INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0,
 mutation TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL,
 PRIMARY KEY(issue, qid));
CREATE TABLE IF NOT EXISTS attempts (
 aid TEXT PRIMARY KEY, issue TEXT NOT NULL, qid TEXT NOT NULL,
 text TEXT NOT NULL, marks TEXT NOT NULL, compared INTEGER NOT NULL,
 created_at TEXT NOT NULL, reason TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS attempts_question ON attempts(issue, qid, created_at);
CREATE TABLE IF NOT EXISTS operations (token TEXT PRIMARY KEY, result TEXT NOT NULL);
'''


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='milliseconds')


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def validate_content(data):
    text = data.get('text', '')
    if not isinstance(text, str) or len(text) > 200000:
        raise ValueError('单题作答最多 200000 个字符')
    length = len(text.encode('utf-16-le')) // 2
    marks = data.get('marks', [])
    if not isinstance(marks, list) or len(marks) > 20000:
        raise ValueError('标记格式错误')
    result = []
    for pair in marks:
        if (not isinstance(pair, list) or len(pair) != 2 or
                any(type(x) is not int for x in pair) or not 0 <= pair[0] < pair[1] <= length):
            raise ValueError('标记超出作答范围')
        result.append(pair)
    merged = []
    for start, end in sorted(result):
        if merged and start <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], end)
        else:
            merged.append([start, end])
    return text, merged


def draft(row):
    return dict(issue=row['issue'], id=row['qid'], text=row['text'], marks=json.loads(row['marks']),
                compared=bool(row['compared']), mastered=bool(row['mastered']), revision=row['revision'],
                mutationId=row['mutation'], updatedAt=row['updated_at'])


def attempt(row, q=None):
    q = q or QUESTIONS.get((row['issue'], row['qid']), {})
    return dict(aid=row['aid'], issue=row['issue'], id=row['qid'], text=row['text'],
                marks=json.loads(row['marks']), compared=bool(row['compared']), ts=row['created_at'],
                reason=row['reason'], q=q.get('q', row['qid']), chapter=q.get('chapter', '往期题目'))


class Conflict(Exception):
    pass


class Store:
    def __init__(self, path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.executescript(SCHEMA)
        from daily_issues import IssueCatalog
        self.catalog = IssueCatalog(self, CATALOG)
        from planner_backend import Planner
        self.planner = Planner(self)
        from resume_backend import Resumes
        self.resumes = Resumes(self)

    @contextmanager
    def connect(self):
        db = sqlite3.connect(self.path, timeout=15)
        db.row_factory = sqlite3.Row
        try:
            with db:
                yield db
        finally:
            db.close()

    def state(self):
        with self.connect() as db:
            db.execute('BEGIN')
            return {'drafts': [draft(r) for r in db.execute('SELECT * FROM drafts ORDER BY issue,qid')],
                    'attempts': self.attempts(db),
                    'issues': self.issues(db)}

    def issues(self, db=None):
        return [{'date': i['date'], 'n': i['n'], 'count': len(i['questions'])}
                for i in self.catalog.issues(db)]

    def attempts(self, db):
        return [attempt(r, self.catalog.question(r['issue'], r['qid'], db))
                for r in db.execute('SELECT * FROM attempts ORDER BY created_at,aid')]

    def save(self, data):
        key = (data.get('issue'), data.get('id'))
        if not self.catalog.question(*key):
            raise ValueError('未知期号或题目')
        text, marks = validate_content(data)
        token = data.get('mutationId')
        if not isinstance(token, str) or not 1 <= len(token) <= 100:
            raise ValueError('缺少保存标识')
        if type(data.get('revision')) is not int:
            raise ValueError('缺少作答版本')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', key).fetchone()
            if row['mutation'] == token:
                return draft(row)
            follows_own_save = (bool(data.get('parentMutationId')) and
                                data['parentMutationId'] == row['mutation'] and
                                data['revision'] + 1 == row['revision'])
            if row['revision'] != data['revision'] and not follows_own_save:
                raise Conflict('本题已在其他页面更新。当前输入已本机暂存，请先导出暂存作答，再刷新查看数据库版本。')
            db.execute('''UPDATE drafts SET text=?,marks=?,compared=?,mastered=?,revision=revision+1,
                          mutation=?,updated_at=? WHERE issue=? AND qid=?''',
                       (text, dump(marks), bool(data.get('compared')), bool(data.get('mastered')), token, now(), *key))
            return draft(db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', key).fetchone())

    def restart(self, data):
        issue, ids, expected = data.get('issue'), data.get('ids'), data.get('expected', {})
        token = data.get('requestId')
        if not isinstance(token, str) or not 1 <= len(token) <= 100:
            raise ValueError('缺少重做标识')
        if not isinstance(expected, dict):
            raise ValueError('缺少作答版本列表')
        if not isinstance(ids, list) or not ids or len(set(ids)) != len(ids):
            raise ValueError('重做题目列表错误')
        if any(not self.catalog.question(issue, qid) for qid in ids):
            raise ValueError('未知题目')
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            previous = db.execute('SELECT result FROM operations WHERE token=?', (token,)).fetchone()
            if previous:
                return json.loads(previous['result'])
            rows = [db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', (issue, qid)).fetchone() for qid in ids]
            if any(type(expected.get(r['qid'])) is not int or expected[r['qid']] != r['revision'] for r in rows):
                raise Conflict('作答已发生变化，未执行重做。请刷新后重试；已写内容仍保留。')
            archived = 0
            for row in rows:
                if row['text']:
                    db.execute('INSERT INTO attempts VALUES(?,?,?,?,?,?,?,?)',
                               (str(uuid.uuid4()), issue, row['qid'], row['text'], row['marks'], row['compared'], now(), '重做存档'))
                    archived += 1
                db.execute('''UPDATE drafts SET text='', marks='[]',compared=0,revision=revision+1,
                              mutation=?,updated_at=? WHERE issue=? AND qid=?''', (token, now(), issue, row['qid']))
            result = {'archived': archived, 'drafts': [draft(db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', (issue, qid)).fetchone()) for qid in ids],
                      'attempts': self.attempts(db)}
            db.execute('INSERT INTO operations VALUES(?,?)', (token, dump(result)))
            return result

    def import_legacy(self, data):
        drafts = data.get('drafts', [])
        attempts = data.get('attempts', [])
        if not isinstance(drafts, list) or not isinstance(attempts, list):
            raise ValueError('导入文件格式错误')
        if 'issueCatalog' in data:
            self.catalog.import_issues(data['issueCatalog'])
        count = 0
        with self.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            for d in drafts:
                if not isinstance(d, dict):
                    raise ValueError('草稿格式错误')
                key = (d.get('issue'), d.get('id'))
                if not self.catalog.question(*key, db=db):
                    continue
                text, marks = validate_content(d)
                row = db.execute('SELECT * FROM drafts WHERE issue=? AND qid=?', key).fetchone()
                # Existing database answers always take precedence over legacy imports.
                if row['revision'] != 0:
                    continue
                db.execute('''UPDATE drafts SET text=?,marks=?,compared=?,mastered=?,revision=1,
                              mutation='legacy-import',updated_at=? WHERE issue=? AND qid=?''',
                           (text, dump(marks), bool(d.get('compared')), bool(d.get('mastered')), now(), *key))
                count += 1
            for a in attempts:
                if not isinstance(a, dict):
                    raise ValueError('历史格式错误')
                if not self.catalog.question(a.get('issue'), a.get('id'), db):
                    continue
                text, marks = validate_content(a)
                if not text.strip():
                    continue
                stamp = str(a.get('ts') or now())
                aid = a.get('aid')
                if not isinstance(aid, str) or not 1 <= len(aid) <= 100:
                    aid = hashlib.sha256(dump([a['issue'], a['id'], text, stamp]).encode()).hexdigest()
                reason = a.get('reason', '旧版导入')
                if not isinstance(reason, str) or len(reason) > 50:
                    reason = '旧版导入'
                db.execute('INSERT OR IGNORE INTO attempts VALUES(?,?,?,?,?,?,?,?)',
                           (aid, a['issue'], a['id'], text, dump(marks), bool(a.get('compared')), stamp, reason))
        return {'importedDrafts': count}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB), **kwargs)

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        super().end_headers()

    def respond(self, value, status=200):
        body = dump(value).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        host = self.headers.get('Host', '')
        if host not in {f'127.0.0.1:{self.server.server_port}', f'localhost:{self.server.server_port}'}:
            self.respond({'error': '仅允许本机访问'}, 403)
            return False
        origin = self.headers.get('Origin')
        if origin and origin not in {f'http://{host}'}:
            self.respond({'error': '不允许跨站请求'}, 403)
            return False
        return True

    def do_GET(self):
        if not self.allowed():
            return
        path = urlparse(self.path).path
        if path.startswith('/api/agent/'):
            from agent_backend import get_agent
            try:
                return get_agent(self.server).handle_get(self, path)
            except (ValueError, sqlite3.Error) as error:
                return self.respond({'error': str(error)}, 400)
        if path == '/api/health':
            return self.respond({'app': 'daily10-local', 'version': 2})
        if path == '/api/daily/status':
            from daily_issues import get_daily
            return self.respond(get_daily(self.server).status())
        if path == '/api/issues':
            return self.respond({'issues': self.server.store.issues()})
        if path == '/api/planner':
            return self.respond(self.server.store.planner.state())
        if path == '/api/resumes':
            return self.respond(self.server.store.resumes.state())
        if path in {'/api/state', '/api/export'}:
            state = self.server.store.state()
            if path == '/api/export':
                from agent_backend import get_agent
                state['agent'] = get_agent(self.server).data.export()
                state['issueCatalog'] = self.server.store.catalog.issues()
                state['planner'] = self.server.store.planner.export()
                state['resumes'] = self.server.store.resumes.export()
            return self.respond(state)
        if path.startswith('/api/'):
            return self.respond({'error': '接口不存在'}, 404)
        match = re.fullmatch(r'/daily-10-(\d{4}-\d{2}-\d{2})\.html', path)
        if match:
            page = self.server.store.catalog.render(match[1])
            if page is None:
                return self.send_error(404, 'Issue not published')
            body = page.encode('utf-8')
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == '/assets/miora-sphere.jpg' and not (WEB / 'assets/miora-sphere.jpg').is_file():
            self.path = '/assets/miora-sphere-default.png'
        if path == '/favicon.ico':
            self.send_response(204)
            self.end_headers()
            return
        return super().do_GET()

    def handle_write(self):
        if not self.allowed():
            return
        try:
            length = int(self.headers.get('Content-Length', '0'))
            path = urlparse(self.path).path
            limit = 50_000_000 if path == '/api/import' else 16_000_000 if path.startswith('/api/resumes') else 5_000_000
            if length <= 0 or length > limit:
                raise ValueError('请求内容大小错误')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError('请求格式错误')
            route = (self.command, urlparse(self.path).path)
            if route == ('POST', '/api/resumes/validate'):
                from resume_backend import validate
                return self.respond({'data': validate(data.get('data'))})
            if route == ('POST', '/api/resumes/assist'):
                from agent_backend import get_agent
                return get_agent(self.server).resume_assist(self, data)
            if route == ('POST', '/api/daily/check'):
                from daily_issues import get_daily
                return self.respond(get_daily(self.server).check())
            if self.command == 'POST' and route[1].startswith('/api/agent/'):
                from agent_backend import get_agent
                return get_agent(self.server).handle_post(self, route[1], data)
            methods = {('PUT', '/api/draft'): self.server.store.save,
                       ('PUT', '/api/planner/item'): self.server.store.planner.save,
                       ('PUT', '/api/resumes/document'): self.server.store.resumes.save,
                       ('POST', '/api/planner/delete'): self.server.store.planner.delete,
                       ('POST', '/api/restart'): self.server.store.restart,
                       ('POST', '/api/import'): self.server.store.import_legacy}
            if route not in methods:
                return self.respond({'error': '接口不存在'}, 404)
            if route == ('POST', '/api/import') and 'resumes' in data:
                self.server.store.resumes.import_records(data['resumes'])
            if route == ('POST', '/api/import') and 'planner' in data:
                self.server.store.planner.import_records(data['planner'])
            if route == ('POST', '/api/import') and ('agent' in data or 'sessions' in data):
                from agent_backend import get_agent
                get_agent(self.server).data.import_records(data.get('agent', data))
            return self.respond(methods[route](data))
        except (Conflict, PlannerConflict, ResumeConflict) as err:
            return self.respond({'error': str(err)}, 409)
        except (ValueError, TypeError, KeyError, UnicodeError) as err:
            return self.respond({'error': str(err)}, 400)
        except sqlite3.Error:
            return self.respond({'error': '数据库写入失败，答题区未清空。请检查磁盘空间或文件权限。'}, 503)

    do_PUT = handle_write
    do_POST = handle_write


def main():
    parser = argparse.ArgumentParser(description='Daily10 local practice server')
    parser.add_argument('--port', type=int, default=8768)
    parser.add_argument('--db', type=Path, default=ROOT / 'data' / 'daily10.sqlite3')
    parser.add_argument('--no-browser', action='store_true')
    args = parser.parse_args()
    url = f'http://127.0.0.1:{args.port}/'
    try:
        server = ThreadingHTTPServer(('127.0.0.1', args.port), Handler)
    except OSError:
        from urllib.request import urlopen
        try:
            with urlopen(url + 'api/health', timeout=2) as response:
                existing = json.load(response)
            if existing.get('app') == 'daily10-local':
                print('Daily10 is already running: ' + url)
                if not args.no_browser:
                    webbrowser.open(url)
                return
        except Exception:
            pass
        print(f'Port {args.port} is in use. Run: python server.py --port {args.port + 1}')
        sys.exit(1)
    server.store = Store(args.db)
    from agent_backend import get_agent
    get_agent(server)
    from daily_issues import get_daily
    get_daily(server).start()
    print('Daily10: ' + url, flush=True)
    print('Database: ' + str(args.db.resolve()), flush=True)
    print('Keep this window open. Press Ctrl+C to stop.', flush=True)
    if not args.no_browser:
        threading.Timer(.5, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        get_daily(server).close()
        if getattr(server, 'agent', None):
            server.agent.close()
        server.server_close()


if __name__ == '__main__':
    main()
