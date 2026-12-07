import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const CHROME_PATH = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
export const hasChrome = existsSync(CHROME_PATH);

/** Isolated real Chrome profile and loopback server. No product dependencies. */
export async function withBrowserPage<T>(bundle: string, css: string, run: (page: {
  evaluate: <R>(expression: string) => Promise<R>;
  send: (method: string, params?: Record<string, unknown>) => Promise<any>;
  url: string;
}) => Promise<T>): Promise<T> {
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', req.url === '/bundle.js' ? 'text/javascript' : req.url === '/style.css' ? 'text/css' : 'text/html');
    res.end(req.url === '/bundle.js' ? bundle : req.url === '/style.css' ? css
      : '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/bundle.js"></script>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Browser test server failed');
  const url = `http://127.0.0.1:${address.port}`;
  const profile = await mkdtemp(path.join(tmpdir(), 'studymate-panel-test-'));
  const chrome = spawn(CHROME_PATH, ['--headless=new', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-extensions', '--disable-gpu', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore', windowsHide: true });
  let socket: WebSocket | undefined;
  let spawnError: Error | undefined;
  chrome.on('error', error => { spawnError = error; });
  try {
    let port = '';
    const deadline = Date.now() + 15000;
    while (!port && Date.now() < deadline) {
      if (spawnError) throw spawnError;
      try { port = (await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]; }
      catch { await new Promise(resolve => setTimeout(resolve, 30)); }
    }
    if (!port) throw new Error('Chrome debugging endpoint did not start');
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json() as Array<{ type: string; webSocketDebuggerUrl: string }>;
    const target = targets.find(entry => entry.type === 'page');
    if (!target) throw new Error('Chrome page is unavailable');
    socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise<void>((resolve, reject) => { socket!.addEventListener('open', () => resolve(), { once: true });
      socket!.addEventListener('error', () => reject(new Error('Chrome connection failed')), { once: true }); });
    let serial = 0;
    const pending = new Map<number, { resolve: (value: any) => void; reject: (reason: Error) => void }>();
    socket.addEventListener('message', event => {
      const message = JSON.parse(String(event.data));
      const request = pending.get(message.id);
      if (!request) return;
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error.message)); else request.resolve(message.result);
    });
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<any>((resolve, reject) => {
      const id = ++serial;
      pending.set(id, { resolve, reject });
      socket!.send(JSON.stringify({ id, method, params }));
    });
    await send('Runtime.enable');
    await send('Page.enable');
    const evaluate = async <R>(expression: string): Promise<R> => {
      const response = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
      if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
      return response.result.value as R;
    };
    return await run({ evaluate, send, url });
  } finally {
    socket?.close();
    if (chrome.exitCode === null && !spawnError) {
      const exited = new Promise<void>(resolve => chrome.once('exit', () => resolve()));
      chrome.kill();
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    const resolved = path.resolve(profile);
    if (path.dirname(resolved) === path.resolve(tmpdir()) && path.basename(resolved).startsWith('studymate-panel-test-'))
      await rm(resolved, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
