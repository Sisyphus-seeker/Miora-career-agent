export type ResumeTask = 'polish' | 'proofread' | 'pdf' | 'import_text';

// These are draft-only capabilities; applying and saving remain business operations.
export function validateResumeResult(task:ResumeTask,input:unknown,value:unknown):unknown {
  const invalid = ()=>new Error('模型结果格式不完整，请重新生成；当前内容尚未修改。');
  if (task === 'polish') {
    if (typeof value !== 'string' || !value.trim() || value.length > 60_000) throw invalid();
    return value;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  if (task !== 'proofread') return value; // Import candidates receive full field validation in resume-import.
  const issues = (value as {issues?:unknown}).issues;
  const fields = (input as {fields:{id:string;text:string}[]}).fields;
  if (!Array.isArray(issues) || issues.length > 60) throw invalid();
  const seen = new Set<string>();
  for (const issue of issues) {
    if (!issue || typeof issue !== 'object' || typeof issue.id !== 'string' ||
        typeof issue.original !== 'string' || !issue.original.trim() || issue.original.length > 180 ||
        typeof issue.replacement !== 'string' || issue.replacement.length > 180 ||
        typeof issue.reason !== 'string' || issue.reason.length > 240 || issue.original === issue.replacement) throw invalid();
    const field = fields.find(field=>field.id === issue.id);
    const start = field?.text.indexOf(issue.original) ?? -1;
    if (!field || start < 0 || field.text.indexOf(issue.original,start+1) >= 0) throw invalid();
    const key = JSON.stringify([issue.id,issue.original]);
    if (seen.has(key)) throw invalid();
    seen.add(key);
  }
  return value;
}
