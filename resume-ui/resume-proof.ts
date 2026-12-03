import type {ResumeData} from '@/types/resume';
import Turndown from 'turndown';
import {createMarkdownExit} from 'markdown-exit';

type TextRecord = Record<string,unknown>;
type Target = (resume:ResumeData)=>TextRecord | undefined;
export type ProofIssue = {id:string; original:string; replacement:string; reason:string};
export type ProofField = {
  id:string; label:string; section:string; original:string; text:string; rich:boolean;
  target:Target; key:string;
};
const markdown = createMarkdownExit({html:false});
const turndown = new Turndown();
turndown.remove(['img','script','style']);

function fragment(html:string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  return template;
}
export function toMarkdown(html:string) {
  return turndown.turndown(html).trim();
}
export function fromMarkdown(text:string) {
  const result = fragment(markdown.render(text));
  result.content.querySelectorAll('img').forEach(image=>image.remove());
  return result.innerHTML;
}

export function proofFields(resume:ResumeData) {
  const fields: ProofField[] = [];
  const enabled = new Map(resume.menuSections.filter(section=>section.enabled).map(section=>[section.id,section.title]));
  const add = (section:string, label:string, target:Target, key:string, rich:boolean) => {
    if (!enabled.has(section)) return;
    const original = target(resume)?.[key];
    if (typeof original !== 'string') return;
    const text = rich ? toMarkdown(original) : original.trim();
    if (!text) return;
    fields.push({id:'f' + fields.length,label:enabled.get(section) + ' · ' + label,section,original,text,rich,target,key});
  };
  // Contact details, account identifiers, photos and hidden entries are excluded.
  add('basic','职位', doc=>doc.basic as unknown as TextRecord,'title',false);
  add('skills','技能正文',doc=>doc as unknown as TextRecord,'skillContent',true);
  add('selfEvaluation','个人简介正文',doc=>doc as unknown as TextRecord,'selfEvaluationContent',true);
  const groups = [
    {id:'education',keys:[['school','学校'],['major','专业'],['degree','学位'],['description','描述',true]]},
    {id:'experience',keys:[['company','公司'],['position','职位'],['details','描述',true]]},
    {id:'projects',keys:[['name','项目名称'],['role','角色'],['description','描述',true]]},
    {id:'publications',keys:[['title','论文名'],['venue','发表渠道'],['description','描述',true]]}
  ] as const;
  for (const group of groups) {
    resume[group.id]?.forEach((item,index)=>{
      if (item.visible === false) return;
      const target: Target = doc=>doc[group.id]?.find(entry=>entry.id === item.id) as unknown as TextRecord;
      group.keys.forEach(([key,label,rich])=>add(group.id,(index+1)+' · '+label,target, key,!!rich));
    });
  }
  for (const [section,items] of Object.entries(resume.customData)) {
    items.forEach((item,index)=>{
      if (item.visible === false) return;
      const target: Target = doc=>doc.customData[section]?.find(entry=>entry.id === item.id) as unknown as TextRecord;
      [['title','标题',false],['subtitle','副标题',false],['description','描述',true]].forEach(([key,label,rich])=>
        add(section,(index+1)+' · '+label,target,String(key),!!rich));
    });
  }
  return fields;
}

export function changeProofField(doc:ResumeData,field:ProofField,currentValue:string,issue:ProofIssue) {
  if (!doc.menuSections.some(section=>section.id === field.section && section.enabled) || field.target(doc)?.visible === false) {
    throw new Error('该条目已隐藏或移除，请重新校对后再应用。');
  }
  if (field.target(doc)?.[field.key] !== currentValue) throw new Error('该字段已修改，请重新校对后再应用。');
  const start = currentValue.indexOf(issue.original);
  let replacement:string;
  if (field.rich) {
    const template = fragment(currentValue);
    const walker = document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT);
    let destination:Text|undefined;
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const offset = node.data.indexOf(issue.original);
      if (offset < 0) continue;
      if (destination || node.data.indexOf(issue.original,offset+1) >= 0) {
        throw new Error('这段原文出现多次，请在编辑区手动修正。');
      }
      destination = node;
    }
    if (!destination) throw new Error('建议涉及多段格式，请在编辑区手动修正。');
    destination.data = destination.data.replace(issue.original,()=>issue.replacement);
    replacement = template.innerHTML;
  } else {
    if (start < 0 || currentValue.indexOf(issue.original,start+1) >= 0) {
      throw new Error('找不到唯一原文，请在编辑区手动修正。');
    }
    replacement = currentValue.replace(issue.original,()=>issue.replacement);
  }
  const next = structuredClone(doc);
  field.target(next)![field.key] = replacement;
  return {next,replacement};
}
