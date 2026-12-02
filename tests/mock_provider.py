"""Deterministic local OpenAI-compatible server; never contacts an external API."""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
import time


class MockProvider(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        self.server.requests.append(body)
        model = body.get('model', 'mock')
        response_mode = self.path.endswith('/responses')
        if model == 'mock-auth':
            self.send_response(401); self.end_headers(); self.wfile.write(b'{"error":{"message":"bad key"}}'); return
        tools = body.get('tools', [])
        if model == 'mock-no-tools' and tools:
            self.send_response(400); self.end_headers(); self.wfile.write(b'{"error":{"message":"tools not supported"}}'); return
        web = body.get('enable_search') or 'web_search_options' in body or any(t.get('type') == 'web_search' for t in tools)
        annotations = [{'type': 'url_citation', 'url': 'https://docs.python.org/3/library/sqlite3.html', 'title': 'Python sqlite3 官方文档'}]
        if web:
            text = '根据联网资料，sqlite3 提供 SQLite 数据库接口。'
            if response_mode:
                value = {'output': ([{'type': 'web_search_call', 'id': 'web1', 'status': 'completed'}] if model != 'mock-no-web' else []) +
                         [{'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': text, 'annotations': annotations if model != 'mock-no-web' else []}]}]}
            else:
                value = {'choices': [{'message': {'role': 'assistant', 'content': text, 'annotations': annotations if model != 'mock-no-web' else []}}]}
            return self.json(value)
        probe = next((t.get('name') or t.get('function', {}).get('name') for t in tools
                      if (t.get('name') or t.get('function', {}).get('name')) == 'capability_probe'), None)
        messages = body.get('input' if response_mode else 'messages', [])
        if model.startswith('mock-resume'):
            content = messages[-1]['content']
            if isinstance(content, list):
                if model.endswith('no-vision'):
                    self.send_response(400); self.end_headers()
                    self.wfile.write(b'{"error":{"message":"image content is unsupported"}}')
                    return
                data = {'title': '模型识别样例', 'basic': {'name': '赵薇', 'title': '后端开发'},
                        'education': [], 'experience': [],
                        'projects': [{'name': '文档助手', 'description': ['实现本地文件归档与检索。']}],
                        'publications': [], 'skills': ['Python']}
                text = json.dumps(data, ensure_ascii=False)
            else:
                payload = json.loads(content)
                if isinstance(payload, list):
                    text = json.dumps({'issues': [
                        {'id': field['id'], 'original': '错字', 'replacement': '规范', 'reason': '模拟校对建议'}
                        for field in payload if '错字' in field['text']
                    ]}, ensure_ascii=False)
                else:
                    text = '负责检索模块，整理并核对数据。'
            if response_mode:
                return self.json({'output_text': text, 'output': []})
            return self.json({'choices': [{'message': {'role': 'assistant', 'content': text}}]})
        finished_tool = any(m.get('type') == 'function_call_output' or m.get('role') == 'tool' for m in messages)
        function = probe or (('get_daily_issue' if model == 'mock-daily' else 'get_question') if tools and not finished_tool else None)
        args = '{}'
        if function:
            value = {'output': [{'type': 'function_call', 'call_id': 'call1', 'id': 'f1', 'name': function, 'arguments': args}]} if response_mode else {
                'choices': [{'message': {'role': 'assistant', 'content': None, 'tool_calls': [{'id': 'call1', 'type': 'function', 'function': {'name': function, 'arguments': args}}]}}]}
            return self.json(value)
        hint = '当前是提示模式' in str(body.get('instructions') or messages)
        text = '提示：先区分模型选择工具与程序执行工具两个职责。' if hint else '模型生成函数名与参数，应用程序实际执行工具，再把结果回传模型。\n\n**关联知识**：Function Calling 与工具结果处理。'
        if model == 'mock-slow':
            text = text * 4
        if not body.get('stream'):
            return self.json({'output_text': '连接正常', 'output': []} if response_mode else {'choices': [{'message': {'role': 'assistant', 'content': '连接正常'}}]})
        self.send_response(200); self.send_header('Content-Type', 'text/event-stream; charset=utf-8'); self.end_headers()
        try:
            chunks = [text[i:i+5] for i in range(0, len(text), 5)]
            for part in chunks:
                event = {'type': 'response.output_text.delta', 'delta': part} if response_mode else {'choices': [{'delta': {'content': part}}]}
                self.wfile.write(('data: ' + json.dumps(event, ensure_ascii=False) + '\n\n').encode('utf-8')); self.wfile.flush()
                time.sleep(.35 if model == 'mock-slow' else .005)
            if response_mode:
                value = {'type': 'response.completed', 'response': {'output': [{'type': 'message', 'role': 'assistant', 'content': [{'type': 'output_text', 'text': text}]}]}}
                self.wfile.write(('data: ' + json.dumps(value, ensure_ascii=False) + '\n\n').encode('utf-8'))
            self.wfile.write(b'data: [DONE]\n\n'); self.wfile.flush()
        except OSError:
            pass

    def json(self, value):
        self.send_response(200); self.send_header('Content-Type', 'application/json'); self.end_headers()
        self.wfile.write(json.dumps(value, ensure_ascii=False).encode('utf-8'))


def start_mock(port=0):
    server = ThreadingHTTPServer(('127.0.0.1', port), MockProvider)
    server.requests = []
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    return server


if __name__ == '__main__':
    import argparse
    args = argparse.ArgumentParser(); args.add_argument('--port', type=int, default=8891); parsed = args.parse_args()
    server = start_mock(parsed.port)
    print('Local mock provider ready: ' + str(server.server_port), flush=True)
    try:
        while True: time.sleep(1)
    except KeyboardInterrupt:
        server.shutdown(); server.server_close()
