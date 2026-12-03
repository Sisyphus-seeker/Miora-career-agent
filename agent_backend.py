"""Local Agent persistence, Windows secret storage and supervised Node transport."""
import ctypes
from ctypes import wintypes
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import sqlite3
import subprocess
import threading
import time
from urllib.parse import urlparse, parse_qs
import uuid

ROOT = Path(__file__).resolve().parent
SCHEMA = '''
CREATE TABLE IF NOT EXISTS agent_profiles(id TEXT PRIMARY KEY, data TEXT NOT NULL, secret BLOB, caps TEXT NOT NULL DEFAULT '{}');
CREATE TABLE IF NOT EXISTS agent_preferences(id INTEGER PRIMARY KEY CHECK(id=1), active_profile TEXT);
CREATE TABLE IF NOT EXISTS agent_sessions(id TEXT PRIMARY KEY, title TEXT NOT NULL, scope TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agent_messages(id TEXT PRIMARY KEY, session_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, meta TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS agent_messages_session ON agent_messages(session_id,created_at);
CREATE TABLE IF NOT EXISTS agent_notes(id TEXT PRIMARY KEY, issue TEXT, qid TEXT, content TEXT NOT NULL, created_at TEXT NOT NULL);
'''


def encoded(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def stamp():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec='microseconds')


class Blob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def protect(value, decrypt=False):
    if os.name != 'nt':
        raise ValueError('密钥存储需要 Windows DPAPI')
    raw = value if decrypt else value.encode('utf-8')
    buffer = ctypes.create_string_buffer(raw)
    source = Blob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_ubyte)))
    result = Blob()
    api = ctypes.windll.crypt32.CryptUnprotectData if decrypt else ctypes.windll.crypt32.CryptProtectData
    api.argtypes = [ctypes.POINTER(Blob), ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, ctypes.POINTER(Blob)]
    api.restype = wintypes.BOOL
    if not api(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise ValueError('无法处理密钥；若更换了电脑或 Windows 账户，请重新填写 API Key')
    try:
        data = ctypes.string_at(result.data, result.size)
        return data.decode('utf-8') if decrypt else data
    finally:
        ctypes.windll.kernel32.LocalFree.argtypes = [ctypes.c_void_p]
        ctypes.windll.kernel32.LocalFree(ctypes.cast(result.data, ctypes.c_void_p))


class AgentData:
    def __init__(self, store):
        self.store = store
        with store.connect() as db:
            db.executescript(SCHEMA)

    def settings(self):
        with self.store.connect() as db:
            active = db.execute('SELECT active_profile FROM agent_preferences WHERE id=1').fetchone()
            profiles = []
            for row in db.execute('SELECT * FROM agent_profiles ORDER BY rowid'):
                profiles.append({**json.loads(row['data']), 'id': row['id'], 'keyConfigured': bool(row['secret']),
                                 'capabilities': json.loads(row['caps'])})
        return {'profiles': profiles, 'activeProfileId': active[0] if active else None}

    def save_profile(self, body):
        ident = body.get('id') or str(uuid.uuid4())
        if not isinstance(ident, str) or len(ident) > 100:
            raise ValueError('配置标识错误')
        fields = {name: str(body.get(name, '')).strip() for name in ('name', 'baseUrl', 'model', 'protocol', 'webMode')}
        fields['baseUrl'] = re.sub(r'/(chat/completions|responses)/?$', '', fields['baseUrl'].rstrip('/'))
        address = urlparse(fields['baseUrl'])
        if address.scheme not in ('http', 'https') or not address.hostname or address.username or address.password or address.query or address.fragment:
            raise ValueError('请填写正确的 API 基础地址，例如 https://你的服务/v1，不要在地址中填写密钥')
        if not fields['name'] or not fields['model'] or max(map(len, fields.values())) > 2048:
            raise ValueError('请填写配置名称和模型名称')
        if fields['protocol'] not in ('chat-completions', 'responses'):
            raise ValueError('请选择 OpenAI 兼容协议')
        if fields['webMode'] not in ('web_search', 'web_search_options', 'enable_search'):
            raise ValueError('请选择服务商的原生联网方式')
        key = body.get('apiKey', '')
        if not isinstance(key, str) or len(key) > 4096 or '\r' in key or '\n' in key:
            raise ValueError('API Key 格式错误')
        with self.store.connect() as db:
            row = db.execute('SELECT * FROM agent_profiles WHERE id=?', (ident,)).fetchone()
            secret = protect(key.strip()) if key.strip() else (row['secret'] if row else None)
            if not secret:
                raise ValueError('首次保存请填写 API Key')
            same = row and json.loads(row['data']) == fields and not key.strip()
            caps = row['caps'] if same else '{}'
            db.execute('INSERT OR REPLACE INTO agent_profiles VALUES(?,?,?,?)', (ident, encoded(fields), secret, caps))
            db.execute('INSERT OR REPLACE INTO agent_preferences VALUES(1,?)', (ident,))
        return self.settings()

    def activate(self, ident):
        with self.store.connect() as db:
            if not db.execute('SELECT id FROM agent_profiles WHERE id=?', (ident,)).fetchone():
                raise ValueError('配置不存在')
            db.execute('INSERT OR REPLACE INTO agent_preferences VALUES(1,?)', (ident,))
        return self.settings()

    def delete_profile(self, ident):
        with self.store.connect() as db:
            db.execute('DELETE FROM agent_profiles WHERE id=?', (ident,))
            active = db.execute('SELECT active_profile FROM agent_preferences WHERE id=1').fetchone()
            if active and active[0] == ident:
                other = db.execute('SELECT id FROM agent_profiles ORDER BY rowid LIMIT 1').fetchone()
                db.execute('INSERT OR REPLACE INTO agent_preferences VALUES(1,?)', (other[0] if other else None,))
        return self.settings()

    def delete_session(self, ident):
        with self.store.connect() as db:
            db.execute('DELETE FROM agent_messages WHERE session_id=?', (ident,))
            db.execute('DELETE FROM agent_sessions WHERE id=?', (ident,))
        return {'ok': True}

    def profile(self, ident=None):
        with self.store.connect() as db:
            if not ident:
                row = db.execute('SELECT active_profile FROM agent_preferences WHERE id=1').fetchone()
                ident = row[0] if row else None
            row = db.execute('SELECT * FROM agent_profiles WHERE id=?', (ident,)).fetchone()
            if not row:
                raise ValueError('请先在模型设置中保存一个模型配置')
            return {**json.loads(row['data']), 'id': row['id'], 'apiKey': protect(row['secret'], True), 'capabilities': json.loads(row['caps'])}

    def capability(self, ident, kind, result):
        with self.store.connect() as db:
            row = db.execute('SELECT caps FROM agent_profiles WHERE id=?', (ident,)).fetchone()
            if row:
                caps = json.loads(row[0]); caps[kind] = {**result, 'testedAt': stamp()}
                db.execute('UPDATE agent_profiles SET caps=? WHERE id=?', (encoded(caps), ident))

    def sessions(self, scope=None):
        with self.store.connect() as db:
            query = 'SELECT * FROM agent_sessions' + (' WHERE scope=?' if scope else '') + ' ORDER BY updated_at DESC LIMIT 100'
            rows = db.execute(query, (scope,) if scope else ()).fetchall()
            return [dict(row) for row in rows]

    def messages(self, ident):
        with self.store.connect() as db:
            rows = db.execute('SELECT * FROM agent_messages WHERE session_id=? ORDER BY created_at,rowid', (ident,)).fetchall()
            return [{**dict(r), 'meta': json.loads(r['meta'])} for r in rows]

    def session(self, body):
        issue, qid = str(body.get('issue') or ''), str(body.get('questionId') or '')
        scope = 'question:' + issue + ':' + qid if qid else ('issue:' + issue if issue else 'global')
        ident = body.get('sessionId')
        with self.store.connect() as db:
            if ident:
                row = db.execute('SELECT * FROM agent_sessions WHERE id=?', (ident,)).fetchone()
                if not row or row['scope'] != scope:
                    raise ValueError('会话与当前题目不匹配，请新建对话')
            else:
                ident = str(uuid.uuid4())
                text = str(body.get('message', ''))
                db.execute('INSERT INTO agent_sessions VALUES(?,?,?,?,?)', (ident, text[:40] or '新对话', scope, stamp(), stamp()))
        return ident

    def add_message(self, session, role, content, meta=None):
        with self.store.connect() as db:
            db.execute('INSERT INTO agent_messages VALUES(?,?,?,?,?,?)', (str(uuid.uuid4()), session, role, content, encoded(meta or {}), stamp()))
            db.execute('UPDATE agent_sessions SET updated_at=? WHERE id=?', (stamp(), session))

    def note(self, body):
        return {'ok': True, 'note': self.store.study.save_note(body, legacy=True)}

    def export(self):
        with self.store.connect() as db:
            return {'sessions': [dict(r) for r in db.execute('SELECT * FROM agent_sessions ORDER BY created_at')],
                    'messages': [{**dict(r), 'meta': json.loads(r['meta'])} for r in db.execute('SELECT * FROM agent_messages ORDER BY created_at')],
                    'notes': [dict(r) for r in db.execute('SELECT * FROM agent_notes ORDER BY created_at')]}

    def import_records(self, records):
        if not isinstance(records, dict): raise ValueError('Agent 备份格式错误')
        sessions, messages, notes = (records.get(k, []) for k in ('sessions', 'messages', 'notes'))
        if any(not isinstance(rows, list) or len(rows) > 100000 for rows in (sessions, messages, notes)):
            raise ValueError('Agent 备份记录格式错误')
        for item in sessions + messages + notes:
            if not isinstance(item, dict) or not isinstance(item.get('id'), str) or not 1 <= len(item['id']) <= 100:
                raise ValueError('Agent 备份记录缺少有效标识')
        for item in sessions:
            if not all(isinstance(item.get(k), str) for k in ('title', 'scope', 'created_at', 'updated_at')):
                raise ValueError('会话备份格式错误')
        for item in messages:
            if item.get('role') not in ('user', 'assistant') or not isinstance(item.get('content'), str) or not isinstance(item.get('session_id'), str):
                raise ValueError('消息备份格式错误')
            if not isinstance(item.get('meta', {}), dict): raise ValueError('消息元数据格式错误')
        for item in notes:
            if not isinstance(item.get('content'), str): raise ValueError('笔记备份格式错误')
        with self.store.connect() as db:
            for row in sessions:
                db.execute('INSERT OR IGNORE INTO agent_sessions VALUES(?,?,?,?,?)', (row['id'], row['title'][:100], row['scope'][:250], row['created_at'], row['updated_at']))
            for row in messages:
                if not db.execute('SELECT id FROM agent_sessions WHERE id=?', (row['session_id'],)).fetchone():
                    raise ValueError('消息所属会话不存在，导入未完成')
                db.execute('INSERT OR IGNORE INTO agent_messages VALUES(?,?,?,?,?,?)', (row['id'], row['session_id'], row['role'], row['content'], encoded(row.get('meta', {})), str(row.get('created_at') or stamp())))
            for row in notes:
                revision = row.get('revision', 1)
                if (type(revision) is not int or not 1 <= revision < 2**53
                        or not isinstance(row.get('title', ''), str) or not isinstance(row.get('updated_at', ''), str)):
                    raise ValueError('笔记版本或标题格式错误')
                db.execute('''INSERT OR IGNORE INTO agent_notes(id,issue,qid,content,created_at,title,revision,updated_at)
                    VALUES(?,?,?,?,?,?,?,?)''', (row['id'], row.get('issue'), row.get('qid'), row['content'],
                    str(row.get('created_at') or stamp()), row.get('title', '')[:160], revision, row.get('updated_at', '')))
        return {'ok': True}


class AgentManager:
    def __init__(self, server):
        self.server = server
        self.data = AgentData(server.store)
        self.token = secrets.token_urlsafe(32)
        self.process = None
        self.port = None
        self.lock = threading.Lock()
        self.runs = {}
        self.session_running = set()
        self.run_lock = threading.Lock()
        self.closed = False
        self.bank = self.server.store.catalog.bank

    def start(self):
        with self.lock:
            if self.closed:
                raise ValueError('项目正在关闭')
            if self.process and self.process.poll() is None:
                return
            executable = shutil.which('node')
            if not executable:
                raise ValueError('Agent 需要 Node.js 22.18+，请安装后重新启动项目')
            env = {**os.environ, 'DAILY10_AGENT_TOKEN': self.token,
                   'DAILY10_CORE_URL': 'http://127.0.0.1:%s' % self.server.server_port}
            # Use Windows' trusted roots as well as Node's bundled roots. Keep TLS verification enabled.
            self.process = subprocess.Popen([executable, '--use-system-ca', str(ROOT / 'agent/service.ts')], env=env,
                                            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
            result = []
            reader = threading.Thread(target=lambda: result.append(self.process.stdout.readline()), daemon=True)
            reader.start(); reader.join(8)
            if reader.is_alive() or not result or not result[0]:
                self.process.kill(); self.process.wait(timeout=3)
                raise ValueError('Agent 启动失败，请检查 Node.js 版本是否为 22.18+，或查看使用说明')
            try:
                self.port = json.loads(result[0])['port']
            except (KeyError, ValueError):
                self.process.kill(); self.process.wait(timeout=3)
                raise ValueError('Agent 服务启动信息无效')

    def request(self, path, body, timeout=130):
        self.start()
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=timeout)
        connection.request('POST', path, encoded(body).encode('utf-8'), {'Content-Type': 'application/json', 'X-Agent-Token': self.token})
        return connection, connection.getresponse()

    def cancel(self, ident):
        if not self.process or self.process.poll() is not None:
            return {'ok': True}
        c = http.client.HTTPConnection('127.0.0.1', self.port, timeout=3)
        try:
            c.request('POST', '/cancel', encoded({'id': ident}), {'X-Agent-Token': self.token, 'Content-Type': 'application/json'})
            c.getresponse().read()
        except OSError:
            pass
        finally:
            c.close()
        return {'ok': True}

    def close(self):
        with self.lock:
            self.closed = True
            if self.process and self.process.poll() is None:
                self.process.terminate()
                try:
                    self.process.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    self.process.kill(); self.process.wait(timeout=3)
            if self.process and self.process.stdout:
                self.process.stdout.close()

    def tool(self, body, context):
        name, args = body.get('name'), body.get('args', {})
        if not isinstance(args, dict):
            raise ValueError('工具参数无效')
        issue, qid = context.get('issue'), context.get('questionId')
        hint = context.get('mode') == 'hint'
        include_history = bool(context.get('includeHistory'))
        if name == 'search_questions':
            query = str(args.get('query', ''))[:300].lower()
            words = re.findall(r'[a-z0-9.]+|[\u4e00-\u9fff]{1,}', query)
            terms = set(words)
            for word in words:
                if re.search(r'[\u4e00-\u9fff]', word) and len(word) > 2:
                    terms.update(word[i:i+2] for i in range(len(word)-1))
            scored = []
            for item in self.bank:
                hay = (item['id'] + ' ' + item['q'] + ' ' + item.get('answer', '')).lower()
                score = sum((4 if term in item['q'].lower() else 1) for term in terms if term in hay)
                if query == item['id']:
                    score += 100
                if score:
                    result = {'id': item['id'], 'question': item['q'], 'chapter': item.get('chapter'), 'page': item.get('page')}
                    if not hint:
                        result['reference'] = item.get('answer', '')[:2800]
                    scored.append((score, result))
            return [r for _, r in sorted(scored, key=lambda x: x[0], reverse=True)[:6]]
        if name == 'get_question':
            target = str(args.get('id') or qid or '')
            match = next((q for q in self.bank if q['id'] == target), None)
            current = self.server.store.question(issue, target)
            if not match and not current:
                return {'error': '未找到题目'}
            result = ({k: v for k, v in match.items() if k != 'answer'} if match else
                      {k: current[k] for k in ('id', 'q', 'chapter')})
            if not hint and match:
                result['answer'] = match.get('answer', '')[:5000]
            if current:
                result['focus'] = current['focus']
                if not hint:
                    result['points'] = current['points']
            return result
        if name == 'get_daily_issue':
            from daily_issues import get_daily
            status = get_daily(self.server).check()
            current = self.server.store.catalog.get(status['date'])
            return {**status, 'questions': [{'id': q['id'], 'question': q['q'], 'chapter': q['chapter']}
                                           for q in current['questions']],
                    'notice': '应用从本地题库自动选题，不调用模型生成题目；已发布的期次不会覆盖。'}
        if name == 'read_practice':
            target = str(args.get('id') or qid or '')
            state = self.server.store.state(include_topics=True, scope=issue or None)
            drafts = [d for d in state['drafts'] if (not issue or d['issue'] == issue) and (not target or d['id'] == target)]
            if not include_history:
                drafts = [d for d in drafts if issue and d['id'] == qid]
            result = {'drafts': drafts[:20]}
            if include_history:
                result['attempts'] = [a for a in state['attempts'] if (not issue or a['issue'] == issue) and (not target or a['id'] == target)][-12:]
            return result
        if name == 'read_notes':
            with self.server.store.connect() as db:
                rows = db.execute('SELECT * FROM agent_notes WHERE (?="" OR qid=?) ORDER BY created_at DESC LIMIT 8', (qid or '', qid or '')).fetchall()
                return [dict(r) for r in rows]
        raise ValueError('未知工具')

    def chat(self, handler, body):
        text = body.get('message', '')
        if not isinstance(text, str) or not text.strip() or len(text) > 12000:
            raise ValueError('请输入问题，最多 12000 字符')
        issue, qid = body.get('issue'), body.get('questionId')
        current = self.server.store.question(issue, qid) if qid else None
        if qid and not current:
            raise ValueError('题目上下文不存在')
        profile = self.data.profile()
        self.start()
        session = self.data.session(body)
        context = {k: body.get(k) for k in ('issue', 'questionId', 'includeHistory', 'mode', 'web')}
        context['mode'] = 'hint' if qid and body.get('mode') == 'hint' else 'explain'
        context['question'] = (current or {}).get('q', '')
        if qid:
            draft = self.server.store.saved_draft(issue, qid)
            context['currentDraft'] = draft['text'][:12000] if draft else ''
        if not context['includeHistory']:
            context['historyPolicy'] = '未授权跨题作答与历史；只能读取当前题当前草稿'
        ident = str(uuid.uuid4())
        with self.run_lock:
            if session in self.session_running:
                raise ValueError('此会话正在另一个页面生成，请先停止原任务或新建对话')
            self.session_running.add(session)
        try:
            messages = self.data.messages(session)[-24:]
            budget = 24000
            trimmed = []
            for message in reversed(messages):
                if budget <= 0: break
                content = message['content'][-min(8000, budget):]
                budget -= len(content)
                trimmed.append({**message, 'content': content})
            messages = list(reversed(trimmed))
            self.runs[ident] = context
            self.data.add_message(session, 'user', text, context)
        except Exception:
            self.runs.pop(ident, None)
            with self.run_lock: self.session_running.discard(session)
            raise
        output, sources, trace, error, source_warning = '', [], [], None, ''
        connection = None
        connected = True

        def emit(event):
            nonlocal connected
            if not connected:
                return
            try:
                handler.wfile.write((encoded(event) + '\n').encode('utf-8')); handler.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                connected = False
                self.cancel(ident)

        handler.send_response(200)
        handler.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
        handler.send_header('Connection', 'close')
        handler.end_headers()
        handler.close_connection = True
        emit({'type': 'start', 'sessionId': session, 'runId': ident})
        try:
            connection, response = self.request('/chat', {'id': ident, 'profile': profile, 'context': context,
                'message': text, 'messages': [{'role': m['role'], 'content': m['content']} for m in messages if m['content']]})
            if response.status != 200:
                raise ValueError('Agent 服务请求失败')
            while True:
                line = response.readline(1_000_000)
                if not line:
                    break
                event = json.loads(line)
                kind = event.get('type')
                if kind == 'delta': output += event.get('text', '')
                if kind == 'sources':
                    sources = event.get('sources', [])
                    source_warning = event.get('warning', '')
                if kind in ('tool', 'status'): trace.append(event)
                if kind == 'error': error = event.get('message', '生成失败')
                emit(event)
        except Exception as problem:
            error = '生成已中断，请重试。' if not self.closed else '项目关闭，生成已停止。'
            if isinstance(problem, ValueError): error = str(problem)
            emit({'type': 'error', 'message': error})
        finally:
            if connection: connection.close()
            self.runs.pop(ident, None)
            if not output and not error:
                error = '模型没有返回有效内容'
                emit({'type': 'error', 'message': error})
            try:
                self.data.add_message(session, 'assistant', output, {'sources': sources, 'trace': trace[-30:],
                                      'error': error, 'mode': context['mode'], 'web': bool(context.get('web')),
                                      'sourceWarning': source_warning, 'model': profile['model'], 'profile': profile['name']})
                emit({'type': 'saved', 'sessionId': session})
            except sqlite3.Error:
                emit({'type': 'error', 'message': '讲解已生成，但会话写入失败，请先复制内容并检查磁盘空间。'})
            finally:
                with self.run_lock:
                    self.session_running.discard(session)

    def handle_get(self, handler, path):
        query = parse_qs(urlparse(handler.path).query)
        if path == '/api/agent/settings': return handler.respond(self.data.settings())
        if path == '/api/agent/sessions': return handler.respond(self.data.sessions(query.get('scope', [None])[0]))
        if path == '/api/agent/messages': return handler.respond(self.data.messages(query.get('session', [''])[0]))
        if path == '/api/agent/export': return handler.respond(self.data.export())
        if path == '/api/agent/notes':
            return handler.respond(self.tool({'name': 'read_notes'}, {'questionId': query.get('question', [''])[0]}))
        return handler.respond({'error': '接口不存在'}, 404)

    def resume_assist(self, handler, body):
        task = body.get('task')
        request_id = body.get('id')
        profile_id = body.get('profileId')
        data = body.get('input')
        if not isinstance(request_id, str) or not re.fullmatch(r'resume-[a-f0-9-]{36}', request_id):
            raise ValueError('简历任务编号无效')
        if not isinstance(profile_id, str) or not profile_id:
            raise ValueError('请选择一个已配置的模型')
        if not isinstance(data, dict):
            raise ValueError('简历任务输入格式有误')
        if task == 'polish':
            content, requirements = data.get('content'), data.get('requirements', '')
            if not isinstance(content, str) or not content.strip() or len(content) > 30000:
                raise ValueError('润色字段需包含正文，最多 30,000 字')
            if not isinstance(requirements, str) or len(requirements) > 1000:
                raise ValueError('润色要求最多 1,000 字')
            payload = {'content': content, 'requirements': requirements}
        elif task == 'proofread':
            fields = data.get('fields')
            if not isinstance(fields, list) or not 1 <= len(fields) <= 400:
                raise ValueError('请选择有正文的简历进行校对')
            payload = {'fields': []}
            for field in fields:
                if (not isinstance(field, dict) or not isinstance(field.get('id'), str)
                    or not re.fullmatch(r'f[0-9]{1,3}', field['id']) or not isinstance(field.get('text'), str)):
                    raise ValueError('校对字段格式有误')
                payload['fields'].append({'id': field['id'], 'text': field['text']})
            if sum(len(field['text']) for field in payload['fields']) > 60000:
                raise ValueError('校对正文最多 60,000 字')
        elif task == 'import_text':
            text = data.get('text')
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= 60_000:
                raise ValueError('简历识别支持 60,000 字以内的正文')
            payload = {'text': text}
        elif task == 'pdf':
            images = data.get('images')
            if not isinstance(images, list) or not 1 <= len(images) <= 10:
                raise ValueError('AI 识别支持 1 至 10 页 PDF')
            if any(not isinstance(image, str) or not re.fullmatch(r'data:image/jpeg;base64,[A-Za-z0-9+/]+={0,2}', image)
                   for image in images) or sum(map(len, images)) > 15_000_000:
                raise ValueError('PDF 页图格式或大小不符合要求')
            payload = {'images': images}
            image_pages = data.get('imagePages')
            if image_pages is not None:
                if (not isinstance(image_pages, list) or len(image_pages) != len(images)
                        or any(type(page) is not int or not 1 <= page <= 20 for page in image_pages)
                        or image_pages != sorted(set(image_pages))):
                    raise ValueError('PDF 页码格式不正确')
                text = data.get('text', '')
                if not isinstance(text, str) or len(text) > 60_000:
                    raise ValueError('简历识别支持 60,000 字以内的正文')
                payload.update(imagePages=image_pages, text=text)
        else:
            raise ValueError('未知的简历任务')

        return self.stream_assist(handler, '/resume-assist', request_id, self.data.profile(profile_id),
                                  task, payload, '简历')

    def job_assist(self, handler, body):
        from job_applications import CAPABILITY

        request_id, task = body.get('requestId'), body.get('task')
        if not isinstance(request_id, str) or not re.fullmatch(r'job-[0-9a-f-]{36}', request_id):
            raise ValueError('岗位任务请求标识无效')
        if task not in ('optimize', 'greeting'):
            raise ValueError('未知的岗位任务')
        payload = self.server.store.jobs.context(body.get('id'), body.get('revision'), body.get('resume'),
                                                  task, body.get('facts', ''),
                                                  editor=task == 'optimize' and body.get('editor') is True)
        payload['capability'] = CAPABILITY if task == 'optimize' else 'job-application.greeting@1'
        return self.stream_assist(handler, '/job-assist', request_id, self.data.profile(), task, payload, '岗位')

    def study_assist(self, handler, body):
        from study_backend import DIFFICULTIES, field
        request_id, task = body.get('id'), body.get('task')
        if not isinstance(request_id, str) or not re.fullmatch(r'study-[0-9a-f-]{36}', request_id):
            raise ValueError('学习任务请求标识无效')
        if task == 'ask':
            query = field(body.get('query'), 600, '资料问题')
            options = {}
        elif task == 'generate':
            query = body.get('query', '')
            if not isinstance(query, str) or len(query) > 240:
                raise ValueError('出题主题最多 240 字')
            query = query.strip()
            count, difficulty = body.get('count'), body.get('difficulty')
            if type(count) is not int or not 1 <= count <= 10 or not isinstance(difficulty, str) or difficulty not in DIFFICULTIES:
                raise ValueError('请选择有效的难度和题量')
            options = {'count': count, 'difficulty': difficulty}
        else:
            raise ValueError('未知的学习任务')
        parts = self.server.store.study.context(body.get('sources'), query)
        if not parts:
            return handler.respond({'error': '所选资料中没有找到相关内容，请换一个关键词或选择更多相关资料。'}, 422)
        profile = self.data.profile()
        return self.stream_assist(handler, '/study-assist', request_id, profile, task,
                                  {'query': query, 'parts': parts, **options}, '学习')

    def stream_assist(self, handler, path, request_id, profile, task, payload, label):
        try:
            connection, response = self.request(path, {
                'id': request_id, 'profile': profile, 'task': task, 'input': payload
            })
        except OSError:
            return handler.respond({'error': f'{label}模型服务暂时无法连接，请稍后重试。'}, 502)
        try:
            if response.status != 200:
                return handler.respond({'error': f'{label}模型任务未能开始，请重试。'}, 502)
            handler.send_response(200)
            handler.send_header('Content-Type', 'application/x-ndjson; charset=utf-8')
            handler.send_header('Cache-Control', 'no-store')
            handler.end_headers()
            while True:
                line = response.readline(12_100_000)
                if not line:
                    break
                if path == '/job-assist':
                    event = json.loads(line)
                    if event.get('type') == 'diagnostic':
                        usage = event.get('usage', {})
                        handler.log_message('job model request=%s capability=%s ms=%d code=%s input=%s output=%s rejected=%s issue=%s',
                                            request_id, payload['capability'], event['elapsedMs'], event['code'],
                                            usage.get('input', '-'), usage.get('output', '-'),
                                            encoded(event.get('rejected', {})), event.get('issue', '-'))
                        continue
                handler.wfile.write(line)
                handler.wfile.flush()
        except OSError:
            self.cancel(request_id)
        finally:
            connection.close()

    def handle_post(self, handler, path, body):
        if path == '/api/agent/settings': return handler.respond(self.data.save_profile(body))
        if path == '/api/agent/activate': return handler.respond(self.data.activate(body.get('id')))
        if path == '/api/agent/delete-profile': return handler.respond(self.data.delete_profile(body.get('id')))
        if path == '/api/agent/delete-session':
            with self.run_lock:
                if body.get('id') in self.session_running:
                    raise ValueError('请先停止此会话的生成，再删除对话')
                return handler.respond(self.data.delete_session(body.get('id')))
        if path == '/api/agent/cancel': return handler.respond(self.cancel(body.get('id')))
        if path == '/api/agent/notes': return handler.respond(self.data.note(body))
        if path == '/api/agent/test':
            kind = body.get('kind')
            if kind not in ('connection', 'tools', 'web'): raise ValueError('检测类型错误')
            profile = self.data.profile(body.get('profileId'))
            connection, response = self.request('/test', {'profile': profile, 'kind': kind})
            try:
                result = json.loads(response.read(200000))
            finally:
                connection.close()
            self.data.capability(profile['id'], kind, result)
            return handler.respond(result)
        if path == '/api/agent/chat': return self.chat(handler, body)
        if path == '/api/agent/internal-tool':
            if handler.headers.get('X-Agent-Token') != self.token:
                return handler.respond({'error': '无权访问'}, 403)
            context = self.runs.get(body.get('runId'))
            if not context: raise ValueError('任务已结束')
            return handler.respond(self.tool(body, context))
        return handler.respond({'error': '接口不存在'}, 404)


def init_agent(server):
    server.agent = AgentManager(server)
    return server.agent


_initialization = threading.Lock()


def get_agent(server):
    with _initialization:
        return getattr(server, 'agent', None) or init_agent(server)
