const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {test} = require('node:test');

const context = vm.createContext({URL,atob});
context.window = context;
for (const asset of ['highlight','markdown-parser','study-markdown']) {
  const filename = path.join(__dirname,'../interview_bank/assets',asset + '.js');
  vm.runInContext(fs.readFileSync(filename,'utf8'),context,{filename,displayErrors:false});
}
const markdown = context.StudyMarkdown;

test('renders formatting and never activates raw HTML, unsafe links, or remote images', () => {
  const html = markdown.render([
    '## 笔记', '**粗体** *斜体*', '- 条目', '> 引用',
    '| 标题 |\n| --- |\n| 内容 |', '```js\nvalue < 5\n```',
    '[参考](https://example.com) [恶意](javascript:alert%281%29)',
    '![说明](https://example.com/image.png) <img src=x onerror=alert(2)>'
  ].join('\n\n'));
  for (const fragment of ['<h2>笔记</h2>', '<strong>粗体</strong>', '<em>斜体</em>', '<li>条目',
    '<blockquote>', '<table>', '<pre><code', 'value &lt; 5', 'rel="noopener noreferrer"', 'markdown-image-alt']) {
    assert.ok(html.includes(fragment),fragment);
  }
  assert.doesNotMatch(html, /<img\b|href="javascript:/i);
});

test('locates a citation inside a long fenced block without splitting the document', () => {
  const first = 'const first = true;\n'.repeat(100);
  const excerpt = 'const second = "<script>";';
  const source = '# 专题\n\n```js\n' + first + excerpt + '\n```\n\n## 后续';
  const html = markdown.renderSource(source,[{part:1,text:first.trim()},{part:2,text:excerpt,label:'专题'}],2);
  assert.equal((html.match(/<pre>/g) || []).length,1);
  assert.match(html,/<code[^>]+id="study-part-2"/);
  assert.match(html,/<h2>后续<\/h2>/);
});

test('copy controls opt in for code, tables and quotes, while lists stay plain', () => {
  const code = '\tconsole.log("中文 & <tag>");\n';
  const source = '```js\n' + code + '```\n\n| 列 |\n| --- |\n| 值 |\n\n> 引用 **原文**\n\n- 第一项\n  - 子项\n- 第二项\n\n1. 有序列表';
  assert.doesNotMatch(markdown.render(source),/data-markdown-copy/);
  const html = markdown.render(source,{copyBlocks:true});
  assert.equal((html.match(/data-markdown-copy=/g) || []).length,3);
  assert.doesNotMatch(html,/复制列表|data-copy-kind="list"/);
  assert.match(html,/<ul>/);
  assert.match(html,/<ol>/);
  assert.ok(html.includes('data-markdown-copy="' + context.DailyHighlight.escape(code) + '"'));
  assert.ok(html.includes('data-markdown-copy="&gt; 引用 **原文**"'));
  assert.match(html,/复制代码<\/button>/);
  assert.match(html,/复制表格<\/button>/);
  assert.match(html,/<table>/);
  assert.match(html,/<blockquote>/);
});

test('copy decoration keeps hostile block text inert and supports code inside a list', () => {
  const html = markdown.render('- 项目\n\n  ```html\n  <img src=x onerror="alert(1)">\n  ```',{copyBlocks:true});
  assert.equal((html.match(/data-markdown-copy=/g) || []).length,1);
  assert.doesNotMatch(html,/<img\b|<script\b/i);
  assert.match(html,/&lt;img/);
  const indented = markdown.render('    print("你好")\n',{copyBlocks:true});
  assert.match(indented,/复制代码/);
  assert.ok(indented.includes('data-markdown-copy="print(&quot;你好&quot;)\n"'));
});

test('shared copy writes the exact plain text without adding controls or Markdown fences', async () => {
  let copied;
  context.navigator = {clipboard:{writeText:async text=>{copied=text;}}};
  const text = '  print("你好")\n\treturn 1\n';
  await markdown.copyText(text);
  assert.equal(copied,text);
});
