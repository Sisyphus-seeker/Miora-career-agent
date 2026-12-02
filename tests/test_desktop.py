import argparse
import importlib.util
from importlib.machinery import SourceFileLoader
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
loader = SourceFileLoader('daily10_desktop', str(ROOT / 'desktop.pyw'))
spec = importlib.util.spec_from_loader(loader.name, loader)
desktop = importlib.util.module_from_spec(spec)
loader.exec_module(desktop)
import sys
sys.path.insert(0, str(ROOT))


@unittest.skipUnless(os.name == 'nt', 'Windows desktop launcher')
class DesktopTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.args = argparse.Namespace(port=0, db=self.root / 'test.sqlite3', runtime_dir=self.root / 'runtime',
                                       profile_dir=self.root / 'profile', browser=sys.executable, browser_arg=[])

    def tearDown(self):
        self.temp.cleanup()

    def test_service_lifetime_follows_dedicated_browser(self):
        observed = {}

        class Browser:
            pid = os.getpid()

            def wait(inner):
                session = json.loads((self.args.runtime_dir / 'session.json').read_text(encoding='utf-8'))
                observed['url'] = session['url']
                with urlopen(session['url'] + 'api/health', timeout=2) as response:
                    self.assertEqual(json.load(response)['app'], 'daily10-local')
                observed['browser_exited'] = True
                return 0

        def launch(command, **kwargs):
            observed['command'] = command
            self.assertEqual(kwargs['creationflags'], desktop.subprocess.CREATE_NO_WINDOW)
            return Browser()

        with patch.object(desktop.subprocess, 'Popen', side_effect=launch):
            desktop.run_app(self.args)
        self.assertTrue(observed['browser_exited'])
        self.assertIn('--disable-background-mode', observed['command'])
        self.assertIn('--user-data-dir=' + str(self.args.profile_dir), observed['command'])
        self.assertFalse((self.args.runtime_dir / 'session.json').exists())
        with self.assertRaises(URLError):
            urlopen(observed['url'] + 'api/health', timeout=.5)
        lock = desktop.InstanceLock(self.args.runtime_dir / 'desktop.lock')
        self.assertTrue(lock.acquire())
        lock.close()

    def test_failed_browser_launch_stops_server_and_releases_lock(self):
        observed = {}
        original = desktop.make_server

        def create(port, database):
            server = original(port, database)
            observed['url'] = 'http://127.0.0.1:%s/' % server.server_port
            return server

        with patch.object(desktop, 'make_server', side_effect=create), \
                patch.object(desktop.subprocess, 'Popen', side_effect=OSError('test launch failure')):
            with self.assertRaises(OSError):
                desktop.run_app(self.args)
        with self.assertRaises(URLError):
            urlopen(observed['url'] + 'api/health', timeout=.5)
        self.assertFalse((self.args.runtime_dir / 'session.json').exists())
        lock = desktop.InstanceLock(self.args.runtime_dir / 'desktop.lock')
        self.assertTrue(lock.acquire())
        lock.close()

    def test_repeated_launch_only_raises_existing_window(self):
        lock = desktop.InstanceLock(self.args.runtime_dir / 'desktop.lock')
        self.assertTrue(lock.acquire())
        try:
            with patch.object(desktop, 'bring_existing_to_front') as focus, \
                    patch.object(desktop, 'make_server') as server, \
                    patch.object(desktop.subprocess, 'Popen') as browser:
                desktop.run_app(self.args)
                focus.assert_called_once_with(self.args.runtime_dir / 'session.json')
                server.assert_not_called()
                browser.assert_not_called()
        finally:
            lock.close()

    def test_missing_browser_does_not_leave_running_service(self):
        self.args.browser = str(self.root / 'missing.exe')
        with patch.object(desktop, 'make_server') as server:
            with self.assertRaises(RuntimeError):
                desktop.run_app(self.args)
            server.assert_not_called()
        lock = desktop.InstanceLock(self.args.runtime_dir / 'desktop.lock')
        self.assertTrue(lock.acquire())
        lock.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
