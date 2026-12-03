(function () {
  'use strict';
  const esc = DailyHighlight.escape;
  const markdown = MioraMarkdownParser.createMarkdownExit({html:false,breaks:true,linkify:false});
  markdown.validateLink = value => {
    if (/^mailto:[^\s]+$/i.test(value)) return true;
    if (!/^https?:\/\//i.test(value)) return false;
    try {const url = new URL(value); return !!url.hostname && !url.username && !url.password;}
    catch (_) {return false;}
  };
  markdown.renderer.rules.link_open = (tokens,index,options,_env,renderer) => {
    tokens[index].attrSet('target','_blank');
    tokens[index].attrSet('rel','noopener noreferrer');
    return renderer.renderToken(tokens,index,options);
  };
  // Previews display alt text without loading images from a document or model reply.
  markdown.renderer.rules.image = (tokens,index) => '<span class="markdown-image-alt">' +
    esc(tokens[index].content || '图片') + '</span>';

  const blockNames = {code:'代码',table:'表格',quote:'引用'};
  function copyHeader(block) {
    return '<div class="markdown-copy-block" data-copy-kind="' + block.kind + '"><div class="markdown-copy-toolbar">' +
      '<span class="markdown-copy-label">' + esc(block.label) + '</span>' +
      '<button type="button" class="markdown-copy-button" data-markdown-copy="' + esc(block.text) +
      '" aria-label="复制' + blockNames[block.kind] + '块">复制' + blockNames[block.kind] + '</button>' +
      '<span class="markdown-copy-status" role="status" aria-live="polite" aria-atomic="true"></span></div>';
  }
  // Decorate parser tokens, rather than trying to split nested Markdown with regular expressions.
  for (const type of ['fence','code_block','table_open','table_close','blockquote_open','blockquote_close']) {
    const original = markdown.renderer.rules[type] || ((tokens,index,options,_env,renderer) => renderer.renderToken(tokens,index,options));
    markdown.renderer.rules[type] = (tokens,index,...args) => {
      const token = tokens[index], html = original(tokens,index,...args);
      const block = token.meta?.mioraCopy;
      return (block ? copyHeader(block) : '') + html +
        (block?.kind === 'code' || token.meta?.mioraCopyEnd ? '</div>' : '');
    };
  }

  function render(text, {copyBlocks = false} = {}) {
    if (!copyBlocks) return markdown.render(text);
    const source = text.replace(/\r\n?/g,'\n'), env = {};
    const tokens = markdown.parse(source,env), lines = source.split('\n');
    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index];
      let block;
      if (token.type === 'fence' || token.type === 'code_block') {
        const language = token.info.trim().split(/\s+/)[0].slice(0,40);
        block = {kind:'code',label:language ? '代码 · ' + language : '代码块',text:token.content};
      } else if (token.level === 0 && token.map) {
        const kind = {table_open:'table',blockquote_open:'quote'}[token.type];
        if (!kind) continue;
        const closingType = token.type.replace(/_open$/,'_close');
        let closing;
        for (let next = index+1; next < tokens.length; next++) {
          if (tokens[next].type === closingType && tokens[next].level === token.level) {closing = tokens[next]; break;}
        }
        if (!closing) continue;
        block = {kind,label:blockNames[kind],text:lines.slice(...token.map).join('\n')};
        if (block.text) closing.meta = {...closing.meta,mioraCopyEnd:true};
      }
      if (block?.text) token.meta = {...token.meta,mioraCopy:block};
    }
    return markdown.renderer.render(tokens,markdown.options,env);
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard?.writeText) {await navigator.clipboard.writeText(text); return;}
    } catch (_) { /* Older or restricted browsers can still support an explicit copy command. */ }
    const active = document.activeElement;
    const selection = window.getSelection();
    const ranges = selection ? Array.from({length:selection.rangeCount},(_,index) => selection.getRangeAt(index).cloneRange()) : [];
    const start = active?.selectionStart, end = active?.selectionEnd;
    const field = document.createElement('textarea');
    field.value = text;
    field.readOnly = true;
    field.setAttribute('aria-label','待复制内容');
    Object.assign(field.style,{position:'fixed',inset:'0 auto auto 0',width:'1px',height:'1px',opacity:'0'});
    (document.querySelector('dialog[open]') || document.body).append(field);
    try {
      field.focus({preventScroll:true});
      field.select();
      if (!document.execCommand('copy')) throw new Error('复制失败，请选中内容后手动复制。');
    } finally {
      field.remove();
      if (active?.isConnected) active.focus({preventScroll:true});
      if (typeof start === 'number' && typeof active?.setSelectionRange === 'function') active.setSelectionRange(start,end);
      if (selection) {selection.removeAllRanges();ranges.forEach(range => selection.addRange(range));}
    }
  }

  if (typeof document !== 'undefined') document.addEventListener('click',async event => {
    const button = event.target.closest?.('[data-markdown-copy]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled) return;
    const toolbar = button.closest('.markdown-copy-toolbar'), status = toolbar.querySelector('.markdown-copy-status');
    const label = button.dataset.copyLabel || button.textContent;
    button.dataset.copyLabel = label;
    const hadFocus = document.activeElement === button;
    clearTimeout(button.copyResetTimer);
    button.disabled = true;
    button.textContent = '复制中…';
    status.textContent = '';
    delete toolbar.dataset.copyState;
    try {
      await copyText(button.dataset.markdownCopy);
      button.textContent = '已复制';
      status.textContent = '已复制到剪贴板';
      button.copyResetTimer = setTimeout(() => {
        if (button.isConnected) {button.textContent = label;status.textContent = '';}
      },2000);
    } catch (_) {
      button.textContent = label;
      toolbar.dataset.copyState = 'error';
      status.textContent = '复制失败，请选中内容后手动复制。';
    } finally {
      button.disabled = false;
      if (hadFocus && button.isConnected && document.activeElement === document.body) button.focus({preventScroll:true});
    }
  },true);

  function renderSource(text, parts, cited) {
    const source = text.replace(/\r\n?/g,'\n');
    if (!cited) return render(source);
    let cursor = 0, position = -1;
    for (const part of parts) {
      const index = source.indexOf(part.text,cursor);
      if (part.part === cited) {position = index; break;}
      if (index !== -1) cursor = index + part.text.length;
    }
    const env = {}, tokens = markdown.parse(source,env);
    const line = position < 0 ? -1 : source.slice(0,position).split('\n').length - 1;
    const token = tokens.findLast(t => !t.hidden && t.type !== 'inline' && t.map &&
      t.map[0] <= line && line < t.map[1]);
    if (token) {
      token.attrSet('id','study-part-' + cited);
      token.attrJoin('class','markdown-cited');
    }
    const html = markdown.renderer.render(tokens,markdown.options,env);
    if (token && html.includes('id="study-part-' + cited + '"')) return html;
    const excerpt = parts.find(part => part.part === cited);
    return (excerpt ? '<aside class="markdown-cited" id="study-part-' + cited + '"><strong>' +
      esc(excerpt.label) + '</strong><pre>' + esc(excerpt.text) + '</pre></aside>' : '') + html;
  }

  const groups = [
    [['bold','<b>B</b>','粗体','Control+B Meta+B'],['italic','<i>I</i>','斜体','Control+I Meta+I'],
     ['heading','H₂','二级标题'],['link','链接','插入链接','Control+K Meta+K']],
    [['bullet','• 列表','无序列表'],['ordered','1. 列表','有序列表'],['quote','引用','引用段落'],
     ['code','<code>&lt;/&gt;</code>','行内代码'],['code-block','代码块','插入代码块'],['table','表格','插入表格']],
    [['undo','↶','撤销'],['redo','↷','重做']]
  ];

  const headingSelector = 'h1,h2,h3,h4,h5,h6';
  let outlinePreference;

  function addOutline(viewport, jump) {
    const layout = document.createElement('div');
    const sidebar = document.createElement('aside');
    const toggle = document.createElement('button');
    const nav = document.createElement('nav');
    layout.className = 'study-document-layout';
    sidebar.className = 'study-outline';
    toggle.type = 'button';
    toggle.className = 'study-outline-toggle';
    nav.setAttribute('aria-label','Markdown 大纲');
    viewport.before(layout);
    layout.append(sidebar,viewport);
    sidebar.append(toggle,nav);
    let open = outlinePreference ?? !matchMedia('(max-width:700px)').matches;
    function show() {
      nav.hidden = !open;
      toggle.setAttribute('aria-expanded',String(open));
      toggle.textContent = open ? '收起大纲' : '显示大纲';
    }
    toggle.onclick = () => {outlinePreference = open = !open; show();};
    show();
    return entries => {
      sidebar.hidden = !entries.length;
      const items = document.createDocumentFragment();
      for (const entry of entries) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = entry.title;
        button.style.setProperty('--outline-indent',(entry.level - 1) * 7 + 'px');
        button.onclick = () => jump(entry);
        items.append(button);
      }
      nav.replaceChildren(items);
    };
  }

  function scrollToHeading(viewport, heading) {
    if (!heading) return;
    viewport.scrollTop += heading.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 12;
  }

  function readerOutline(viewport) {
    const entries = [...viewport.querySelectorAll(headingSelector)].map(heading =>
      ({heading,title:heading.textContent.trim(),level:Number(heading.tagName[1])})).filter(entry => entry.title);
    if (entries.length) addOutline(viewport,entry => scrollToHeading(viewport,entry.heading))(entries);
  }

  function markdownHeadings(text) {
    const env = {}, tokens = markdown.parse(text,env);
    const starts = [0];
    for (const newline of text.matchAll(/\n/g)) starts.push(newline.index + 1);
    const label = document.createElement('template');
    let headingIndex = 0;
    return tokens.flatMap((token,index) => {
      if (token.type !== 'heading_open' || !token.map) return [];
      label.innerHTML = markdown.renderer.renderInline(tokens[index + 1].children,markdown.options,env);
      const title = label.content.textContent.trim();
      const order = headingIndex++;
      return title ? [{title,level:Number(token.tag[1]),offset:starts[token.map[0]],index:order}] : [];
    });
  }

  function revealHeading(field, offset) {
    const computed = getComputedStyle(field);
    const measure = document.createElement('div');
    Object.assign(measure.style,{position:'fixed',visibility:'hidden',width:field.clientWidth + 'px',
      boxSizing:'border-box',padding:computed.padding,font:computed.font,letterSpacing:computed.letterSpacing,
      tabSize:computed.tabSize,whiteSpace:'pre-wrap',overflowWrap:'break-word'});
    const marker = document.createElement('span');
    marker.textContent = '\u200b';
    measure.append(field.value.slice(0,offset),marker);
    document.body.append(measure);
    const top = marker.getBoundingClientRect().top - measure.getBoundingClientRect().top;
    measure.remove();
    field.focus({preventScroll:true});
    field.setSelectionRange(offset,offset);
    field.scrollTop = Math.max(0,top - 12);
  }

  function editor(field, {documentView = false} = {}) {
    const shell = document.createElement('div');
    shell.className = 'markdown-editor';
    shell.innerHTML = '<div class="markdown-editor-header"><div class="markdown-modes" role="group" aria-label="写作视图">' +
      '<button type="button" data-mode="write">编辑</button><button type="button" data-mode="preview">预览</button>' +
      '<button type="button" data-mode="split">分栏</button></div>' +
      '<div class="markdown-tools" role="group" aria-label="Markdown 格式">' +
      groups.map(group => '<span>' + group.map(([action,label,name,keys]) => '<button type="button" data-format="' +
        action + '" title="' + name + '" aria-label="' + name + '"' + (keys ? ' aria-keyshortcuts="' + keys + '"' : '') + '>' +
        label + '</button>').join('') + '</span>').join('') + '</div></div>' +
      '<div class="markdown-editor-body"><div class="study-markdown markdown-preview" aria-label="Markdown 预览" tabindex="0"></div></div>';
    const body = shell.querySelector('.markdown-editor-body');
    const preview = shell.querySelector('.markdown-preview');
    const toolbar = shell.querySelector('.markdown-tools');
    field.before(shell);
    body.prepend(field);
    field.placeholder ||= '输入正文，支持 Markdown';
    let mode = 'write', timer;
    let updateOutline;
    if (documentView) {
      shell.classList.add('markdown-document-editor');
      updateOutline = addOutline(body,entry => {
        if (!field.hidden) revealHeading(field,entry.offset);
        if (!preview.hidden) scrollToHeading(preview,preview.querySelectorAll(headingSelector)[entry.index]);
      });
    }
    const refresh = () => {
      if (!preview.hidden) preview.innerHTML = field.value.trim() ? render(field.value) : '<p class="markdown-empty">输入正文后可在这里预览。</p>';
      if (updateOutline) updateOutline(markdownHeadings(field.value));
    };
    function show(next) {
      clearTimeout(timer);
      mode = next;
      shell.dataset.mode = mode;
      field.hidden = toolbar.hidden = mode === 'preview';
      preview.hidden = mode === 'write';
      shell.querySelectorAll('[data-mode]').forEach(button =>
        button.setAttribute('aria-pressed',String(button.dataset.mode === mode)));
      refresh();
    }
    function insert(start,end,value,selectionStart,selectionEnd) {
      if (field.maxLength >= 0 && field.value.length - (end - start) + value.length > field.maxLength) return;
      field.focus({preventScroll:true});
      field.setSelectionRange(start,end);
      // Chromium's native edit command puts toolbar edits in the textarea's undo stack.
      if (!document.execCommand('insertText',false,value)) {
        field.setRangeText(value,start,end);
        field.dispatchEvent(new Event('input',{bubbles:true}));
      }
      field.setSelectionRange(start + selectionStart,start + selectionEnd);
    }
    function format(action) {
      if (field.readOnly || field.disabled || mode === 'preview') return;
      const {value,selectionStart:start,selectionEnd:end} = field;
      const selected = value.slice(start,end);
      const longestTicks = () => (selected.match(/`+/g) || []).reduce((max,run) => Math.max(max,run.length),0);
      if (action === 'undo' || action === 'redo') {
        field.focus({preventScroll:true});
        document.execCommand(action);
        return;
      }
      if (['heading','bullet','ordered','quote'].includes(action)) {
        const first = start ? value.lastIndexOf('\n',start - 1) + 1 : 0;
        const stop = value.indexOf('\n',end > start && value[end - 1] === '\n' ? end - 1 : end);
        const last = stop === -1 ? value.length : stop;
        const lines = (value.slice(first,last) || (action === 'heading' ? '标题' : '内容')).split('\n');
        const prefix = {heading:/^ {0,3}#{1,6} +/,bullet:/^\s*[-+*] +/,ordered:/^\s*\d+[.)] +/,quote:/^ {0,3}> ?/}[action];
        const remove = lines.filter(line => line.trim()).every(line => prefix.test(line));
        let number = 0;
        const markers = {heading:'## ',bullet:'- ',quote:'> '};
        const replacePrefix = ['bullet','ordered'].includes(action) ? /^\s*(?:[-+*]|\d+[.)]) +/ : prefix;
        const output = lines.map(line => !line.trim() ? line : remove ? line.replace(prefix,'') :
          (action === 'ordered' ? ++number + '. ' : markers[action]) + line.replace(replacePrefix,'')).join('\n');
        insert(first,last,output,remove ? 0 : output.match(/^\d+\. |^## |^- |^> /)?.[0].length || 0,output.length);
        return;
      }
      if (action === 'link') {
        const label = (selected || '链接文字').replace(/[\\\[\]]/g,'\\$&').replace(/\n/g,' ');
        const link = '[' + label + '](https://)';
        insert(start,end,link,label.length + 3,link.length - 1);
        return;
      }
      if (action === 'table' || action === 'code-block' || (action === 'code' && selected.includes('\n'))) {
        const first = action === 'table' ? end : start;
        const before = first && !value.slice(0,first).endsWith('\n\n') ? (value[first - 1] === '\n' ? '\n' : '\n\n') : '';
        const after = end < value.length && !value.slice(end).startsWith('\n\n') ? (value[end] === '\n' ? '\n' : '\n\n') : '';
        const fence = '`'.repeat(Math.max(3,longestTicks() + 1));
        const code = selected || '代码';
        const text = action === 'table' ? '| 项目 | 说明 |\n| --- | --- |\n| 内容 | 备注 |' :
          fence + '\n' + code + (code.endsWith('\n') ? '' : '\n') + fence;
        const offset = before.length + (action === 'table' ? 2 : fence.length + 1);
        insert(first,end,before + text + after,offset,offset + (action === 'table' ? 2 : code.length));
        return;
      }
      const marker = action === 'bold' ? '**' : action === 'italic' ? '*' : '`'.repeat(longestTicks() + 1);
      const text = selected || '内容';
      if (selected && value.slice(start - marker.length,start) === marker && value.slice(end,end + marker.length) === marker) {
        insert(start - marker.length,end + marker.length,text,0,text.length);
        return;
      }
      const pad = action === 'code' && (text.startsWith('`') || text.endsWith('`')) ? ' ' : '';
      insert(start,end,marker + pad + text + pad + marker,marker.length + pad.length,marker.length + pad.length + text.length);
    }
    toolbar.addEventListener('mousedown',event => {if (event.target.closest('[data-format]')) event.preventDefault();});
    shell.onclick = event => {
      const button = event.target.closest('button');
      if (button?.dataset.mode) show(button.dataset.mode);
      if (button?.dataset.format) format(button.dataset.format);
    };
    field.addEventListener('input',() => {
      if (mode === 'write' && !updateOutline) return;
      clearTimeout(timer);
      timer = setTimeout(refresh,130);
    });
    field.addEventListener('invalid',() => {if (mode === 'preview') show('write');});
    field.addEventListener('keydown',event => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.isComposing) return;
      const action = {b:'bold',i:'italic',k:'link'}[event.key.toLowerCase()];
      if (action) {event.preventDefault(); format(action);}
    });
    show('write');
    return {show};
  }

  window.StudyMarkdown = {render,renderSource,editor,copyText,readerOutline};
})();
