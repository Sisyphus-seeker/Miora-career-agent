import json
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from server import Store, Handler, ThreadingHTTPServer
from agent_backend import get_agent
from mock_provider import start_mock


@unittest.skipUnless(os.name == 'nt', 'DPAPI on Windows')
class AgentTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'test.sqlite3'
        self.mock = start_mock()
        self.core = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.core.store = Store(self.path)
        issue = self.core.store.catalog.issues()[-1]
        self.practice = {'issue': issue['date'], 'questionId': issue['questions'][0]['id']}
        self.initial_issues = len(self.core.store.issues())
        self.initial_drafts = len(self.core.store.state()['drafts'])
        self.agent = get_agent(self.core)
        self.thread = threading.Thread(target=self.core.serve_forever, daemon=True); self.thread.start()
        self.url = 'http://127.0.0.1:' + str(self.core.server_port)

    def tearDown(self):
        self.agent.close(); self.core.shutdown(); self.core.server_close(); self.thread.join()
        self.mock.shutdown(); self.mock.server_close(); self.temp.cleanup()

    def api(self, path, body=None):
        req = Request(self.url + '/api/agent/' + path, None if body is None else json.dumps(body).encode(),
                      headers={'Content-Type': 'application/json'}, method='GET' if body is None else 'POST')
        with urlopen(req, timeout=20) as response: return json.load(response)

    def configure(self, model='mock', protocol='chat-completions'):
        result = self.api('settings', dict(name='本地测试', baseUrl='http://127.0.0.1:%s/v1' % self.mock.server_port,
                    apiKey='test-secret-never-real', model=model, protocol=protocol,
                    webMode='web_search' if protocol == 'responses' else 'web_search_options'))
        return result['activeProfileId']

    def resume_assist(self, task, profile_id, payload):
        body = {'id': 'resume-' + str(uuid4()), 'task': task, 'profileId': profile_id, 'input': payload}
        request = Request(self.url + '/api/resumes/assist', json.dumps(body).encode(),
                          headers={'Content-Type': 'application/json'})
        with urlopen(request, timeout=20) as response:
            return [json.loads(line) for line in response if line.strip()]

    def test_resume_assist_uses_chosen_models_without_saving_chat_or_resume(self):
        for protocol in ('chat-completions', 'responses'):
            profile = self.configure('mock-resume', protocol)
            events = self.resume_assist('polish', profile, {'content': '负责检索。', 'requirements': '请使用简体中文'})
            self.assertEqual([event['type'] for event in events], ['delta', 'result'], events)
            self.assertIn('检索模块', events[-1]['value'])
            request = self.mock.requests[-1]
            self.assertNotIn('tools', request)
            self.assertIn('负责检索。', str(request))
            events = self.resume_assist('proofread', profile, {'fields': [{'id': 'f0', 'text': '还有错字'}]})
            self.assertEqual(events[-1]['value']['issues'][0]['id'], 'f0')
            events = self.resume_assist('pdf', profile, {'images': ['data:image/jpeg;base64,YWJj']})
            self.assertEqual(events[-1]['value']['basic']['name'], '赵薇')
            request = self.mock.requests[-1]
            message = request['input' if protocol == 'responses' else 'messages'][-1]
            self.assertEqual(message['content'][1]['type'], 'input_image' if protocol == 'responses' else 'image_url')
        self.assertEqual(self.api('sessions'), [])
        self.assertEqual(self.core.store.resumes.export(), [])

    def test_resume_invalid_image_and_unsupported_vision_fail_without_saving(self):
        profile = self.configure('mock-resume-no-vision')
        with self.assertRaises(HTTPError) as invalid:
            self.resume_assist('pdf', profile, {'images': ['https://example.invalid/personal.pdf']})
        self.assertEqual(invalid.exception.code, 400)
        self.assertEqual(self.mock.requests, [])
        result = self.resume_assist('pdf', profile, {'images': ['data:image/jpeg;base64,YWJj']})
        self.assertEqual(result[-1]['type'], 'error')
        self.assertNotIn('test-secret', result[-1]['message'])
        self.assertEqual(self.core.store.resumes.export(), [])

    def chat(self, **changes):
        body = dict(message='讲解 Function Calling', mode='explain', includeHistory=False, web=False)
        body.update(changes)
        req = Request(self.url + '/api/agent/chat', json.dumps(body).encode(), headers={'Content-Type': 'application/json'})
        with urlopen(req, timeout=20) as response:
            return [json.loads(line) for line in response if line.strip()]

    def test_key_encryption_redaction_and_endpoint_normalization(self):
        ident = self.configure()
        settings = self.api('settings')
        self.assertNotIn('test-secret', json.dumps(settings))
        self.assertNotIn(b'test-secret-never-real', self.path.read_bytes())
        self.assertEqual(self.agent.data.profile()['apiKey'], 'test-secret-never-real')
        profile = settings['profiles'][0]
        profile.update(apiKey='', baseUrl=profile['baseUrl'] + '/chat/completions')
        self.api('settings', profile)
        self.assertEqual(self.agent.data.profile()['apiKey'], 'test-secret-never-real')
        self.assertFalse(self.agent.data.profile()['baseUrl'].endswith('/chat/completions'))
        self.assertEqual(self.api('activate', {'id': ident})['activeProfileId'], ident)

    def test_capabilities_detect_real_tool_and_web_evidence(self):
        ident = self.configure()
        for kind in ['connection', 'tools', 'web']:
            result = self.api('test', {'kind': kind, 'profileId': ident})
            self.assertEqual(result['status'], 'supported', result)
        self.assertIn('sqlite3', self.api('settings')['profiles'][0]['capabilities']['web']['sources'][0]['url'])

    def test_chat_tools_stream_persistence_and_notes(self):
        self.configure()
        events = self.chat()
        self.assertTrue(any(e['type'] == 'tool' and e.get('name') == 'get_question' for e in events))
        self.assertGreater(len([e for e in events if e['type'] == 'delta']), 1)
        self.assertFalse(any(e['type'] == 'error' for e in events), events)
        session = events[0]['sessionId']
        messages = self.api('messages?session=' + session)
        self.assertEqual(len(messages), 2)
        self.assertIn('回传', messages[1]['content'])
        self.api('notes', {'content': messages[1]['content']})
        self.assertEqual(len(self.api('notes')), 1)
        self.assertEqual(len(self.api('export')['messages']), 2)

    def test_hint_context_and_history_boundaries(self):
        self.configure()
        result = self.agent.tool({'name': 'get_question'}, {**self.practice, 'mode': 'hint'})
        self.assertEqual(result['id'], self.practice['questionId'])
        self.assertNotIn('answer', result); self.assertNotIn('points', result)
        records = self.agent.tool({'name': 'read_practice', 'args': {}}, {'mode': 'explain', 'includeHistory': False})
        self.assertEqual(records['drafts'], []); self.assertNotIn('attempts', records)
        events = self.chat(**self.practice, mode='hint')
        self.assertIn('提示', ''.join(e.get('text', '') for e in events if e['type'] == 'delta'))

    def test_new_daily_question_is_valid_chat_context(self):
        self.configure()
        issue, _ = self.core.store.catalog.ensure('2026-12-01')
        question = issue['questions'][0]
        events = self.chat(issue=issue['date'], questionId=question['id'], mode='hint')
        self.assertFalse(any(e['type'] == 'error' for e in events), events)
        messages = self.agent.data.messages(events[0]['sessionId'])
        self.assertEqual(messages[0]['meta']['question'], question['q'])

    def test_daily_tool_works_through_both_model_protocols(self):
        for protocol in ['chat-completions', 'responses']:
            self.configure('mock-daily', protocol)
            events = self.chat(message='今日十题更新了吗')
            self.assertFalse(any(e['type'] == 'error' for e in events), events)
            self.assertTrue(any(e['type'] == 'tool' and e.get('name') == 'get_daily_issue' for e in events))
        self.assertEqual(len(self.core.store.issues()), self.initial_issues + 1)

    def test_native_web_sources_and_unsupported_web_are_honest(self):
        self.configure()
        events = self.chat(web=True)
        self.assertTrue(any(e['type'] == 'sources' and len(e['sources']) == 1 for e in events))
        self.configure('mock-no-web')
        events = self.chat(web=True)
        self.assertTrue(any(e['type'] == 'error' and '无法确认已联网' in e['message'] for e in events))
        self.assertFalse(any(e['type'] == 'sources' and e['sources'] for e in events))

    def test_responses_protocol_tool_loop_and_native_web(self):
        self.configure(protocol='responses')
        events = self.chat(web=True)
        self.assertFalse(any(e['type'] == 'error' for e in events), events)
        self.assertTrue(any(e['type'] == 'tool' and e.get('name') == 'get_question' for e in events))
        self.assertTrue(any(e['type'] == 'sources' and e['sources'] for e in events))

    def test_unsupported_tool_fallback_and_auth_errors(self):
        self.configure('mock-no-tools')
        events = self.chat()
        self.assertTrue(any(e['type'] == 'status' and '预检索' in e.get('text', '') for e in events))
        self.assertTrue(any(e['type'] == 'delta' for e in events))
        self.configure('mock-auth')
        result = self.api('test', {'kind': 'connection'})
        self.assertIn('认证失败', result['message'])
        self.assertNotIn('test-secret', result['message'])

    def test_cancel_and_worker_shutdown(self):
        self.configure('mock-slow')
        events = []

        def run():
            req = Request(self.url + '/api/agent/chat', json.dumps({'message': '解释这个概念', 'mode': 'explain'}).encode(), headers={'Content-Type': 'application/json'})
            with urlopen(req, timeout=20) as response:
                for line in response:
                    events.append(json.loads(line))

        thread = threading.Thread(target=run); thread.start()
        deadline = time.monotonic() + 8
        while not any(e['type'] == 'delta' for e in events) and time.monotonic() < deadline: time.sleep(.03)
        self.assertTrue(events)
        self.api('cancel', {'id': events[0]['runId']})
        thread.join(8)
        self.assertFalse(thread.is_alive())
        self.assertTrue(any(e['type'] == 'error' for e in events))
        process = self.agent.process
        self.agent.close()
        self.assertIsNotNone(process.poll())

    def test_scope_mismatch_and_private_endpoint_rejected(self):
        self.configure()
        events = self.chat()
        with self.assertRaises(HTTPError):
            self.chat(sessionId=events[0]['sessionId'], **self.practice)
        with self.assertRaises(HTTPError) as error:
            self.api('internal-tool', {'runId': 'fake', 'name': 'read_practice'})
        self.assertEqual(error.exception.code, 403)

    def test_delete_profile_and_session_preserve_notes_and_practice(self):
        ident = self.configure()
        events = self.chat()
        self.api('notes', {'content': '需要保留的学习笔记'})
        self.api('delete-session', {'id': events[0]['sessionId']})
        self.assertEqual(self.api('sessions'), [])
        self.assertEqual(len(self.api('notes')), 1)
        self.api('delete-profile', {'id': ident})
        self.assertEqual(self.api('settings')['profiles'], [])
        self.assertEqual(len(self.core.store.state()['drafts']), self.initial_drafts)

    def test_agent_backup_merge_roundtrip_and_no_secrets(self):
        self.configure()
        self.chat()
        self.api('notes', {'content': '备份笔记'})
        backup = self.api('export')
        self.assertNotIn('test-secret', json.dumps(backup))
        from agent_backend import AgentData
        other = AgentData(Store(Path(self.temp.name) / 'restored.sqlite3'))
        other.import_records(backup)
        other.import_records(backup)
        self.assertEqual(len(other.sessions()), 1)
        self.assertEqual(len(other.export()['messages']), 2)
        self.assertEqual(len(other.export()['notes']), 1)
        invalid = dict(backup, messages=[dict(backup['messages'][0], session_id='missing')])
        with self.assertRaises(ValueError): other.import_records(invalid)


if __name__ == '__main__': unittest.main(verbosity=2)
