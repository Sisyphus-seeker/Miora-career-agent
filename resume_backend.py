"""Versioned local resume documents compatible with Magic Resume's data format."""
import copy
import datetime as dt
from html import escape
from html.parser import HTMLParser
import json
import re
from urllib.parse import urlsplit

SCHEMA='''CREATE TABLE IF NOT EXISTS resume_documents(
 id TEXT PRIMARY KEY, revision INTEGER NOT NULL, mutation TEXT NOT NULL,
 deleted INTEGER NOT NULL DEFAULT 0, payload TEXT NOT NULL, updated_at TEXT NOT NULL);'''
MAX_BYTES=12_000_000

class ResumeConflict(Exception): pass

def now(): return dt.datetime.now(dt.timezone.utc).isoformat(timespec='microseconds')
def dump(v): return json.dumps(v,ensure_ascii=False,separators=(',',':'))
def ident(value):
    if not isinstance(value,str) or not re.fullmatch(r'[A-Za-z0-9_.-]{1,100}',value): raise ValueError('简历编号格式错误')
    return value

def link(value):
    value=str(value).strip()
    if re.search(r'[\x00-\x20]',value): return ''
    parsed=urlsplit(value)
    return value if parsed.scheme.lower() in ('https','http','mailto','tel') and not parsed.username and not parsed.password else ''

class RichHTML(HTMLParser):
    tags={'p','div','span','strong','b','em','i','u','s','del','br','ul','ol','li','a','h1','h2','h3','h4','blockquote','code','pre','sub','sup','hr'}
    blocked={'script','style','iframe','object','embed','svg','math','template'}
    def __init__(self): super().__init__(convert_charrefs=True);self.out=[];self.skip=[]
    def handle_starttag(self,tag,attrs):
        if self.skip:
            if tag not in ('br','img','hr','input','meta','link','embed'):self.skip.append(tag)
            return
        if tag in self.blocked:self.skip.append(tag);return
        if tag not in self.tags:return
        clean=[]
        for key,value in attrs:
            if value is None:continue
            if tag=='a' and key=='href' and link(value):clean.append(('href',link(value)))
            if key=='style':
                styles=[]
                for part in value.split(';'):
                    prop,_,val=part.partition(':');prop=prop.strip().lower();val=val.strip()
                    if (prop in ('color','background-color') and re.fullmatch(r'#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla)\([\d\s.,%/]+\)|[a-zA-Z]{1,20}',val) or
                        prop=='text-align' and val in ('left','right','center','justify') or
                        prop=='font-size' and re.fullmatch(r'(?:[1-9]\d?(?:\.\d+)?)?(?:px|pt|em|rem)',val) or
                        prop=='font-weight' and re.fullmatch(r'[1-9]00|bold|normal',val)):
                        styles.append(prop+':'+val)
                if styles:clean.append(('style',';'.join(styles)))
            if key in ('start','value') and tag in ('ol','li') and re.fullmatch(r'\d{1,4}',value):clean.append((key,value))
        if tag=='a':clean.extend([('target','_blank'),('rel','noopener noreferrer')])
        self.out.append('<'+tag+''.join(' '+k+'="'+escape(v,quote=True)+'"' for k,v in clean)+'>')
    def handle_endtag(self,tag):
        if self.skip:
            if tag in self.skip:
                while self.skip:
                    if self.skip.pop()==tag:break
            return
        if tag in self.tags and tag not in ('br','hr'):self.out.append('</'+tag+'>')
    def handle_data(self,data):
        if not self.skip:self.out.append(escape(data,quote=False))
    def handle_startendtag(self,tag,attrs):
        self.handle_starttag(tag,attrs)
        if tag not in ('br','hr','img'):self.handle_endtag(tag)

def html(value):
    parser=RichHTML();parser.feed(value);parser.close();return ''.join(parser.out)

RICH={'description','details','skillContent','selfEvaluationContent'}
def validate(raw):
    if not isinstance(raw,dict):raise ValueError('简历内容需为 JSON 对象')
    if len(dump(raw).encode('utf-8'))>MAX_BYTES:raise ValueError('单份简历不能超过 12 MB')
    data=copy.deepcopy(raw);ident(data.get('id'))
    if 'templateExamples' in data and type(data['templateExamples']) is not bool:raise ValueError('模板示例设置格式错误')
    if not isinstance(data.get('basic'),dict):raise ValueError('缺少简历基本信息')
    if not isinstance(data.get('title'),str) or not 1<=len(data['title'].strip())<=300:raise ValueError('请填写简历名称，最多 300 字')
    data['title']=data['title'].strip()
    for key in ('education','experience','projects','certificates','menuSections'):
        if not isinstance(data.get(key,[]),list) or len(data.get(key,[]))>100:raise ValueError('简历模块格式错误或项目过多')
        data.setdefault(key,[])
        if any(not isinstance(x,dict) for x in data[key]):raise ValueError('简历条目需为对象')
    if not isinstance(data.get('customData',{}),dict) or not isinstance(data.get('globalSettings',{}),dict):raise ValueError('自定义内容或排版格式错误')
    def string_fields(item,keys):
        for k in keys:
            if k in item and not isinstance(item[k],str):raise ValueError('简历文字字段格式错误：'+k)
    basic=data['basic']
    string_fields(data.get('globalSettings',{}),('fontFamily','themeColor','dateFormat'))
    string_fields(basic,('name','title','email','phone','location','birthDate','employementStatus','photo','githubKey','githubUseName'))
    for key in ('fieldOrder','customFields'):
        if key in basic and (not isinstance(basic[key],list) or len(basic[key])>100):raise ValueError('基本信息字段列表错误')
        for item in basic.get(key,[]):
            if not isinstance(item,dict):raise ValueError('基本信息字段格式错误')
            string_fields(item,('id','key','label','value','icon','type'))
    if 'icons' in basic and (not isinstance(basic['icons'],dict) or any(not isinstance(v,str) for v in basic['icons'].values())):raise ValueError('基本信息图标格式错误')
    schemas={'education':('id','school','major','degree','startDate','endDate','gpa','description'),
             'experience':('id','company','position','date','details'),
             'projects':('id','name','role','date','description','link','linkLabel'),
             'publications':('id','title','authors','highlightedAuthor','venue','date','status','link','description'),
             'certificates':('id','url'),'menuSections':('id','title','icon')}
    for key,fields in schemas.items():
        if key=='publications' and (not isinstance(data.get(key,[]),list) or len(data.get(key,[]))>100):raise ValueError('论文列表错误')
        for item in data.get(key,[]):
            if not isinstance(item,dict):raise ValueError('简历条目格式错误')
            string_fields(item,fields)
            for flag in ('visible','enabled'):
                if flag in item and type(item[flag]) is not bool:raise ValueError('模块显示状态错误')
            if key=='menuSections' and (not item.get('id') or not isinstance(item.get('order'),int)):raise ValueError('模块顺序格式错误')
    for values in data.get('customData',{}).values():
        if not isinstance(values,list) or len(values)>100 or any(not isinstance(x,dict) for x in values):raise ValueError('自定义模块格式错误')
        for item in values:string_fields(item,('id','title','subtitle','dateRange','description'))
    if 'photoConfig' in basic and not isinstance(basic['photoConfig'],dict):raise ValueError('头像配置格式错误')
    count=[0]
    def clean(value,key='',depth=0):
        count[0]+=1
        if depth>16 or count[0]>30000:raise ValueError('简历内容层级或项目过多')
        if isinstance(value,dict):
            result={}
            for k,v in value.items():
                if k in ('__proto__','prototype','constructor'):continue
                if not isinstance(k,str) or len(k)>200:raise ValueError('简历字段错误')
                result[k]=clean(v,k,depth+1)
            return result
        if isinstance(value,list):
            if len(value)>500:raise ValueError('简历条目过多')
            return [clean(v,key,depth+1) for v in value]
        if isinstance(value,str):
            if key=='githubKey':return ''
            if key in ('photo','url'):
                if value in ('','/avatar.png','/resume-editor/avatar.png'):return value.replace('/avatar.png','/resume-editor/avatar.png') if value=='/avatar.png' else value
                if re.fullmatch(r'data:image/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+',value):return value
                # No remote image fetches or active SVG in document previews.
                return ''
            if len(value)>200000:raise ValueError('单段简历文字过长')
            if key in RICH:return html(value)
            if key in ('link','href'):return link(value)
            return value
        if value is None or type(value) in (bool,int,float):return value
        raise ValueError('不支持的简历字段')
    data=clean(data)
    if 'materialReferences' in data:
        refs = data['materialReferences']
        if not isinstance(refs, list) or len(refs) > 500:
            raise ValueError('简历素材来源记录格式错误')
        source_fields = {key: set(fields) - {'id'} for key, fields in schemas.items()
                         if key in ('education', 'experience', 'projects', 'publications')}
        source_fields.update(basic={'name', 'title', 'email', 'phone', 'location', 'birthDate', 'employementStatus'},
                             skills={'skillContent'}, selfEvaluation={'selfEvaluationContent'})
        for ref in refs:
            if not isinstance(ref, dict) or set(ref) != {'materialId', 'materialRevision', 'kind', 'targetId', 'content'}:
                raise ValueError('简历素材来源记录格式错误')
            ident(ref['materialId'])
            kind, target, content = ref['kind'], ref['targetId'], ref['content']
            if (type(ref['materialRevision']) is not int or ref['materialRevision'] < 1
                    or not isinstance(kind, str) or kind not in source_fields
                    or not isinstance(target, str) or not 1 <= len(target) <= 200
                    or kind in ('basic', 'skills', 'selfEvaluation') and target != kind
                    or not isinstance(content, dict) or not content or not set(content) <= source_fields[kind]
                    or any(not isinstance(value, str) for value in content.values())):
                raise ValueError('简历素材来源记录格式错误')
    data.setdefault('customData',{});data.setdefault('globalSettings',{})
    data.setdefault('skillContent','');data.setdefault('selfEvaluationContent','')
    string_fields(data,('skillContent','selfEvaluationContent','activeSection','createdAt','updatedAt'))
    data['basic']['githubKey']=''
    data['basic']['githubContributionsVisible']=False
    # Bound values consumed directly as CSS dimensions.
    ranges={'baseFontSize':(8,30),'pagePadding':(0,100),'paragraphSpacing':(0,60),'lineHeight':(1,3),'sectionSpacing':(0,80),'headerSize':(12,60),'subheaderSize':(10,40)}
    for key,(low,high) in ranges.items():
        value=data['globalSettings'].get(key)
        if value is not None and (type(value) not in (int,float) or not low<=value<=high):raise ValueError('排版数值超出范围：'+key)
    return data

class Resumes:
    def __init__(self,store):
        self.store=store
        with store.connect() as db:db.executescript(SCHEMA)
    @staticmethod
    def record(row):
        return dict(id=row['id'],revision=row['revision'],mutationId=row['mutation'],deleted=bool(row['deleted']),data=json.loads(row['payload']),updatedAt=row['updated_at'])
    def get(self, key, db):
        row = db.execute('SELECT * FROM resume_documents WHERE id=?', (ident(key),)).fetchone()
        return self.record(row) if row else None

    def export(self):
        with self.store.connect() as db:return [self.record(r) for r in db.execute('SELECT * FROM resume_documents ORDER BY updated_at,id')]
    def state(self):return {'documents':self.export()}
    def save(self, body, db=None):
        key=ident(body.get('id'));revision=body.get('revision');token=body.get('mutationId')
        if type(revision) is not int or revision<0:raise ValueError('缺少简历版本')
        if not isinstance(token,str) or not 1<=len(token)<=100:raise ValueError('缺少保存标识')
        deleted=body.get('deleted',False)
        if type(deleted) is not bool:raise ValueError('删除状态错误')
        data=None if deleted else validate(body.get('data'))
        if data and data['id']!=key:raise ValueError('简历编号不一致')
        if db is None:
            with self.store.connect() as connection:
                connection.execute('BEGIN IMMEDIATE')
                return self._write(connection, body, key, revision, token, deleted, data)
        return self._write(db, body, key, revision, token, deleted, data)

    def _write(self, db, body, key, revision, token, deleted, data):
        old=db.execute('SELECT * FROM resume_documents WHERE id=?',(key,)).fetchone()
        if old and old['mutation']==token:
            if bool(old['deleted']) != deleted or not deleted and json.loads(old['payload']) != data:
                raise ResumeConflict('同一保存标识对应的内容不一致，请重新读取并保存。')
            return self.record(old)
        follows=old and body.get('parentMutationId')==old['mutation'] and revision+1==old['revision']
        if (old and old['revision']!=revision and not follows) or (not old and revision!=0) or (old and old['deleted']):
            raise ResumeConflict('这份简历已在其他页面更新。当前内容已本机暂存，请先导出当前简历，再重新读取数据库版本。')
        if deleted and not old:raise ValueError('简历不存在')
        stamp=now()
        db.execute('INSERT OR REPLACE INTO resume_documents VALUES(?,?,?,?,?,?)',(key,revision+1 if not old else old['revision']+1,token,int(deleted),old['payload'] if deleted else dump(data),stamp))
        return self.record(db.execute('SELECT * FROM resume_documents WHERE id=?',(key,)).fetchone())
    def import_records(self,records):
        if not isinstance(records,list) or len(records)>2000:raise ValueError('简历备份格式错误')
        checked=[]
        for record in records:
            if not isinstance(record,dict):raise ValueError('简历备份条目错误')
            data=validate(record.get('data'));key=ident(record.get('id'))
            if data['id']!=key:raise ValueError('简历备份编号不一致')
            revision=record.get('revision',1)
            if type(revision) is not int or revision<1:raise ValueError('简历备份版本错误')
            checked.append((key,revision,str(record.get('mutationId','backup'))[:100],int(bool(record.get('deleted'))),dump(data),str(record.get('updatedAt') or now())))
        with self.store.connect() as db:db.executemany('INSERT OR IGNORE INTO resume_documents VALUES(?,?,?,?,?,?)',checked)
