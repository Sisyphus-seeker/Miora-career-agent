"""Local schedules and todos; revisions protect changes made in another window."""
import datetime as dt
import json
import re
import uuid

SCHEMA = '''CREATE TABLE IF NOT EXISTS planner_items(
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL);'''


class PlannerConflict(Exception):
    pass


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='microseconds')


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def validate(body):
    if not isinstance(body, dict): raise ValueError('日程或待办格式错误')
    kind = body.get('kind')
    if kind not in ('event', 'todo'): raise ValueError('项目类型错误')
    result = {'kind': kind}
    for key, limit in [('title',300),('location',500),('notes',10000)]:
        value = body.get(key, '')
        if not isinstance(value,str) or len(value)>limit: raise ValueError('标题或说明过长')
        result[key] = value.strip()
    if not result['title']: raise ValueError('请填写标题')
    day = body.get('date', '')
    if not isinstance(day,str): raise ValueError('日期格式错误')
    if day:
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}',day): raise ValueError('日期格式错误')
        dt.date.fromisoformat(day)
    elif kind=='event': raise ValueError('请选择日程日期')
    result['date'] = day
    for key in ('start','end'):
        value = body.get(key,'') if kind=='event' else ''
        if not isinstance(value,str) or (value and not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d',value)):
            raise ValueError('时间格式错误')
        result[key] = value
    if bool(result['start']) != bool(result['end']): raise ValueError('请同时填写开始和结束时间，或同时留空表示全天')
    if result['start'] and result['end']<=result['start']: raise ValueError('结束时间需晚于开始时间')
    if type(body.get('done',False)) is not bool: raise ValueError('完成状态错误')
    result['done'] = body.get('done',False) if kind=='todo' else False
    return result


class Planner:
    def __init__(self, store):
        self.store=store
        with store.connect() as db: db.executescript(SCHEMA)

    def export(self):
        with self.store.connect() as db:
            return [json.loads(r['payload']) for r in db.execute('SELECT payload FROM planner_items ORDER BY id')]

    def state(self):
        return {'items':[x for x in self.export() if not x.get('deleted')]}

    def save(self, body, delete=False):
        ident=body.get('id') or str(uuid.uuid4())
        if not isinstance(ident,str) or not 1<=len(ident)<=100: raise ValueError('项目编号错误')
        revision=body.get('revision',0)
        if type(revision) is not int or revision<0: raise ValueError('项目版本错误')
        with self.store.connect() as db:
            db.execute('BEGIN IMMEDIATE')
            row=db.execute('SELECT * FROM planner_items WHERE id=?',(ident,)).fetchone()
            old=json.loads(row['payload']) if row else None
            if (row and row['revision']!=revision) or (not row and revision!=0) or (old and old.get('deleted')):
                raise PlannerConflict('此项目已在其他页面更新。请刷新列表后重试，当前编辑内容尚未覆盖。')
            if delete and not old: raise ValueError('项目不存在')
            result=validate(old if delete else body)
            result.update(id=ident, revision=revision+1, deleted=delete,
                          createdAt=old['createdAt'] if old else now(), updatedAt=now())
            db.execute('INSERT OR REPLACE INTO planner_items VALUES(?,?,?)',(ident,result['revision'],dump(result)))
            return result

    def delete(self, body):
        return self.save(body, True)

    def import_records(self, items):
        if not isinstance(items,list) or len(items)>50000: raise ValueError('日程备份格式错误')
        checked=[]
        for item in items:
            value=validate(item)
            ident=item.get('id')
            if not isinstance(ident,str) or not 1<=len(ident)<=100: raise ValueError('日程备份编号错误')
            revision=item.get('revision',1)
            if type(revision) is not int or revision<1: raise ValueError('日程备份版本错误')
            value.update(id=ident,revision=revision,deleted=bool(item.get('deleted')),
                         createdAt=str(item.get('createdAt') or now()),updatedAt=str(item.get('updatedAt') or now()))
            checked.append(value)
        with self.store.connect() as db:
            db.executemany('INSERT OR IGNORE INTO planner_items VALUES(?,?,?)',[(v['id'],v['revision'],dump(v)) for v in checked])
