import {blankResumeState,initialResumeState} from '@/config/initialResumeData';
import {createResumeFromAIResult,toListHtml} from '@/app/app/dashboard/resumes/utils';
import {validateResume as validateAIResume} from '@/lib/resume-import-schema';
import type {ResumeData} from '@/types/resume';
import {hasContent,listKinds,materialKinds,replaceRows,resumeRows,showModule,type MaterialKind,type ReviewRow} from './resume-materials';
import {fromMarkdown,toMarkdown} from './resume-proof';
import {api} from './sync';

export type ImportCandidate = {resume:ResumeData; source?:string; needsSorting?:boolean; merged?:number; unreadPages?:number[]};
export type ImportOutcome = {
  resumeCreated:boolean; added:number; updated:number; reused:number; skipped:number; merged:number;
  materialIds:string[]; kind?:MaterialKind; document?:{id:string;revision:number};
};
export const pendingSection = 'custom-pending-import';
const extraSections = [
  {id:'selfEvaluation',title:'个人简介'},
  {id:'publications',title:'论文发表'},
  {id:'certificates',title:'证书荣誉'},
];
export const defaultSections = ()=>[
  ...structuredClone(initialResumeState.menuSections),
  ...extraSections.map((section,index)=>({...section,enabled:false,order:5+index,icon:''})),
];

function normalize(raw:Partial<ResumeData>,title:string): ResumeData {
  const base = structuredClone(blankResumeState);
  const data = {...base,...raw,id:crypto.randomUUID(),title:raw.title || title,
    createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),
    basic:{...base.basic,...raw.basic},globalSettings:{...base.globalSettings,...raw.globalSettings},
    menuSections:raw.menuSections ?? defaultSections(),
  } as ResumeData;
  data.basic.photoConfig = {...base.basic.photoConfig,...data.basic.photoConfig};
  data.basic.fieldOrder ??= base.basic.fieldOrder;
  data.basic.customFields = Array.isArray(data.basic.customFields) ? data.basic.customFields : [];
  for (const key of ['education','experience','projects','publications','certificates'] as const)
    if (!Array.isArray(data[key])) data[key] = [];
  data.customData ??= {};
  data.basic.githubKey = '';
  data.basic.githubContributionsVisible = false;
  return data;
}

const fileTitle = (file:File)=>file.name.replace(/\.[^.]+$/,'').slice(0,300) || '导入的简历';
export const checkResume = async (data:ResumeData): Promise<ResumeData> => (await api('/validate',{data})).data;

export function importRowKey(kind:MaterialKind,row:ReviewRow) {
  return JSON.stringify([kind,...Object.keys(materialKinds[kind].fields).map(field=>
    (row.content[field] ?? '').normalize('NFC').trim())]);
}

function mergeIdenticalRows(resume:ResumeData):ImportCandidate {
  let merged = 0;
  for (const kind of listKinds) {
    const seen = new Set<string>();
    const rows = resumeRows(resume,kind).filter(row=>{
      if (!hasContent(row.content,kind)) return true;
      const key = JSON.stringify([importRowKey(kind,row),row.visible ?? true]);
      if (seen.has(key)) {merged++;return false;}
      seen.add(key);
      return true;
    });
    resume = {...resume,...replaceRows(resume,kind,rows)};
  }
  return {resume,merged};
}

export async function importJson(file:File): Promise<ImportCandidate> {
  if (file.size > 20_000_000) throw new Error('导入文件需小于 20 MB。');
  const value = JSON.parse(await file.text());
  const raw = value?.basic ? value : value?.data?.basic ? value.data : null;
  if (!raw) throw new Error('请选择 Miora 或 Magic Resume 简历 JSON。完整备份请在「数据备份」中恢复。');
  return mergeIdenticalRows(await checkResume(normalize(raw,fileTitle(file))));
}

export function pendingText(resume:ResumeData) {
  return (resume.customData[pendingSection] ?? []).map(item=>toMarkdown(item.description)).join('\n\n');
}

export function withPending(resume:ResumeData,description:string): ResumeData {
  const customData = {...resume.customData};
  let menuSections = resume.menuSections;
  if (description) {
    const prior = customData[pendingSection]?.[0];
    customData[pendingSection] = [{id:prior?.id ?? crypto.randomUUID(),title:'',subtitle:'',
      dateRange:'',description,visible:true}];
    if (!menuSections.some(section=>section.id === pendingSection)) menuSections = [...menuSections,{
      id:pendingSection,title:'待整理',enabled:false,icon:'',order:Math.max(-1,...menuSections.map(section=>section.order))+1,
    }];
  } else {
    delete customData[pendingSection];
    menuSections = menuSections.filter(section=>section.id !== pendingSection);
  }
  return {...resume,customData,menuSections};
}

export async function importTextOnly(file:File,source:string,unreadPages:number[]=[]): Promise<ImportCandidate> {
  const resume = withPending(normalize({},fileTitle(file)),fromMarkdown(source));
  return {resume:await checkResume(resume),source,needsSorting:true,unreadPages};
}

export async function importRecognized(file:File,result:unknown,source?:string): Promise<ImportCandidate> {
  let extracted;
  try {extracted = validateAIResume(result).resume;}
  catch {throw new Error('模型未返回可用的简历字段。可更换模型重试，或保留原文后手动整理。');}
  const data = createResumeFromAIResult(extracted,fileTitle(file));
  let resume = normalize({...data,title:data.title.slice(0,300),certificates:[],
    selfEvaluationContent:toListHtml(extracted.selfEvaluation),menuSections:defaultSections(),
  },fileTitle(file));
  for (const kind of Object.keys(materialKinds) as MaterialKind[]) {
    if (resumeRows(resume,kind).some(row=>hasContent(row.content,kind))) resume.menuSections = showModule(resume.menuSections,kind);
  }
  resume = withPending(resume,toListHtml(extracted.unclassified));
  const candidate = mergeIdenticalRows(await checkResume(resume));
  const needsSorting = !Object.keys(materialKinds).some(kind=>resumeRows(candidate.resume,kind as MaterialKind)
    .some(row=>hasContent(row.content,kind as MaterialKind)));
  return {...candidate,source,needsSorting};
}
