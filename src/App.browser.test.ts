import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
test('production workspace: panel persistence, A/B switching, uploads, citations, quiz and preferences',
  { skip: !existsSync(chrome) || !existsSync('dist/index.html'), timeout: 45000 }, async () => {
    const script = `<script>
const calls=[];const checks=[];
const check=(value,label)=>{if(!value)throw Error(label);checks.push(label);};
window.fetch=async(url,init)=>String(url).includes('/api/status')?new Response(JSON.stringify({apiKeyConfigured:false,model:'mock'}),{headers:{'content-type':'application/json'}}):new Promise(resolve=>calls.push({snapshot:JSON.parse(init.body).snapshot,resolve}));
const wait=async predicate=>{for(let n=0;n<1000;n++){if(predicate())return;await new Promise(r=>setTimeout(r,5));}throw Error('Timed out: '+predicate.toString());};
const button=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===text||Array.from(b.querySelectorAll('span')).some(s=>s.textContent.trim()===text));
const setValue=(element,value)=>{Object.getOwnPropertyDescriptor(element instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype,'value').set.call(element,value);element.dispatchEvent(new Event('input',{bubbles:true}));};
const disk=()=>JSON.parse(localStorage.getItem('studymate_tutor_sessions_v1'));
const send=async text=>{await new Promise(r=>setTimeout(r,50));setValue(document.querySelector('textarea[aria-label="Message StudyMate"]'),text);await wait(()=>!document.querySelector('[aria-label="Send Query"]').disabled);document.querySelector('[aria-label="Send Query"]').click();};
const finish=(i,answer)=>calls[i].resolve(new Response(JSON.stringify({route:'general',answer,citations:[],isGroundingVerified:false}),{headers:{'content-type':'application/json'}}));
const directionField=label=>{const target=Array.from(document.querySelectorAll('[data-testid="learning-direction-panel"] label')).find(el=>el.textContent.trim().startsWith(label));return document.getElementById(target.htmlFor);};
async function run(){
 await wait(()=>document.querySelector('[aria-label="Send Query"]'));
 await wait(()=>document.querySelector('[data-testid="learning-direction-panel"]'));await new Promise(r=>setTimeout(r,50));
 setValue(directionField('Learning objective'),'Understand inheritance');await wait(()=>!button('Save Direction').disabled);button('Save Direction').click();
 await wait(()=>disk().some(s=>s.learningDirection.objective==='Understand inheritance'&&s.messages.length===0));check(true,'mounted panel persists direction before chat');
 await send('Question A');await wait(()=>calls.length===1);const a=disk().find(s=>s.title==='Question A').id;
 check(calls[0].snapshot.direction.objective==='Understand inheritance','Gemini envelope carries explicit panel direction');
 document.querySelector('[aria-label="New Chat"]').click();await new Promise(r=>setTimeout(r,50));
 check(directionField('Learning objective').value==='','new conversation resets panel draft');
 await send('Question B');await wait(()=>calls.length===2);const b=disk().find(s=>s.title==='Question B').id;
 finish(1,'Answer B');finish(0,'Answer A');await wait(()=>disk().find(s=>s.id===a).messages.length===2&&disk().find(s=>s.id===b).messages.length===2);
 check(disk().find(s=>s.id===a).messages.at(-1).text==='Answer A','App routes inactive A completion correctly');
 check(document.querySelector('article')?.textContent.includes('Question B'),'App stays on B after A completion');
 document.querySelector('#studio-tab-library').click();
 await wait(()=>Array.from(document.querySelectorAll('button p')).some(p=>p.textContent==='Question A'));
 Array.from(document.querySelectorAll('button p')).find(p=>p.textContent==='Question A').closest('button').click();
 await wait(()=>Array.from(document.querySelectorAll('article')).some(e=>e.textContent.includes('Answer A')));check(true,'history selection restores A transcript');
 await wait(()=>directionField('Learning objective').value==='Understand inheritance');check(true,'history selection restores panel direction');
 document.querySelector('[aria-label="New Chat"]').click();await wait(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Paste Notes')));
 Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Paste Notes')).click();
 await wait(()=>document.querySelector('textarea[rows="6"]'));setValue(document.querySelector('input[placeholder^="e.g. Professor"]'),'Inheritance Notes');setValue(document.querySelector('textarea[rows="6"]'),'Inheritance allows a child class to reuse and extend a parent class. A subclass inherits accessible members from its superclass. Method overriding replaces inherited behavior in a child class.');
 await new Promise(r=>setTimeout(r,10));button('Add to Sources').click();await wait(()=>JSON.parse(localStorage.getItem('studymate_materials')||'[]').length===1);
 const material=JSON.parse(localStorage.getItem('studymate_materials'))[0];check(material.chunks.length>0,'pasted upload extracts real chunks');
 await wait(()=>button('Deselect All'));button('Deselect All').click();await wait(()=>disk().some(s=>s.sourceScope?.selectedMaterialIds.length===0&&s.messages.length===0));check(true,'source controls persist empty selection');
 button('Select All').click();await wait(()=>disk().some(s=>s.messages.length===0&&s.sourceScope?.selectedMaterialIds.includes(material.id)));
 button('Grounded Study').click();await new Promise(r=>setTimeout(r,30));await send('Explain inheritance');await wait(()=>calls.length===3);
 check(calls[2].snapshot.mode==='grounded_study'&&calls[2].snapshot.sourceScope.selectedMaterialIds.includes(material.id),'Grounded Study uses the session source selection');
 const chunk=material.chunks[0];calls[2].resolve(new Response(JSON.stringify({route:'grounded',answer:'Inheritance reuses parent behavior [PASSAGE 1].',isGroundingVerified:true,citations:[{id:'browser-cite',chunkId:chunk.id,materialId:material.id,materialTitle:material.title,anchorLabel:chunk.anchorLabel,sectionHeading:chunk.sectionHeading,excerpt:chunk.extractedText,relevanceScore:0.9}]}),{headers:{'content-type':'application/json'}}));
 await wait(()=>document.querySelector('button[title^="Inspect citation from"]'));document.querySelector('button[title^="Inspect citation from"]').click();
 await wait(()=>document.querySelector('[role="dialog"]'));check(document.querySelector('[role="dialog"]').textContent.includes('Inheritance'),'grounded citation opens extracted source inspector');document.querySelector('[aria-label="Close dialog"]').click();
 document.querySelector('#studio-tab-quizzes').click();
 await wait(()=>document.querySelector('[title="Start Docked in Sidebar"]')||Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Take a Concept Quiz')));
 const quiz=document.querySelector('[title="Start Docked in Sidebar"]')||Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes('Take a Concept Quiz'));quiz.click();
 await wait(()=>document.querySelector('[title="Exit Quiz"]'));check(true,'quiz launches from selected uploaded notes');
 for(let step=0;step<12&&!JSON.parse(localStorage.getItem('studymate_attempts')||'[]').length;step++){
   const option=document.getElementById('quiz-option-0')||document.getElementById('floating-quiz-option-0');check(Boolean(option),'quiz option is available');option.click();
   await wait(()=>!(document.getElementById('check-answer-btn')||document.getElementById('floating-check-answer-btn')).disabled);
   (document.getElementById('check-answer-btn')||document.getElementById('floating-check-answer-btn')).click();
   await wait(()=>document.getElementById('next-question-btn')||document.getElementById('floating-next-question-btn'));
   (document.getElementById('next-question-btn')||document.getElementById('floating-next-question-btn')).click();await new Promise(r=>setTimeout(r,15));
 }
 check(JSON.parse(localStorage.getItem('studymate_attempts')||'[]')[0]?.totalQuestions>0,'quiz completion persists an attempt');
 document.querySelector('[title="Exit Quiz"]').click();document.querySelector('[title="Tune Tutor Persona & Settings"]').click();
 await wait(()=>button('Save Preferences'));button('Save Preferences').click();await wait(()=>localStorage.getItem('studymate_tutor_preferences'));check(true,'tutor preference save remains operational');
 const result=document.createElement('pre');result.id='result';result.textContent='PASS '+JSON.stringify(checks);document.body.append(result);
}
addEventListener('DOMContentLoaded',()=>void run().catch(error=>{const result=document.createElement('pre');result.id='result';result.textContent='FAIL '+error.message+' checks='+JSON.stringify(checks)+' stack='+error.stack;document.body.append(result);}));
</script>`;
    const root = path.resolve('dist');
    const server = createServer(async (req, res) => {
      try {
        const file = path.resolve(root, '.' + (req.url === '/' ? '/index.html' : req.url || '/index.html'));
        if (!file.startsWith(root + path.sep)) { res.statusCode = 403; res.end(); return; }
        const data = await readFile(file);
        res.setHeader('Content-Type', file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'application/octet-stream');
        res.end(file.endsWith('.html') ? data.toString().replace('<head>', '<head>' + script) : data);
      } catch { res.statusCode = 404; res.end(); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address(); assert.ok(address && typeof address !== 'string');
    const profile = await mkdtemp(path.join(tmpdir(), 'studymate-app-test-'));
    try {
      const { stdout } = await promisify(execFile)(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--disable-extensions', '--disable-gpu', '--window-size=1440,1000', `--user-data-dir=${profile}`,
        '--virtual-time-budget=20000', '--dump-dom', `http://127.0.0.1:${address.port}`], { timeout: 35000, maxBuffer: 3_000_000 });
      assert.ok(/id="result">PASS /.test(stdout), stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1] || stdout.slice(-1500));
      console.log(stdout.match(/<pre id="result">([^<]+)<\/pre>/)?.[1]);
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      const resolved = path.resolve(profile);
      if (path.dirname(resolved) === path.resolve(tmpdir()) && path.basename(resolved).startsWith('studymate-app-test-'))
        await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  });
