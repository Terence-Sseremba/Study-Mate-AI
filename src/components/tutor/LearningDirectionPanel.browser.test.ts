import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { build } from 'esbuild';
import { existsSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { hasChrome, withBrowserPage } from '../../test/browser.ts';

const initialize = `
window.waitUntil = async predicate => { for(let i=0;i<500;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10));}throw Error('Browser condition timed out: '+predicate); };
window.panel = () => document.querySelector('[data-testid="learning-direction-panel"]');
window.field = label => {const element=Array.from(panel().querySelectorAll('label')).find(el=>el.textContent.trim().startsWith(label));return document.getElementById(element.htmlFor);};
window.edit = (label,value) => {const element=field(label);Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));};
window.panelButton = text => Array.from(panel().querySelectorAll('button')).find(el=>el.textContent.trim()===text);
window.h = window.sessionPanelHarness;
`;

for (const width of [320, 400]) test(`real Chrome panel at ${width}px: Core persistence, partial saves, conflicts, switching and keyboard access`,
  { skip: !hasChrome || !existsSync('dist/index.html'), timeout: 60000 }, async () => {
    const bundle = await build({ bundle: true, write: false, platform: 'browser', format: 'iife',
      define: { 'process.env.NODE_ENV': '"development"' },
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
import React,{useEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {useTutorSessions} from './src/hooks/useTutorSessions';
import {LearningDirectionPanel} from './src/components/tutor/LearningDirectionPanel';
import {DEFAULT_TUTOR_PREFERENCES} from './src/lib/storage';
const h=window.sessionPanelHarness={nonce:crypto.randomUUID(),api:null,calls:[],requests:[],mode:'none',blocked:false,resolveSave:null};
const originalSet=Storage.prototype.setItem;
Storage.prototype.setItem=function(key,value){if(h.blocked)throw new DOMException('Test quota failure','QuotaExceededError');return originalSet.call(this,key,value);};
window.fetch=(url,init)=>new Promise(resolve=>h.requests.push({snapshot:JSON.parse(init.body).snapshot,resolve}));
function Harness(){
 const api=useTutorSessions([],DEFAULT_TUTOR_PREFERENCES,'Browser learner');
 useEffect(()=>{h.api=api;});
 const onChange=async input=>{
   h.calls.push(structuredClone(input));
   if(h.mode==='delay-next'){h.mode='none';await new Promise(resolve=>{h.resolveSave=resolve;});}
   if(h.mode==='patch-storage'&&input.action.type==='patch'){
     h.mode='none';h.blocked=true;try{return await api.coordinator.changeDirection(input);}finally{h.blocked=false;}
   }
   if(h.mode==='conflict-next'){
     h.mode='none';await api.coordinator.changeDirection({...input,action:{type:'patch',patch:{context:'External context'}}});
   }
   return api.coordinator.changeDirection(input);
 };
 return <LearningDirectionPanel key={api.active.id} {...api.directionPanelProps} onChange={onChange}/>;
}
createRoot(document.getElementById('root')).render(<React.StrictMode><Harness/></React.StrictMode>);
` } });
    const cssFile = (await readdir('dist/assets')).find(file => file.endsWith('.css'))!;
    const css = await readFile(`dist/assets/${cssFile}`, 'utf8');
    await withBrowserPage(bundle.outputFiles[0].text, css, async page => {
      await page.send('Emulation.setDeviceMetricsOverride', { width, height: 1100, deviceScaleFactor: 1, mobile: true });
      await page.send('Page.navigate', { url: page.url });
      const ready = async (previousNonce?: string) => {
        for (let i = 0; i < 500; i++) {
          try { if (await page.evaluate<boolean>(`Boolean(window.sessionPanelHarness?.api && window.sessionPanelHarness.nonce !== ${JSON.stringify(previousNonce || '')})`)) return; }
          catch { /* navigation can replace the execution context */ }
          await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error('React harness did not initialize');
      };
      await ready();
      await page.evaluate(initialize);
      const layout = await page.evaluate<{ width: number; overflow: boolean; columns: number }>(`({width:innerWidth,overflow:panel().scrollWidth>panel().clientWidth,
        columns:getComputedStyle(panel().querySelector('[role="group"]')).gridTemplateColumns.split(' ').length})`);
      assert.equal(layout.width, width);
      assert.equal(layout.overflow, false);
      assert.equal(layout.columns, width === 320 ? 1 : 2);

      // Trusted Chrome input/key events exercise the actual keyboard path.
      await page.evaluate(`field('Learning objective').focus()`);
      await page.send('Input.insertText', { text: 'First goal' });
      const key = async (name: string, code: string, keyCode: number) => {
        await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code, windowsVirtualKeyCode: keyCode,
          nativeVirtualKeyCode: keyCode, ...(name === 'Enter' ? { text: '\r', unmodifiedText: '\r' } : {}) });
        await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: keyCode, nativeVirtualKeyCode: keyCode });
      };
      await key('Tab', 'Tab', 9);
      assert.match(await page.evaluate<string>('document.activeElement.textContent'), /Explain/);
      await key('ArrowRight', 'ArrowRight', 39);
      assert.match(await page.evaluate<string>('document.activeElement.textContent'), /Step by step/);
      await key('Enter', 'Enter', 13);
      await page.evaluate(`(async()=>{await waitUntil(()=>document.activeElement.getAttribute('aria-pressed')==='true');})()`);
      assert.equal(await page.evaluate('document.activeElement.getAttribute("aria-pressed")'), 'true');
      await page.evaluate(`edit('Learner context','First context');edit('Explanation adjustment','Use examples');`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>panel().querySelector('[data-testid="saved-status"]'));})()`);
      const a = await page.evaluate<string>('h.api.active.id');
      const saved = await page.evaluate<any>('h.api.active.learningDirection');
      assert.equal(saved.objective, 'First goal');
      assert.equal(saved.context, 'First context');
      assert.equal(saved.assistance, 'step_by_step');
      assert.equal(await page.evaluate('JSON.parse(localStorage.getItem("studymate_tutor_sessions_v1")).find(s=>s.id===h.api.active.id).learningDirection.context'), 'First context');
      await page.evaluate(`edit('Learning objective','First goal   ')`);
      assert.equal(await page.evaluate('field("Learner context").value'), 'First context', 'whitespace edits do not replace the objective');

      // A new objective visibly clears old dependent fields. Fail the patch only.
      await page.evaluate(`edit('Learning objective','Replacement goal')`);
      await page.evaluate(`(async()=>{await waitUntil(()=>field('Learner context').value==='');edit('Learner context','Remaining draft');h.mode='patch-storage';})()`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>panel().querySelector('[data-testid="storage-error-status"]'));})()`);
      assert.equal(await page.evaluate('h.api.active.learningDirection.objective'), 'Replacement goal');
      assert.equal(await page.evaluate('h.api.active.learningDirection.context'), null);
      assert.equal(await page.evaluate('field("Learner context").value'), 'Remaining draft');
      assert.equal(await page.evaluate('Boolean(panel().querySelector("[data-testid=saved-status]"))'), false);
      assert.match(await page.evaluate<string>('panel().querySelector("[data-testid=storage-error-status]").textContent'), /Remaining edits are unsaved/);
      const partialRevision = await page.evaluate<number>('h.api.active.learningDirection.revision');
      await page.evaluate(`(async()=>{panelButton('Retry Save').click();await waitUntil(()=>h.api.active.learningDirection.context==='Remaining draft');})()`);
      const lastMutation = await page.evaluate<any>('h.calls.at(-1)');
      assert.equal(lastMutation.action.type, 'patch');
      assert.equal(lastMutation.expectedRevision, partialRevision);

      // Revision conflict preserves the draft and retries against the latest Core value.
      await page.evaluate(`edit('Learner context','Conflict draft');h.mode='conflict-next';`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>panel().querySelector('[data-testid="conflict-status"]'));})()`);
      assert.equal(await page.evaluate('field("Learner context").value'), 'Conflict draft');
      assert.equal(await page.evaluate('h.api.active.learningDirection.context'), 'External context');
      const conflictRevision = await page.evaluate<number>('h.api.active.learningDirection.revision');
      await page.evaluate(`(async()=>{panelButton('Retry Save').click();await waitUntil(()=>h.api.active.learningDirection.context==='Conflict draft');})()`);
      assert.equal(await page.evaluate('h.calls.at(-1).expectedRevision'), conflictRevision);

      // Delayed A callbacks cannot touch B or run A's follow-up patch after switching.
      await page.evaluate(`edit('Learning objective','Delayed A goal')`);
      await page.evaluate(`(async()=>{await waitUntil(()=>field('Learner context').value==='');edit('Learner context','A only');h.mode='delay-next';})()`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>h.resolveSave);h.api.coordinator.newSession();})()`);
      await page.evaluate(`(async()=>{await waitUntil(()=>panel().dataset.sessionId!==${JSON.stringify(a)});await waitUntil(()=>field('Learning objective').value==='');})()`);
      const b = await page.evaluate<string>('h.api.active.id');
      await page.evaluate(`edit('Learning objective','B goal')`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>h.api.active.learningDirection.objective==='B goal');h.resolveSave();await waitUntil(()=>h.api.coordinator.getSnapshot().sessions.find(s=>s.id===${JSON.stringify(a)}).learningDirection.objective==='Delayed A goal');})()`);
      assert.equal(await page.evaluate('h.api.active.learningDirection.objective'), 'B goal');
      assert.equal(await page.evaluate('field("Learning objective").value'), 'B goal');
      assert.equal(await page.evaluate(`h.calls.filter(c=>c.sessionId===${JSON.stringify(a)}).at(-1).action.type`), 'replace_objective');
      assert.equal(await page.evaluate(`h.api.coordinator.getSnapshot().sessions.find(s=>s.id===${JSON.stringify(a)}).learningDirection.context`), null);

      // Pending generation uses its old direction and does not disable explicit edits.
      await page.evaluate(`void h.api.send('Pending B question')`);
      await page.evaluate(`(async()=>{await waitUntil(()=>h.requests.length===1);await waitUntil(()=>panel().querySelector('[data-testid="pending-generation-notice"]'));edit('Learning objective','B next goal');})()`);
      await page.evaluate(`(async()=>{await waitUntil(()=>!panelButton('Save Direction').disabled);panelButton('Save Direction').click();await waitUntil(()=>h.api.active.learningDirection.objective==='B next goal');})()`);
      assert.equal(await page.evaluate('h.requests[0].snapshot.direction.objective'), 'B goal');
      const nonce = await page.evaluate<string>('h.nonce');
      await page.send('Page.reload');
      await ready(nonce);
      await page.evaluate(initialize);
      assert.equal(await page.evaluate('h.requests.length'), 0);
      await page.evaluate(`h.api.coordinator.select(${JSON.stringify(b)})`);
      await page.evaluate(`(async()=>{await waitUntil(()=>panel().dataset.sessionId===${JSON.stringify(b)});await waitUntil(()=>field('Learning objective').value==='B next goal');})()`);
      assert.equal(await page.evaluate('h.api.requests.at(-1).status'), 'interrupted');
      assert.equal(await page.evaluate('h.requests.length'), 0);
      await page.evaluate(`panelButton('Clear').click()`);
      await page.evaluate(`(async()=>{await waitUntil(()=>h.api.active.learningDirection.objective===null);})()`);
      assert.equal(await page.evaluate('h.api.active.learningDirection.assistance'), null);
      console.log(`Chrome ${width}px: layout, keyboard, persistence, partial-save retry, conflict recovery, stale callbacks, pending direction, reload and clear verified`);
    });
  });
