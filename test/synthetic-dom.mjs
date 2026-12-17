// Synthetic-DOM smoke test for @local/dsh-xuexitong
// Requires the plugin's dedicated Edge to be running (xuexitong_launch) on CDP port 9229.
// Run from the package root:  node test/synthetic-dom.mjs
import { chromium } from 'playwright-core';
import { apply } from '../lib/index.js';

const tools = {};
apply({ tools: { register(def) { tools[def.name] = def; } } });
console.log('tools:', Object.keys(tools).join(', '));

const html = String.raw`<!doctype html><html><head><meta charset="utf-8"><title>synthetic work page</title></head><body>
<div class="questionLi" data="q1" typename="单选题"><h3>1. (单选题) sample single</h3><input type="hidden" id="answerq1" value=""><div class="stem_answer">
<div class="answerBg" onclick="pickSingle(this,'q1')"><span data="A" class="choiceq1 num_option">A</span><div class="answer_p">alpha</div></div>
<div class="answerBg" onclick="pickSingle(this,'q1')"><span data="B" class="choiceq1 num_option">B</span><div class="answer_p">beta</div></div>
<div class="answerBg" onclick="pickSingle(this,'q1')"><span data="C" class="choiceq1 num_option">C</span><div class="answer_p">gamma</div></div>
<div class="answerBg" onclick="pickSingle(this,'q1')"><span data="D" class="choiceq1 num_option">D</span><div class="answer_p">delta</div></div>
</div></div>

<div class="questionLi" data="q2" typename="多选题"><h3>2. (多选题) sample multi</h3><input type="hidden" id="answerq2" value=""><div class="stem_answer">
<div class="answerBg" onclick="pickMulti(this,'q2')"><span data="A" class="choiceq2 num_option_dx">A</span><div class="answer_p">alpha</div></div>
<div class="answerBg" onclick="pickMulti(this,'q2')"><span data="B" class="choiceq2 num_option_dx">B</span><div class="answer_p">beta</div></div>
<div class="answerBg" onclick="pickMulti(this,'q2')"><span data="C" class="choiceq2 num_option_dx">C</span><div class="answer_p">gamma</div></div>
<div class="answerBg" onclick="pickMulti(this,'q2')"><span data="D" class="choiceq2 num_option_dx">D</span><div class="answer_p">delta</div></div>
</div></div>

<div class="questionLi" data="q3" typename="连线题"><h3>3. (连线题) sample matching</h3><input type="hidden" id="answerq3" value="[null]">
<div class="line_answer" data="q3">
<div class="line_answer_ct"><span class="line_option fl">1</span><strong class="selectBox fl"><p><span id="selectq3-1" class="connlineSelectq3" value="">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li><li><a href="javascript:;">D</a></li></ul></strong></div>
<div class="line_answer_ct"><span class="line_option fl">2</span><strong class="selectBox fl"><p><span id="selectq3-2" class="connlineSelectq3" value="">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li><li><a href="javascript:;">D</a></li></ul></strong></div>
<div class="line_answer_ct"><span class="line_option fl">3</span><strong class="selectBox fl"><p><span id="selectq3-3" class="connlineSelectq3" value="">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li><li><a href="javascript:;">D</a></li></ul></strong></div>
<div class="line_answer_ct"><span class="line_option fl">4</span><strong class="selectBox fl"><p><span id="selectq3-4" class="connlineSelectq3" value="">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li><li><a href="javascript:;">D</a></li></ul></strong></div>
</div></div>

<div class="questionLi" data="q4" typename="填空题"><h3>4. (填空题) sample text</h3><input type="hidden" id="answerq4" value=""><div class="stem_answer">
<div>1. first blank <input type="text" id="b1"></div><div>2. second blank <textarea id="b2"></textarea></div>
</div></div>

<div class="questionLi" data="q5" typename="排序题"><h3>5. (排序题) sample order</h3><input type="hidden" id="answerq5" value=""><div class="stem_answer"><div class="orderSelect" data="q5">
<strong class="selectBox fl order_box"><p><span class="sortSelectq5" value="-">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li></ul></strong>
<strong class="selectBox fl order_box"><p><span class="sortSelectq5" value="-">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li></ul></strong>
<strong class="selectBox fl order_box"><p><span class="sortSelectq5" value="-">-</span></p><ul class="options" style="display:none"><li><a href="javascript:;">A</a></li><li><a href="javascript:;">B</a></li><li><a href="javascript:;">C</a></li></ul></strong>
</div></div></div>

<div class="questionLi" data="q6" typename="填空题"><h3>6. (填空题) UEditor-like iframe</h3><input type="hidden" id="answerq6" value=""><div class="stem_answer"><div class="textDIV"><iframe id="ueditor_0" src="javascript:void(0)" style="width:600px;height:80px"></iframe></div></div></div>

<button id="submitBtn" onclick="document.body.insertAdjacentHTML('beforeend','<div id=popok onclick=doConfirm()>conf</div><p id=status>DIALOG</p>')">提交</button>
<script>
function pickSingle(box,qid){ const q=box.closest('.questionLi'); q.querySelectorAll('.num_option').forEach(s=>s.classList.remove('check_answer')); const s=box.querySelector('.num_option'); s.classList.add('check_answer'); document.getElementById('answer'+qid).value=s.textContent.trim(); }
function pickMulti(box,qid){ const q=box.closest('.questionLi'); const s=box.querySelector('.num_option_dx'); s.classList.toggle('check_answer_dx'); document.getElementById('answer'+qid).value=Array.from(q.querySelectorAll('.num_option_dx.check_answer_dx')).map(x=>x.textContent.trim()).join(''); }
document.querySelectorAll('.line_answer .selectBox p').forEach(p=>p.addEventListener('click',()=>{ const ul=p.parentElement.querySelector('ul.options'); if(ul) ul.style.display='block'; }));
document.querySelectorAll('.line_answer ul.options li').forEach(li=>li.addEventListener('click',()=>{ const box=li.closest('.selectBox'); const sp=box.querySelector('span[id^="select"]'); sp.textContent=li.textContent.trim(); sp.setAttribute('value',li.textContent.trim()); box.querySelector('ul.options').style.display='none'; const q=li.closest('.questionLi'); const qid=q.getAttribute('data'); const arr=Array.from(q.querySelectorAll('.line_answer_ct')).map(ct=>({name:ct.querySelector('.line_option').textContent.trim(),content:ct.querySelector('span[id^="select"]').textContent.trim()})); document.getElementById('answer'+qid).value=JSON.stringify(arr); }));
document.querySelectorAll('.orderSelect .order_box p').forEach(p=>p.addEventListener('click',()=>{ const ul=p.parentElement.querySelector('ul.options'); if(ul) ul.style.display='block'; }));
document.querySelectorAll('.orderSelect ul.options li').forEach(li=>li.addEventListener('click',()=>{ const box=li.closest('.order_box'); const sp=box.querySelector('span[class^="sortSelect"]'); sp.textContent=li.textContent.trim(); box.querySelector('ul.options').style.display='none'; const q=li.closest('.questionLi'); const qid=q.getAttribute('data'); const str=Array.from(q.querySelectorAll('.orderSelect .order_box span[class^="sortSelect"]')).map(s=>s.textContent.trim()).join(''); document.getElementById('answer'+qid).value= str.includes('-') ? '' : str; }));
const ifr=document.getElementById('ueditor_0'); ifr.addEventListener('load',()=>{ try{ const d=ifr.contentDocument; d.body.contentEditable='true'; d.body.innerHTML='<p></p>'; }catch(e){} });
window.UE={instants:{}};
function doConfirm(){ document.getElementById('status').textContent='SUBMITTED_OK'; document.getElementById('popok').remove(); }
</script></body></html>`;

const b = await chromium.connectOverCDP('http://127.0.0.1:9229');
const ctx = b.contexts()[0];
for (const old of ctx.pages()) { if (old.url().startsWith('data:text/html')) await old.close().catch(()=>{}); }
const p = await ctx.newPage();
await p.route('**/*', route => route.fulfill({ body: html, contentType: 'text/html; charset=utf-8' }));
await p.goto('https://mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?test=1');
await p.waitForTimeout(800);
// find this page's index in a fresh connection list (should match plugin's view)
const pages = ctx.pages();
let idx = -1;
for (let i = 0; i < pages.length; i++) {
  try { const s = await tools.xuexitong_state.execute({ page: i }); if (s.total === 6) { idx = i; break; } } catch {}
}
console.log('test page index', idx, 'of', pages.length);
if (idx < 0) { console.log('cannot locate test page'); process.exit(1); }

// 1) state before
let st = await tools.xuexitong_state.execute({ page: idx });
console.log('state before:', st.total, 'answered', st.answered, 'unanswered', st.unanswered.join(','));
console.log(st.questions.map(q => `${q.q}:${q.type}:${q.mode}:${q.answered}`).join(' | '));

// 2) submit guard test — expect throw
let guard = 'NO_THROW';
try { await tools.xuexitong_submit.execute({ page: idx }); } catch (e) { guard = 'THREW: ' + e.message.slice(0, 120); }
console.log('guard:', guard);

// 3) answer all
const ans = ['C', 'AC', 'B,D,A,C', 'hello world|second answer', 'B,C,A', 'editor text for q6'];
const rep = await tools.xuexitong_answer.execute({ page: idx, answers: ans });
console.log('answer report:', JSON.stringify(rep.report).slice(0, 1200));
console.log('answered', rep.answered, 'of', rep.groups);

// 4) state after
st = await tools.xuexitong_state.execute({ page: idx });
console.log('state after:', st.answered, 'of', st.total, 'unanswered', st.unanswered.join(','));
for (const q of st.questions) console.log(' ', q.q, q.type, '| answered=', q.answered, '| picked=', q.picked, '| raw=', q.raw.slice(0,90));

// 5) submit for real (synthetic)
const sub = await tools.xuexitong_submit.execute({ page: idx, waitMs: 600 });
console.log('submit result:', sub.confirmed, '| status:', await p.locator('#status').innerText().catch(()=>'(none)'), '| preflight', JSON.stringify(sub.preflight));

await p.close().catch(()=>{});
process.exit(0);


