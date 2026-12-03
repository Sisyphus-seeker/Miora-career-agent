const assert = require('node:assert/strict');
const {test} = require('node:test');
const {validateResumeResult} = require('../resume-ui/resume-result.ts');

test('proofread results must refer to unique original text in the submitted fields', () => {
  const input = {fields:[{id:'f0',text:'负责检锁模块。'},{id:'f1',text:'正确文字'}]};
  const issue = {id:'f0',original:'检锁',replacement:'检索',reason:'修正错字'};
  assert.deepEqual(validateResumeResult('proofread',input,{issues:[issue]}),{issues:[issue]});
  for (const value of [null,{}, {issues:{}}, {issues:[{...issue,id:'f9'}]},
    {issues:[{...issue,original:'不存在'}]}, {issues:[{...issue,replacement:{}}]},
    {issues:[issue,issue]}]) {
    assert.throws(()=>validateResumeResult('proofread',input,value));
  }
  assert.throws(()=>validateResumeResult('proofread',{fields:[{id:'f0',text:'检锁检锁'}]},{issues:[issue]}));
  assert.deepEqual(validateResumeResult('proofread',input,{issues:[]}),{issues:[]});
});

test('draft text and import containers reject malformed provider results', () => {
  for (const value of ['', '  ', [], {text:'正文'}, 'x'.repeat(60001)]) {
    assert.throws(()=>validateResumeResult('polish',{},value));
  }
  assert.equal(validateResumeResult('polish',{},'可审核的建议稿'),'可审核的建议稿');
  for (const value of [null,[],42,'正文']) {
    assert.throws(()=>validateResumeResult('import_text',{},value));
  }
});
