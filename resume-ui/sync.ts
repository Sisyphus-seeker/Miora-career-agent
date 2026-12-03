import {useResumeStore} from '@/store/useResumeStore';
export const store=useResumeStore;
type Record={id:string;revision:number;mutationId:string;deleted:boolean;data:any};
type Change={id:string;revision:number;mutationId:string;parentMutationId?:string;deleted?:boolean;data?:any};
const PREFIX='miora-resume-pending:';
export async function api(path:string,body?:any){
 const response=await fetch('/api/resumes'+path,{method:body===undefined?'GET':path==='/document'?'PUT':'POST',headers:{'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
 const data=await response.json();if(!response.ok){const e:any=new Error(data.error||'简历保存失败');e.status=response.status;throw e;}return data;
}
export class ResumeSync {
 meta=new Map<string,Record>();queue=new Map<string,Change>();flight=new Map<string,Promise<void>>();sent=new Map<string,Change>();conflicts=new Set<string>();
 errors=new Map<string,string>();timers=new Map<string,ReturnType<typeof setTimeout>>();paused=false;started=false;onChange=()=>{};
 private cache(change:Change){try{localStorage.setItem(PREFIX+change.id,JSON.stringify(change));}catch{this.errors.set(change.id,'浏览器暂存空间不足，请等写入完成后再关闭窗口。');}}
 private hydrate(documents:Record[]){
  const resumes:any={};this.meta.clear();
  for(const doc of documents){this.meta.set(doc.id,doc);if(!doc.deleted)resumes[doc.id]=doc.data;}
  const active=store.getState().activeResumeId;
  this.paused=true;store.setState({resumes,activeResumeId:active&&resumes[active]?active:null,activeResume:active&&resumes[active]?resumes[active]:null,history:{},future:{}});this.paused=false;
 }
 async start(){
  const {documents}=await api('');this.hydrate(documents);
  const recovered:Change[]=[];
  for(let i=0;i<localStorage.length;i++){
   const key=localStorage.key(i);if(!key?.startsWith(PREFIX))continue;
   try{const c=JSON.parse(localStorage.getItem(key)||'null');if(c?.id&&typeof c.revision==='number')recovered.push(c);}catch{}
  }
  for(const c of recovered){
   const saved=this.meta.get(c.id);
   if(saved?.mutationId===c.mutationId){localStorage.removeItem(PREFIX+c.id);continue;}
   if(!c.deleted){const checked=await api('/validate',{data:c.data});c.data=checked.data;this.paused=true;const current=store.getState();const resumes={...current.resumes,[c.id]:c.data};store.setState({resumes,...(current.activeResumeId===c.id?{activeResume:c.data}:{})});this.paused=false;}
   this.queue.set(c.id,c);
   const follows=saved&&c.parentMutationId===saved.mutationId&&c.revision+1===saved.revision;
   if(saved?.deleted||(saved?.revision||0)!==c.revision&&!follows){this.conflicts.add(c.id);this.errors.set(c.id,'暂存简历与数据库版本冲突。请先导出暂存内容，再重新读取。');}
  }
  store.subscribe((state,previous)=>{
   if(this.paused)return;
   for(const [id,data] of Object.entries(state.resumes)){
    if(data===previous.resumes[id])continue;
    const old=this.meta.get(id);const inflight=this.sent.get(id);
    const change:Change={id,data,revision:old?.revision||0,mutationId:crypto.randomUUID()};
    if(inflight)change.parentMutationId=inflight.mutationId;
    this.queue.set(id,change);this.cache(change);this.schedule(id,350);
   }
   this.onChange();
  });
  this.started=true;for(const c of this.queue.values())this.schedule(c.id,0);this.onChange();
  window.addEventListener('focus',()=>this.refresh().catch(()=>{}));
  window.addEventListener('pagehide',()=>this.closeSave());
  window.addEventListener('message',e=>{if(e.origin===location.origin&&e.data?.type==='miora-resume-refresh')this.refresh().catch(()=>{});});
 }
 private schedule(id:string,delay:number){clearTimeout(this.timers.get(id));this.timers.set(id,setTimeout(()=>{this.flush(id).catch(()=>{});},delay));}
 async flush(id:string):Promise<void>{
  if(this.conflicts.has(id))throw new Error(this.errors.get(id));
  if(this.flight.has(id)){await this.flight.get(id);if(this.queue.has(id))return this.flush(id);return;}
  const change=this.queue.get(id);if(!change)return;
  this.sent.set(id,change);
  clearTimeout(this.timers.get(id));
  const task=(async()=>{
   try{
    const saved:Record=await api('/document',change);this.meta.set(id,saved);this.errors.delete(id);
    if(this.queue.get(id)===change){this.queue.delete(id);localStorage.removeItem(PREFIX+id);}
    else {const latest=this.queue.get(id)!;latest.revision=saved.revision;delete latest.parentMutationId;this.cache(latest);}
   }catch(e:any){this.errors.set(id,e.message);if(e.status===409)this.conflicts.add(id);else this.schedule(id,3000);throw e;}
   finally{this.flight.delete(id);this.sent.delete(id);this.onChange();}
  })();
  this.flight.set(id,task);await task;if(this.queue.has(id))return this.flush(id);
 }
 async flushAll(){await Promise.all([...this.queue.keys()].map(id=>this.flush(id)));}
 acceptImport(record:Record){
  this.meta.set(record.id,record);
  this.paused=true;
  try {store.getState().addResume(record.data);}
  finally {this.paused=false;}
  this.onChange();
 }
 async delete(id:string){
  await this.flush(id);const record=this.meta.get(id);if(!record)return;
  const result=await api('/document',{id,revision:record.revision,mutationId:crypto.randomUUID(),deleted:true});this.meta.set(id,result);
  this.paused=true;store.getState().deleteResume(store.getState().resumes[id]);this.paused=false;this.onChange();
 }
 async refresh(){if(this.queue.size||this.flight.size)return;const before=store.getState().resumes;const {documents}=await api('');if(this.queue.size||this.flight.size||store.getState().resumes!==before)return;this.hydrate(documents);this.onChange();}
 async reload(){
  if(this.queue.size&&!confirm('当前暂存内容不会写入数据库。请确认已经导出，再重新读取。'))return;
  for(const id of this.queue.keys())localStorage.removeItem(PREFIX+id);
  this.queue.clear();this.conflicts.clear();this.errors.clear();await this.refresh();
 }
 private closeSave(){
  for(const change of this.queue.values()){
   if(this.conflicts.has(change.id))continue;
   const json=JSON.stringify(change);if(new Blob([json]).size>60000)continue;
   fetch('/api/resumes/document',{method:'PUT',headers:{'Content-Type':'application/json'},body:json,keepalive:true}).catch(()=>{});
  }
 }
}
export const sync=new ResumeSync();
