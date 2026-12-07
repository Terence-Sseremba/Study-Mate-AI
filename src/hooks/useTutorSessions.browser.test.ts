import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';

test('React StrictMode + real browser localStorage: A/B ownership, direction persistence and actual reload recovery',
  { skip: !existsSync(chrome), timeout: 45000 }, async () => {
    const bundle = await build({ bundle: true, write: false, platform: 'browser', format: 'iife',
      define: { 'process.env.NODE_ENV': '"development"' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { useTutorSessions } from './src/hooks/useTutorSessions';
import { DEFAULT_TUTOR_PREFERENCES } from './src/lib/storage';
const checks = [];
const check = (condition, label) => { if (!condition) throw Error(label); checks.push(label); };
const calls = [];
window.fetch = async (url, init) => new Promise(resolve => calls.push({ body: JSON.parse(init.body), resolve }));
let api;
function Harness() {
  const value = useTutorSessions([], DEFAULT_TUTOR_PREFERENCES, 'Browser learner');
  useEffect(() => { api = value; });
  return <div>{value.active.id}: {value.active.messages.map(m => m.text).join('|')}</div>;
}
const wait = async predicate => { for(let n=0;n<500;n++){if(predicate())return;await new Promise(r=>setTimeout(r,5));} throw Error('Browser condition timed out'); };
const finish = (index, answer) => calls[index].resolve(new Response(JSON.stringify({ route:'general', answer, citations:[], isGroundingVerified:false }), {headers:{'content-type':'application/json'}}));
const disk = () => JSON.parse(localStorage.getItem('studymate_tutor_sessions_v1'));
createRoot(document.getElementById('root')).render(<React.StrictMode><Harness /></React.StrictMode>);
async function run() {
  await wait(()=>api);
  if (!localStorage.getItem('browser-test-stage')) {
    const a = api.active.id;
    const saved = await api.directionPanelProps.onChange({sessionId:a,expectedRevision:0,action:{type:'replace_objective',objective:'Learn algebra'}});
    check(saved.ok && disk().find(s=>s.id===a).learningDirection.objective==='Learn algebra','direction persists before messages');
    const sendA = api.coordinator.send(a,'Question A',DEFAULT_TUTOR_PREFERENCES,'Browser learner');
    await wait(()=>calls.length===1);
    const b = api.coordinator.newSession();
    await wait(()=>api.active.id===b);
    const sendB = api.send('Question B');
    await wait(()=>calls.length===2);
    finish(1,'Answer B'); await sendB;
    finish(0,'Answer A'); await sendA;
    check(disk().find(s=>s.id===a).messages.at(-1).text==='Answer A','inactive A owns its answer');
    check(disk().find(s=>s.id===b).messages.at(-1).text==='Answer B','B owns its answer');
    check(api.coordinator.getSnapshot().activeSessionId===b,'completion does not switch active conversation');
    api.coordinator.select(a);
    await wait(()=>api.active.id===a);
    check(api.directionPanelProps.value.objective==='Learn algebra','selection restores direction');
    void api.coordinator.send(a,'Pending at reload',DEFAULT_TUTOR_PREFERENCES,'Browser learner');
    await wait(()=>calls.length===3);
    check(disk().find(s=>s.id===a).lifecycle.requests.at(-1).status==='pending','pending is durable before dispatch');
    localStorage.setItem('browser-test-a',a);
    localStorage.setItem('browser-test-checks',JSON.stringify(checks));
    localStorage.setItem('browser-test-stage','reload');
    location.reload(); return;
  }
  const a = localStorage.getItem('browser-test-a');
  const session = api.coordinator.getSnapshot().sessions.find(s=>s.id===a);
  check(session.learningDirection.objective==='Learn algebra','actual reload restores explicit direction');
  check(session.lifecycle.requests.at(-1).status==='interrupted','actual reload interrupts pending metadata');
  check(calls.length===0,'StrictMode and reload do not replay requests');
  check(disk().find(s=>s.id===a).lifecycle.requests.at(-1).status==='interrupted','recovered status is saved in browser');
  const retry = api.coordinator.retry(a,session.lifecycle.requests.at(-1).requestId);
  await wait(()=>calls.length===1);
  check(calls[0].body.snapshot.question==='Pending at reload','retry uses original question');
  finish(0,'Recovered answer'); await retry;
  check(disk().find(s=>s.id===a).messages.filter(m=>m.text==='Pending at reload').length===1,'retry does not duplicate user message');
  const result=document.createElement('pre');result.id='result';result.textContent='PASS '+JSON.stringify([...JSON.parse(localStorage.getItem('browser-test-checks')), ...checks]);document.body.append(result);
}
void run().catch(error=>{const result=document.createElement('pre');result.id='result';result.textContent='FAIL '+error.message;document.body.append(result);});
` } });
    const script = bundle.outputFiles[0].text;
    const server = createServer((req, res) => {
      res.setHeader('Content-Type', req.url === '/bundle.js' ? 'text/javascript' : 'text/html');
      res.end(req.url === '/bundle.js' ? script : '<!doctype html><div id="root"></div><script src="/bundle.js"></script>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    const profile = await mkdtemp(path.join(tmpdir(), 'studymate-browser-test-'));
    try {
      const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-extensions', '--disable-gpu', `--user-data-dir=${profile}`,
        '--virtual-time-budget=15000', '--dump-dom', `http://127.0.0.1:${address.port}`], { timeout: 35000, maxBuffer: 2_000_000 });
      assert.match(stdout, /id="result">PASS /, stdout.slice(-2000));
      console.log(stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      const resolved = path.resolve(profile);
      if (path.dirname(resolved) === path.resolve(tmpdir()) && path.basename(resolved).startsWith('studymate-browser-test-'))
        await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  });
