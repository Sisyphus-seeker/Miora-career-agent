import type {MenuSection, ResumeData, ResumeMaterialReference} from '@/types/resume';
import {toMarkdown} from './resume-proof';
import {api} from './sync';

export const materialKinds = {
  basic: {title:'基本信息', fields:{
    name:'姓名', title:'求职意向', email:'邮箱', phone:'电话', location:'所在地',
    birthDate:'出生日期', employementStatus:'求职状态',
  }},
  education: {title:'教育经历', fields:{
    school:'学校', major:'专业', degree:'学历', startDate:'开始时间', endDate:'结束时间',
    gpa:'GPA', description:'教育描述',
  }},
  experience: {title:'工作经历', fields:{
    company:'公司', position:'职位', date:'工作时间', details:'工作描述',
  }},
  projects: {title:'项目经历', fields:{
    name:'项目名称', role:'项目角色', date:'项目时间', description:'项目描述', link:'项目链接', linkLabel:'链接名称',
  }},
  skills: {title:'专业技能', fields:{skillContent:'技能内容'}},
  selfEvaluation: {title:'个人简介', fields:{selfEvaluationContent:'简介内容'}},
  publications: {title:'论文发表', fields:{
    title:'论文标题', authors:'作者', highlightedAuthor:'本人署名', venue:'期刊或会议',
    date:'发表时间', status:'发表状态', link:'论文链接', description:'论文描述',
  }},
} as const;

export type MaterialKind = keyof typeof materialKinds;
export type Content = Record<string,string>;
export type MaterialSource = {resumeId:string; rowId:string; fingerprint:string};
export type Material = {
  id:string;
  kind:MaterialKind;
  content:Content;
  label:string;
  note:string;
  revision:number;
  deleted?:boolean;
  sources?:MaterialSource[];
};
export type ReviewRow = {id:string; content:Content; visible?:boolean};
export const kinds = Object.keys(materialKinds) as MaterialKind[];
export const listKinds = ['education','experience','projects','publications'] as const;
const richFields = new Set(['description','details','skillContent','selfEvaluationContent']);
export const proseFields = {skills:'skillContent',selfEvaluation:'selfEvaluationContent'} as const;
const identityFields: Partial<Record<MaterialKind,string[]>> = {
  education:['school','major','degree'], experience:['company','position'],
  projects:['name'], publications:['title'],
};
export function isMaterialKind(value:string): value is MaterialKind {
  return Object.hasOwn(materialKinds,value);
}
export function isRichField(kind:MaterialKind,field:string) {
  return kind !== 'publications' && richFields.has(field);
}
export function hasContent(content:Content,kind:MaterialKind) {
  return Object.entries(content).some(([field,value])=>(isRichField(kind,field) ? toMarkdown(value) : value).trim());
}
export function materialTitle(kind:MaterialKind,content:Content) {
  const keys = kind === 'basic' ? ['name'] : identityFields[kind] ?? [];
  return keys.map(key=>content[key]?.trim()).filter(Boolean).join(' · ') || materialKinds[kind].title;
}
function plainText(html:string) {
  const fragment = document.createElement('template');
  fragment.innerHTML = html;
  fragment.content.querySelectorAll('p,div,li,br').forEach(block=>block.after(' '));
  return (fragment.content.textContent ?? '').replace(/\s+/g,' ').trim();
}
export function materialPreview(kind:MaterialKind,content:Content,exclude:string[]=[]) {
  return Object.entries(content)
    .filter(([field,value])=>value && !identityFields[kind]?.includes(field) && !exclude.includes(field))
    .map(([field,value])=>isRichField(kind,field) ? plainText(value) : value)
    .filter(Boolean).join(' · ');
}
export function materialFrom(kind:MaterialKind,content:Content): Material {
  return {id:kind === 'basic' ? 'basic' : crypto.randomUUID(),kind,content,label:'',note:'',revision:0};
}
export function fetchMaterials(): Promise<Material[]> {
  return api('/materials').then(result=>result.materials);
}
export function saveMaterial(material:Material): Promise<Material> {
  return api('/materials',{material});
}

export function resumeRows(doc:ResumeData,kind:MaterialKind): ReviewRow[] {
  const pick = (source:object): Content => Object.fromEntries(
    Object.keys(materialKinds[kind].fields).map(field=>[field,typeof source[field as keyof typeof source] === 'string' ? source[field as keyof typeof source] : '']),
  );
  if (kind === 'basic') return [{id:kind,content:pick(doc.basic)}];
  if (kind === 'skills' || kind === 'selfEvaluation') return [{id:kind,content:pick(doc)}];
  return (doc[kind] ?? []).map(row=>({id:row.id,content:pick(row),visible:row.visible}));
}

export function showModule(menu:MenuSection[],kind:MaterialKind) {
  if (menu.some(item=>item.id === kind)) return menu.map(item=>item.id === kind ? {...item,enabled:true} : item);
  return [...menu,{id:kind,title:materialKinds[kind].title,enabled:true,icon:'',order:Math.max(-1,...menu.map(item=>item.order))+1}];
}

export function replaceRows(doc:ResumeData,kind:MaterialKind,rows:ReviewRow[]): Partial<ResumeData> {
  if (kind === 'basic') return {basic:{...doc.basic,...rows[0]?.content}};
  if (kind === 'skills' || kind === 'selfEvaluation') {
    const field = proseFields[kind];
    return {[field]:rows[0]?.content[field] ?? ''};
  }
  return {[kind]:rows.map(({id,content,visible})=>({
    ...doc[kind]?.find(row=>row.id === id),...content,id,visible:visible ?? true,
  }))};
}

export function materialPatch(doc:ResumeData,kind:MaterialKind,materials:Material[]): Partial<ResumeData> {
  if (!materials.length) return {};
  if (materials.some(item=>item.kind !== kind || item.deleted || item.revision < 1)) {
    throw new Error('素材状态已变化，请重新读取素材库后再选择。');
  }
  const menuSections = showModule(doc.menuSections,kind);
  const singleton = kind === 'basic' || kind === 'skills' || kind === 'selfEvaluation';
  const rows = materials.map(item=>({id:singleton ? kind : crypto.randomUUID(),content:item.content,visible:true}));
  const additions:ResumeMaterialReference[] = materials.map((item,index)=>({
    materialId:item.id,materialRevision:item.revision,kind,targetId:rows[index].id,
    content:Object.fromEntries(Object.keys(materialKinds[kind].fields).flatMap(field=>
      item.content[field]?.trim() ? [[field,item.content[field]]] : [])),
  }));
  // Replaced singleton fields no longer belong to earlier material applications.
  const replaced = new Set(kind === 'skills' || !singleton ? [] : additions.flatMap(ref=>Object.keys(ref.content)));
  const retained = (doc.materialReferences ?? []).flatMap(ref=>{
    const content = ref.kind === kind && ref.targetId === kind
      ? Object.fromEntries(Object.entries(ref.content).filter(([field])=>!replaced.has(field))) : ref.content;
    return Object.keys(content).length ? [{...ref,content}] : [];
  });
  const materialReferences = [...retained,...additions].filter((ref,index,all)=>all.findIndex(other=>
    other.materialId === ref.materialId && other.materialRevision === ref.materialRevision &&
    other.kind === ref.kind && other.targetId === ref.targetId &&
    JSON.stringify(other.content) === JSON.stringify(ref.content)) === index);
  if (kind === 'basic') {
    const incoming = Object.fromEntries(Object.entries(rows[0].content).filter(([,value])=>value.trim()));
    return {menuSections,materialReferences,basic:{...doc.basic,...incoming}};
  }
  if (kind === 'skills' || kind === 'selfEvaluation') {
    const field = proseFields[kind];
    const groups = rows.map(row=>row.content[field]);
    if (kind === 'skills') groups.unshift(doc[field]);
    return {menuSections,materialReferences,[field]:groups.filter(Boolean).join('\n')};
  }
  return {menuSections,materialReferences,...replaceRows(doc,kind,[...resumeRows(doc,kind),...rows])};
}

export function activeMaterialReferences(doc:ResumeData,kind:MaterialKind) {
  const targets = new Set(resumeRows(doc,kind).map(row=>row.id));
  return (doc.materialReferences ?? []).filter(ref=>ref.kind === kind && targets.has(ref.targetId));
}

export function checkMaterialSelection(chosen:Material[],current:Material[]) {
  for (const item of chosen) {
    const latest = current.find(candidate=>candidate.id === item.id && !candidate.deleted);
    if (!latest || latest.kind !== item.kind || latest.revision !== item.revision || !sameContent(item,latest)) {
      throw new Error('选中的素材已更新或删除，请重新读取素材并再次选择。');
    }
  }
}

function normalized(value:string) {
  return value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
}
type MaterialContent = Pick<Material,'kind'|'content'>;

export function materialContentKey({kind,content}:MaterialContent) {
  return JSON.stringify(Object.keys(materialKinds[kind].fields).map(field=>{
    const value = content[field] ?? '';
    return normalized(isRichField(kind,field) ? toMarkdown(value) : value);
  }));
}

export function sameContent(left:MaterialContent,right:MaterialContent) {
  return left.kind === right.kind && materialContentKey(left) === materialContentKey(right);
}

export async function materialSourceFingerprint(key:string) {
  const digest = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(key));
  return Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export function materialMatches(draft:Material,items:Material[]) {
  return items.filter(item=>{
    if (item.kind !== draft.kind) return false;
    if (item.kind === 'basic' || sameContent(draft,item)) return true;
    const key = identityFields[item.kind]?.[0];
    return Boolean(key && normalized(draft.content[key] ?? '') &&
      normalized(draft.content[key] ?? '') === normalized(item.content[key] ?? ''));
  });
}
