"""Windowless Windows entry point; the dedicated browser owns the app lifetime."""
import argparse
import ctypes
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import shutil
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent


def message(text):
    if os.name == 'nt':
        ctypes.windll.user32.MessageBoxW(None, str(text), 'miora', 0x10)
    elif sys.stderr:
        print(text, file=sys.stderr)


def browser_path(override=None):
    if override:
        path = Path(override)
        if path.is_file():
            return path
        raise RuntimeError('指定的浏览器不存在：' + str(path))
    for base in ('PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'):
        directory = os.environ.get(base)
        if not directory:
            continue
        for relative in ('Google/Chrome/Application/chrome.exe', 'Microsoft/Edge/Application/msedge.exe'):
            candidate = Path(directory) / relative
            if candidate.is_file():
                return candidate
    for name in ('chrome.exe', 'msedge.exe'):
        found = shutil.which(name)
        if found:
            return Path(found)
    raise RuntimeError('未找到 Chrome 或 Microsoft Edge，请安装其中一个浏览器后再启动。')


def focus_browser(pid):
    """Only raise this app's browser; never operate on the user's other windows."""
    if os.name != 'nt' or not isinstance(pid, int):
        return False
    from ctypes import wintypes
    user = ctypes.windll.user32
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.IsWindowVisible.argtypes = [wintypes.HWND]
    user.IsIconic.argtypes = [wintypes.HWND]
    user.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user.SetForegroundWindow.argtypes = [wintypes.HWND]
    found = []

    @callback_type
    def visit(window, _):
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(window, ctypes.byref(owner))
        if owner.value == pid and user.IsWindowVisible(window):
            if user.IsIconic(window):
                user.ShowWindow(window, 9)
            user.SetForegroundWindow(window)
            found.append(window)
            return False
        return True

    user.EnumWindows(visit, 0)
    return bool(found)


class InstanceLock:
    def __init__(self, path):
        self.path = Path(path)
        self.file = None

    def acquire(self):
        import msvcrt
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.file = self.path.open('a+b')
        self.file.seek(0, 2)
        if not self.file.tell():
            self.file.write(b'0')
            self.file.flush()
        self.file.seek(0)
        try:
            msvcrt.locking(self.file.fileno(), msvcrt.LK_NBLCK, 1)
        except OSError:
            self.file.close()
            self.file = None
            return False
        return True

    def close(self):
        if self.file:
            import msvcrt
            self.file.seek(0)
            msvcrt.locking(self.file.fileno(), msvcrt.LK_UNLCK, 1)
            self.file.close()
            self.file = None


def bring_existing_to_front(session_file):
    # A rapid second double-click can arrive while the first browser is starting.
    for _ in range(30):
        try:
            session = json.loads(session_file.read_text(encoding='utf-8'))
            if focus_browser(session.get('browserPid')):
                return
        except (OSError, ValueError):
            pass
        time.sleep(.1)


def make_server(port, database):
    from http.server import ThreadingHTTPServer
    from server import Handler, Store

    class DesktopHandler(Handler):
        def log_message(self, format, *args):
            logging.debug(format, *args)

    class DesktopServer(ThreadingHTTPServer):
        # Let all accepted saves commit before the Python process exits.
        daemon_threads = False
        block_on_close = True

        def server_close(self):
            if getattr(self, 'daily', None):
                self.daily.close()
            if getattr(self, 'agent', None):
                self.agent.close()
            super().server_close()

        def handle_error(self, request, client_address):
            logging.exception('本机请求处理失败：%s', client_address)

    try:
        server = DesktopServer(('127.0.0.1', port), DesktopHandler)
    except OSError as error:
        raise RuntimeError('端口 %s 已被占用。请先关闭旧版启动窗口，或使用其他端口后重试。' % port) from error
    try:
        server.store = Store(database)
        from agent_backend import get_agent
        get_agent(server)
        from daily_issues import get_daily
        get_daily(server).start()
    except Exception:
        server.server_close()
        raise
    return server


def run_app(args):
    runtime = args.runtime_dir.resolve()
    runtime.mkdir(parents=True, exist_ok=True)
    session_file = runtime / 'session.json'
    lock = InstanceLock(runtime / 'desktop.lock')
    if not lock.acquire():
        logging.info('重复启动，切换到已经运行的练习窗口')
        bring_existing_to_front(session_file)
        return
    server = None
    thread = None
    try:
        executable = browser_path(args.browser)
        server = make_server(args.port, args.db)
        url = 'http://127.0.0.1:%s/' % server.server_port
        profile = args.profile_dir.resolve()
        profile.mkdir(parents=True, exist_ok=True)
        command = [str(executable), '--user-data-dir=' + str(profile), '--app=' + url,
                   '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
                   '--disable-extensions', '--disable-default-apps', '--window-size=1200,900']
        command.extend(args.browser_arg)
        thread = threading.Thread(target=server.serve_forever, kwargs={'poll_interval': .1}, name='daily10-http')
        thread.start()
        with open(os.devnull, 'r+b') as devnull:
            browser_startup = subprocess.STARTUPINFO()
            browser_startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            browser_startup.wShowWindow = 1
            browser = subprocess.Popen(command, stdin=devnull, stdout=devnull, stderr=devnull,
                                       creationflags=subprocess.CREATE_NO_WINDOW, startupinfo=browser_startup)
        session = {'pid': os.getpid(), 'browserPid': browser.pid, 'url': url,
                   'profile': str(profile), 'project': str(ROOT),
                   'consoleWindow': int(ctypes.windll.kernel32.GetConsoleWindow() or 0)}
        temporary = session_file.with_suffix('.tmp')
        temporary.write_text(json.dumps(session, ensure_ascii=False), encoding='utf-8')
        temporary.replace(session_file)
        logging.info('已启动专用浏览器，后台 PID=%s，浏览器 PID=%s', os.getpid(), browser.pid)
        # A separate persistent profile prevents reuse of an unrelated Chrome process.
        # Unlike page unload/heartbeats, this does not confuse refresh or navigation with exit.
        exit_code = browser.wait()
        logging.info('浏览器窗口已退出，代码=%s，正在停止本机服务', exit_code)
    finally:
        try:
            if server:
                if thread and thread.is_alive():
                    # Give close-time keepalive saves time to reach the HTTP server.
                    time.sleep(1)
                    server.shutdown()
                    thread.join()
                server.server_close()
        finally:
            session_file.unlink(missing_ok=True)
            lock.close()
            logging.info('本机服务已停止')


def main():
    parser = argparse.ArgumentParser(description='每日十题无窗口启动器')
    parser.add_argument('--port', type=int, default=8768)
    parser.add_argument('--db', type=Path, default=ROOT / 'data' / 'daily10.sqlite3')
    parser.add_argument('--runtime-dir', type=Path, default=ROOT / 'data' / 'desktop-runtime')
    parser.add_argument('--profile-dir', type=Path, default=ROOT / 'data' / 'browser-profile')
    parser.add_argument('--browser')
    parser.add_argument('--browser-arg', action='append', default=[], help=argparse.SUPPRESS)
    args = parser.parse_args()
    args.runtime_dir.mkdir(parents=True, exist_ok=True)
    handler = RotatingFileHandler(args.runtime_dir / 'desktop.log', maxBytes=2_000_000, backupCount=1, encoding='utf-8')
    logging.basicConfig(level=logging.INFO, handlers=[handler], format='%(asctime)s %(levelname)s %(message)s')
    if os.name != 'nt':
        raise RuntimeError('此启动入口用于 Windows。')
    run_app(args)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        logging.exception('启动失败')
        message(str(error))
        sys.exit(1)
