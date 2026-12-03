"""Immutable issue snapshots, balanced bank rotation and app-lifetime daily checks."""
import copy
import datetime as dt
import hashlib
import json
from pathlib import Path
import re
import threading

ROOT = Path(__file__).resolve().parent
SHANGHAI = dt.timezone(dt.timedelta(hours=8), 'Asia/Shanghai')
SCHEMA = '''
CREATE TABLE IF NOT EXISTS daily_issues (
 issue TEXT PRIMARY KEY, number INTEGER UNIQUE NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS daily_questions (
 issue TEXT NOT NULL, qid TEXT NOT NULL, chapter TEXT NOT NULL, cycle INTEGER NOT NULL,
 payload TEXT NOT NULL, PRIMARY KEY(issue,qid), UNIQUE(cycle,qid));
CREATE INDEX IF NOT EXISTS daily_questions_cycle ON daily_questions(cycle,chapter);
'''


def today():
    return dt.datetime.now(SHANGHAI).date().isoformat()


def timestamp():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='microseconds')


def encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def valid_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        raise ValueError('期号日期格式错误')
    dt.date.fromisoformat(value)
    return value


def chapter_id(value):
    match = re.search(r'\d+', str(value))
    return match[0] if match else 'other'


def load_question_bank():
    local = ROOT / 'interview_bank/questions.json'
    path = local if local.is_file() else ROOT / 'examples/interview-questions.json'
    return json.loads(path.read_text(encoding='utf-8'))


def load_builtin_issues():
    local = ROOT / 'interview_bank/assets/catalog.json'
    if local.is_file():
        return json.loads(local.read_text(encoding='utf-8'))
    if (ROOT / 'interview_bank/questions.json').is_file():
        return []


def render_practice(ident, questions, topic_title=None, number='', date_label='', reference=''):
    def script_json(value):
        return (json.dumps(value, ensure_ascii=False).replace('<', '\\u003c').replace('>', '\\u003e')
                .replace('&', '\\u0026').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029'))

    from html import escape
    values = {'TITLE': escape(topic_title or '今日十题'), 'DATE_LABEL': escape(date_label),
              'SHEET_TYPE': 'topic' if topic_title else 'daily',
              'ISSUE_LABEL': ('专题练习' if topic_title else f'第 <strong>{number}</strong> 期 · {date_label}'),
              'DATA_JSON': script_json(questions), 'DATE_JSON': script_json(ident),
              'TOPIC_JSON': script_json(bool(topic_title)),
              'TICKS': '<span class="tick"></span>' * len(questions),
              'COUNT': str(len(questions)),
              'REFERENCE_NOTE': ('参考要点依据所选知识库资料生成。可通过题目下方的出处回看原文。'
                                 if topic_title else reference + ' 同一轮内题目不重复。')}
    template = (ROOT / 'templates/practice.html').read_text(encoding='utf-8')
    return re.sub(r'\{\{([A-Z_]+)\}\}', lambda m: values[m[1]], template)
    # The public checkout starts with one example issue when no private catalog is installed.
    questions = json.loads((ROOT / 'examples/interview-questions.json').read_text(encoding='utf-8'))[:10]
    return [{'date': '2026-11-30', 'n': 1, 'questions': [
        {'id': q['id'], 'chapter': '第 ' + q['chapter'] + ' 章', 'dot': 'var(--c' + q['chapter'] + ')',
         'q': q['q'], 'focus': '说明基本原理，并举例解释它解决的问题。', 'points': [q['answer']]}
        for q in questions
    ]}]


class IssueCatalog:
    def __init__(self, store, builtins, bank=None):
        self.store = store
        self.bank = bank if bank is not None else load_question_bank()
        self.bank_by_id = {q['id']: q for q in self.bank}
        if len(self.bank_by_id) != len(self.bank) or len(self.bank) < 10:
            raise ValueError('题库至少需要 10 道题，且题号不能重复')
        self.labels = {}
        for issue in builtins:
            for q in issue['questions']:
                self.labels.setdefault(chapter_id(q['chapter']), (q['chapter'], q['dot']))
        with self.store.connect() as db:
            db.executescript(SCHEMA)
            db.execute('BEGIN IMMEDIATE')
            for issue in builtins:
                if db.execute('SELECT issue FROM daily_issues WHERE issue=?', (issue['date'],)).fetchone():
                    continue
                snapshot = copy.deepcopy(issue)
                snapshot['origin'] = 'original'
                snapshot['cycleStart'] = snapshot['cycleEnd'] = 1
                self._insert(db, snapshot)

    def _insert(self, db, issue):
        db.execute('INSERT INTO daily_issues VALUES(?,?,?,?)', (issue['date'], issue['n'], encode(issue), timestamp()))
        for q in issue['questions']:
            db.execute('INSERT INTO daily_questions VALUES(?,?,?,?,?)',
                       (issue['date'], q['id'], chapter_id(q['chapter']), int(q.get('cycle', 1)), encode(q)))
            db.execute('INSERT OR IGNORE INTO drafts(issue,qid,updated_at) VALUES(?,?,?)', (issue['date'], q['id'], timestamp()))

    def issues(self, db=None):
        if db is None:
            with self.store.connect() as connection:
                return self.issues(connection)
        return [json.loads(r[0]) for r in db.execute('SELECT payload FROM daily_issues ORDER BY issue')]

    def get(self, day, db=None):
        if db is None:
            with self.store.connect() as connection:
                return self.get(day, connection)
        row = db.execute('SELECT payload FROM daily_issues WHERE issue=?', (day,)).fetchone()
        return json.loads(row[0]) if row else None

    def question(self, day, ident, db=None):
        if db is None:
            with self.store.connect() as connection:
                return self.question(day, ident, connection)
        row = db.execute('SELECT payload FROM daily_questions WHERE issue=? AND qid=?', (day, ident)).fetchone()
        return json.loads(row[0]) if row else None

    def question_snapshot(self, item, cycle):
        group = chapter_id(item.get('chapter'))
        label, dot = self.labels.get(group, ('第 ' + group + ' 章', 'var(--accent)'))
        answer = str(item.get('answer') or '').strip()
        # Preserve the bank's reference rather than asking a model to invent an answer.
        text = re.sub(r'(?<=[\w\u4e00-\u9fff])\n(?=[\w\u4e00-\u9fff])', '', answer)
        parts = [p.strip(' \n\t•') for p in re.split(r'\n\s*\n|\n(?=[•])', text) if p.strip()]
        return {'id': item['id'], 'chapter': label, 'dot': dot, 'page': item.get('page', ''),
                'q': item['q'], 'focus': '说明核心概念与关键机制，并结合适用场景和边界作答。',
                'points': parts or ['题库未提供参考答案，请结合自己的理解作答并向 Agent 提问。'],
                'cycle': cycle, 'answerOrigin': '题库原文'}

    def ensure(self, day):
        valid_date(day)
        with self.store.connect() as db:
            # Publication and draft initialization are atomic, including concurrent launches.
            db.execute('BEGIN IMMEDIATE')
            existing = self.get(day, db)
            if existing:
                return existing, False
            number = db.execute('SELECT COALESCE(MAX(number),0)+1 FROM daily_issues').fetchone()[0]
            cycle = db.execute('SELECT COALESCE(MAX(cycle),1) FROM daily_questions').fetchone()[0]
            selected, selected_ids, cycle_counts = [], set(), {}
            while len(selected) < 10:
                used = {r[0] for r in db.execute('SELECT qid FROM daily_questions WHERE cycle=?', (cycle,))}
                available = [q for q in self.bank if q['id'] not in used and q['id'] not in selected_ids]
                if not available:
                    cycle += 1
                    continue
                # Deterministic ties make retries predictable; least-used chapters fill exhausted quotas.
                available.sort(key=lambda q: hashlib.sha256((day + ':' + str(cycle) + ':' + q['id']).encode()).hexdigest())
                counts = {r['chapter']: r['n'] for r in db.execute('SELECT chapter,COUNT(*) AS n FROM daily_questions WHERE cycle=? GROUP BY chapter', (cycle,))}
                for group, amount in cycle_counts.get(cycle, {}).items():
                    counts[group] = counts.get(group, 0) + amount
                def priority(q):
                    group = chapter_id(q.get('chapter'))
                    daily = sum(chapter_id(x['chapter']) == group for x in selected)
                    return daily, counts.get(group, 0)
                item = min(available, key=priority)
                group = chapter_id(item.get('chapter'))
                selected.append(self.question_snapshot(item, cycle)); selected_ids.add(item['id'])
                per_cycle = cycle_counts.setdefault(cycle, {}); per_cycle[group] = per_cycle.get(group, 0) + 1
            issue = {'date': day, 'n': number, 'questions': selected, 'origin': 'bank-daily',
                     'cycleStart': min(q['cycle'] for q in selected), 'cycleEnd': max(q['cycle'] for q in selected)}
            self._insert(db, issue)
            return issue, True

    def import_issues(self, issues):
        if not isinstance(issues, list) or len(issues) > 10000:
            raise ValueError('期数备份格式错误')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            for raw in sorted(issues, key=lambda x: str(x.get('date', '')) if isinstance(x, dict) else ''):
                if not isinstance(raw, dict): raise ValueError('期数备份格式错误')
                day = valid_date(raw.get('date'))
                if self.get(day, db):
                    continue  # Never replace a published issue or its historical question text.
                questions = raw.get('questions')
                if not isinstance(questions, list) or len(questions) != 10:
                    raise ValueError('每一期必须包含 10 道题')
                identifiers = set()
                for q in questions:
                    if not isinstance(q, dict) or q.get('id') not in self.bank_by_id or q['id'] in identifiers:
                        raise ValueError('备份中有未知或重复题号')
                    if not all(isinstance(q.get(k), str) for k in ('q', 'chapter', 'dot', 'focus')) or not isinstance(q.get('points'), list) or not all(isinstance(p, str) for p in q['points']):
                        raise ValueError('题目快照格式错误')
                    if type(q.get('cycle', 1)) is not int or q.get('cycle', 1) < 1: raise ValueError('题目轮次错误')
                    identifiers.add(q['id'])
                issue = copy.deepcopy(raw)
                number = issue.get('n')
                if type(number) is not int or number < 1 or db.execute('SELECT number FROM daily_issues WHERE number=?', (number,)).fetchone():
                    number = db.execute('SELECT COALESCE(MAX(number),0)+1 FROM daily_issues').fetchone()[0]
                issue['n'] = number
                try:
                    self._insert(db, issue)
                except Exception as error:
                    import sqlite3
                    if isinstance(error, sqlite3.IntegrityError):
                        raise ValueError('备份题目轮次与现有选题记录冲突，未导入新期数') from error
                    raise

    def render(self, day):
        issue = self.get(day)
        if not issue: return None
        date = dt.date.fromisoformat(day)
        week = ['周一','周二','周三','周四','周五','周六','周日'][date.weekday()]
        reference = ('参考答案摘自本地题库原文；未提供标准答案的题目会明确提示，可向 Agent 讨论。'
                     if issue.get('origin') == 'bank-daily' else
                     '答案要点沿用原期次整理内容；第 4 章为行为面开放题，给出回答框架。')
        return render_practice(day, issue['questions'], number=str(issue['n']).zfill(2),
                               date_label=f'{date.year} 年 {date.month} 月 {date.day} 日 {week}',
                               reference=reference)


class DailyScheduler:
    def __init__(self, store, clock=today, interval=30):
        self.store, self.clock, self.interval = store, clock, interval
        self.stopped = threading.Event()
        self.lock = threading.Lock()
        self.thread = None
        self.last_date, self.last_error, self.last_created = '', '', False

    def check(self):
        with self.lock:
            day = self.clock()
            if self.stopped.is_set():
                raise ValueError('项目正在关闭，停止每日选题')
            try:
                issue, created = self.store.catalog.ensure(day)
                self.last_date, self.last_error, self.last_created = day, '', created
                return self.status(issue, day)
            except Exception as error:
                self.last_date, self.last_error = day, str(error)
                raise

    def status(self, issue=None, day=None):
        day = day or self.clock()
        issue = issue or self.store.catalog.get(day)
        return {'date': day, 'timezone': 'Asia/Shanghai', 'ready': bool(issue),
                'issue': {'date': issue['date'], 'n': issue['n'], 'count': len(issue['questions']),
                          'cycleStart': issue.get('cycleStart', 1), 'cycleEnd': issue.get('cycleEnd', 1),
                          'url': 'daily-10-' + issue['date'] + '.html'} if issue else None,
                'error': self.last_error, 'lastChecked': self.last_date, 'created': self.last_created,
                'policy': '每天一期，优先整库同轮不重复；方向不足时用其他未出题补足；关闭项目后不运行。'}

    def start(self):
        if self.thread: return
        try: self.check()
        except Exception: pass  # Keep the practice app usable and expose a retryable error in status.
        def run():
            while not self.stopped.wait(self.interval):
                try:
                    if self.last_date != self.clock() or self.last_error:
                        self.check()
                except Exception: pass
        self.thread = threading.Thread(target=run, name='daily10-daily-check', daemon=True)
        self.thread.start()

    def close(self):
        self.stopped.set()
        if self.thread and self.thread is not threading.current_thread(): self.thread.join(timeout=3)


def get_daily(server):
    if not getattr(server, 'daily', None):
        with _lock:
            if not getattr(server, 'daily', None): server.daily = DailyScheduler(server.store)
    return server.daily


_lock = threading.Lock()
