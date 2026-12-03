import {useEffect, useRef, useState} from 'react';
import {validateResumeResult,type ResumeTask} from './resume-result';

export type {ResumeTask} from './resume-result';
type Model = {id:string; name:string; model:string; keyConfigured:boolean};
type Run = {id:string; controller:AbortController};

export function useResumeModels(task: ResumeTask) {
  const [profiles,setProfiles] = useState<Model[]>([]);
  const [model,setModel] = useState('');
  const [error,setError] = useState('');
  const [loading,setLoading] = useState(true);
  const storageKey = 'miora-resume-model:' + task;
  useEffect(()=>{
    const controller = new AbortController();
    void fetch('/api/agent/settings',{signal:controller.signal}).then(async response=>{
      if (!response.ok) throw new Error('无法读取模型配置。');
      const data = await response.json();
      const available = (data.profiles as Model[]).filter(profile=>profile.keyConfigured);
      setProfiles(available);
      const remembered = localStorage.getItem(storageKey);
      setModel([remembered,data.activeProfileId,available[0]?.id].find(id=>available.some(profile=>profile.id === id)) ?? '');
    }).catch(error=>{if (!controller.signal.aborted) setError(error.message);})
      .finally(()=>{if (!controller.signal.aborted) setLoading(false);});
    return ()=>controller.abort();
  },[storageKey]);
  return {profiles,model,error,loading,select:(id:string)=>{
    setModel(id);
    try {localStorage.setItem(storageKey,id);} catch {}
  }};
}

function abort(run:Run) {
  run.controller.abort();
  void fetch('/api/agent/cancel',{
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({id:run.id}), keepalive:true,
  }).catch(()=>{});
}

export function useResumeTask() {
  const current = useRef<Run | null>(null);
  const mounted = useRef(true);
  const [running,setRunning] = useState(false);
  const [error,setError] = useState('');
  useEffect(()=>{
    mounted.current = true;
    return ()=>{
      mounted.current = false;
      if (current.current) abort(current.current);
    };
  },[]);

  async function run<T>(task:ResumeTask,profileId:string,prepare:(signal:AbortSignal)=>unknown | Promise<unknown>,onDelta?:(part:string)=>void) {
    if (current.current) return;
    const request = {id:'resume-' + crypto.randomUUID(),controller:new AbortController()};
    current.current = request;
    setRunning(true);
    setError('');
    let sent = false;
    try {
      const input = await prepare(request.controller.signal);
      request.controller.signal.throwIfAborted();
      sent = true;
      const response = await fetch('/api/resumes/assist',{
        method:'POST', headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:request.id,task,profileId,input}),signal:request.controller.signal,
      });
      if (!response.ok) throw new Error((await response.json()).error || '无法开始模型任务。');
      if (!response.body) throw new Error('模型未返回内容。');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let size = 0;
      let result: T | undefined;
      const consume = (line:string)=>{
        if (request.controller.signal.aborted || !mounted.current) return;
        if (!line.trim()) return;
        const event = JSON.parse(line);
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'delta') {
          if (typeof event.text !== 'string') throw new Error('模型返回了无效的文本片段。');
          onDelta?.(event.text);
        }
        if (event.type === 'result') {
          if (result !== undefined) throw new Error('模型返回了重复结果，请重新生成。');
          result = validateResumeResult(task,input,event.value) as T;
        }
      };
      try {
        while (true) {
          const {done,value} = await reader.read();
          request.controller.signal.throwIfAborted();
          if (done) break;
          size += value.byteLength;
          if (size > 12_000_000) throw new Error('模型响应过大，请缩小输入后重试。');
          buffer += decoder.decode(value,{stream:true});
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const line of lines) consume(line);
        }
        consume(buffer + decoder.decode());
      } finally {reader.releaseLock();}
      if (result === undefined) throw new Error('模型响应中断，未收到完整结果。');
      if (mounted.current && !request.controller.signal.aborted) return result;
    } catch (failure) {
      if (mounted.current && !request.controller.signal.aborted) {
        setError(failure instanceof Error ? failure.message : '模型任务暂时无法完成。');
      }
      if (sent && !request.controller.signal.aborted) abort(request);
    } finally {
      current.current = null;
      if (mounted.current) setRunning(false);
    }
  }

  return {running,error,setError,run,cancel:()=>{if (current.current) abort(current.current);}};
}

export async function openLocalPdf(file:File) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = (await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')).default;
  const task = pdfjs.getDocument({
    data:new Uint8Array(await file.arrayBuffer()),cMapUrl:'/resume-editor/pdfjs/cmaps/',cMapPacked:true,
    standardFontDataUrl:'/resume-editor/pdfjs/standard_fonts/',wasmUrl:'/resume-editor/pdfjs/wasm/',
  });
  task.onPassword = ()=>{void task.destroy();};
  return task;
}

export type ImportSource = {text:string; pages?:string[]};
type PageProgress = (page:number,total:number)=>void;

export async function importSource(file:File,signal:AbortSignal,progress:PageProgress):Promise<ImportSource> {
  if (file.size > 20_000_000) throw new Error('导入文件需小于 20 MB。');
  if (/\.(md|markdown|txt)$/i.test(file.name)) return {text:(await file.text()).trim()};
  if (!/\.pdf$/i.test(file.name)) throw new Error('请选择 JSON、Markdown、TXT 或 PDF 文件。');
  const task = await openLocalPdf(file);
  const abortPdf = ()=>{void task.destroy().catch(()=>{});};
  signal.addEventListener('abort',abortPdf,{once:true});
  try {
    signal.throwIfAborted();
    const pdf = await task.promise;
    if (pdf.numPages > 20) throw new Error('请导入 20 页以内的简历 PDF。');
    const pages:string[] = [];
    for (let index=1;index<=pdf.numPages;index++) {
      signal.throwIfAborted();
      progress(index,pdf.numPages);
      const page = await pdf.getPage(index);
      const content = await page.getTextContent();
      let text = '';
      let y: number | undefined;
      for (const item of content.items) {
        if (!('str' in item)) continue;
        const nextY = item.transform[5];
        if (text && y !== undefined && Math.abs(nextY-y) > 3 && !text.endsWith('\n')) text += '\n';
        text += item.str + (item.hasEOL ? '\n' : ' ');
        y = nextY;
      }
      pages.push(text.trim());
      page.cleanup();
    }
    return {text:pages.join('\n\n').trim(),pages};
  } finally {
    signal.removeEventListener('abort',abortPdf);
    await task.destroy();
  }
}

export async function pdfImages(file:File,signal:AbortSignal,pageNumbers?:number[],progress?:PageProgress) {
  if (file.size > 20_000_000) throw new Error('选择 20 MB 以内的 PDF。');
  const task = await openLocalPdf(file);
  const abortPdf = ()=>{void task.destroy().catch(()=>{});};
  signal.addEventListener('abort',abortPdf,{once:true});
  try {
    signal.throwIfAborted();
    const pdf = await task.promise;
    const indices = pageNumbers ?? Array.from({length:pdf.numPages},(_,index)=>index+1);
    if (indices.length > 10) throw new Error('每次最多视觉识别 10 页，请拆分文件后重试。');
    const images:string[] = [];
    let bytes = 0;
    for (const index of indices) {
      signal.throwIfAborted();
      progress?.(images.length+1,indices.length);
      const page = await pdf.getPage(index);
      const base = page.getViewport({scale:1});
      const viewport = page.getViewport({scale:Math.min(2,1550/base.width,2450/base.height)});
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      try {
        const canvasContext = canvas.getContext('2d',{alpha:false});
        if (!canvasContext) throw new Error('浏览器无法渲染 PDF 页图。');
        const render = page.render({canvas,canvasContext,viewport});
        const cancel = ()=>render.cancel();
        signal.addEventListener('abort',cancel,{once:true});
        try {await render.promise;} finally {signal.removeEventListener('abort',cancel);}
        signal.throwIfAborted();
        const image = canvas.toDataURL('image/jpeg',.82);
        bytes += image.length;
        if (bytes > 15_000_000) throw new Error('PDF 页图过大，请将文件压缩或拆分后再识别。');
        images.push(image);
      } finally {canvas.width=0;canvas.height=0;page.cleanup();}
    }
    return {images};
  } catch (error) {
    if (signal.aborted || error instanceof Error && /以内|页图|渲染/.test(error.message)) throw error;
    throw new Error('无法读取这份 PDF，请检查文件是否损坏或需要密码。');
  } finally {
    signal.removeEventListener('abort',abortPdf);
    await task.destroy();
  }
}
