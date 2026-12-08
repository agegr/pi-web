import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { alias: { "server-only": createRequire(import.meta.url).resolve("next/dist/compiled/server-only/empty.js") } });
const { baiduThinkingSign, requestBaiduThinking, createBaiduThinkingQueue } = await jiti.import("./baidu-thinking-translation.ts");
const config = { appId: "test-app", secret: "test-secret" };
const text = "Think café + 🚀 & more.";
const ok = (translation = "译文") => ({ translation });
const unavailable = { error: "unavailable" };

test("signs the official apple vector and raw UTF-8 q rather than the encoded request", async () => {
  assert.equal(baiduThinkingSign("2015063000000001", "apple", "1435660288", "12345678"), "f89f9594663708c1605f3d736d01d2d4");
  assert.equal(baiduThinkingSign(config.appId, text, "test-salt", config.secret), "f5f2d3c3fe4bcc4af7470098154b9046");
  assert.deepEqual(await requestBaiduThinking(text, config, async (url, init) => {
    assert.equal(url, "https://fanyi-api.baidu.com/api/trans/vip/translate");
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.cache, "no-store");
    assert.ok(init.body instanceof URLSearchParams);
    const { q, from, to, appid, salt, sign } = Object.fromEntries(init.body);
    assert.deepEqual({ q, from, to, appid }, { q: text, from: "en", to: "zh", appid: config.appId });
    assert.match(salt, /^[a-f0-9]{32}$/);
    assert.equal(sign, baiduThinkingSign(appid, q, salt, config.secret));
    assert.match(init.body.toString(), /caf%C3%A9\+%2B\+%F0%9F%9A%80\+%26/);
    return Response.json({ from, to, trans_result: [{ src: q, dst: "译文" }] });
  }), ok());
});

test("redirects, timeout, oversized streams, malformed results and upstream error text are refused", async () => {
  const responses = [
    () => Response.redirect("http://localhost/forbidden"),
    () => Object.defineProperty(Response.json({ trans_result: [{ src: text, dst: "译" }] }), "redirected", { value: true }),
    () => new Response("test-secret <html>"),
    () => new Response("x".repeat(65_537)),
    () => Response.json({ error_code: "54003", error_msg: `${text} test-secret` }),
    () => Response.json({ trans_result: [] }),
    () => Response.json({ trans_result: [{ src: "other", dst: "译" }] }),
    () => Response.json({ trans_result: [{ src: text, dst: " " }] }),
    () => Response.json({ trans_result: [{ src: text, dst: "太".repeat(180) }] }),
    () => Response.json({ trans_result: [{ src: text, dst: 12 }] }),
  ];
  for (const response of responses) assert.deepEqual(await requestBaiduThinking(text, config, async () => response()), unavailable);
  const keepAlive = delay(25);
  assert.deepEqual(await requestBaiduThinking(text, config, async () => new Response(new ReadableStream({})), 10), unavailable);
  assert.deepEqual(await requestBaiduThinking(text, config, async (_url, { signal }) =>
    new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("test-secret")), { once: true })), 10), unavailable);
  await keepAlive;
  assert.deepEqual(await requestBaiduThinking(text, config, async () => { throw new Error("test-secret"); }), unavailable);
});

const background = () => new AbortController().signal;

async function tick(t, ms) { t.mock.timers.tick(ms); for (let i = 0; i < 15; i++) await Promise.resolve(); }
function clock(t) { t.mock.timers.enable({ apis: ["setTimeout", "Date"] }); }

test('admits ten reservations plus four overflow, peaks at ten, spaces all starts', async t => {
  clock(t);
  let count = 0, peak = 0;
  const starts = [], release = [];
  const queue = createBaiduThinkingQueue(value => {
    starts.push([value, Date.now()]); peak = Math.max(peak, ++count);
    return new Promise(resolve => release.push(() => { count--; resolve(ok()); }));
  }, Date.now);
  const jobs = Array.from({length:14}, (_,i) => queue(`Thought ${i}`, config, background()));
  assert.deepEqual(await queue('Overflow', config, background()), {error:'busy'});
  for (let i = 0; i < 9; i++) await tick(t,100);
  assert.equal(starts.length,10); assert.equal(peak,10);
  for(let i=1;i<10;i++) assert.equal(starts[i][1]-starts[i-1][1],100);
  await tick(t,100); assert.equal(starts.length,10);
  release.shift()(); await tick(t,0); assert.equal(starts.length,11);
  while(release.length){release.shift()(); await tick(t,100);}
  assert.deepEqual(await Promise.all(jobs),Array(14).fill(ok())); assert.equal(peak,10);
});

test('waiters dedup, cancellation retains active slot until settled and late success is not cached', async t => {
  clock(t); const pending=[], starts=[];
  const queue=createBaiduThinkingQueue((text,_config,signal)=>{ starts.push([text,signal]);return new Promise(resolve=>pending.push(resolve)); },Date.now);
  const firstAbort=new AbortController(),lastAbort=new AbortController();
  const a=queue('Shared',config,firstAbort.signal),b=queue('Shared',config,lastAbort.signal);
  firstAbort.abort(); assert.deepEqual(await a,unavailable); assert.equal(starts[0][1].aborted,false);
  lastAbort.abort(); assert.deepEqual(await b,unavailable); assert.equal(starts[0][1].aborted,true);
  const replacement=queue('Shared',config,background()); await tick(t,100); assert.equal(starts.length,2);
  pending[0](ok('old')); await tick(t,0);
  const duplicate=queue('Shared',config,background()); assert.equal(starts.length,2);
  pending[1](ok('new')); await tick(t,0);
  assert.deepEqual(await Promise.all([replacement,duplicate]),[ok('new'),ok('new')]);
  assert.deepEqual(await queue('Shared',config,background()),ok('new'));
});

test('ten aborted unsettled attempts retain all slots; queued cancellation never dispatches',async t=>{
  clock(t);const pending=[],controllers=Array.from({length:10},()=>new AbortController());let calls=0;
  const queue=createBaiduThinkingQueue(()=>{calls++;return new Promise(r=>pending.push(r));},Date.now);
  const jobs=controllers.map((c,i)=>queue(`Running ${i}`,config,c.signal));
  for(let i=0;i<9;i++)await tick(t,100);
  controllers.forEach(c=>c.abort());await Promise.all(jobs);
  const cancel=new AbortController();const cancelled=queue('Cancelled waiting',config,cancel.signal);cancel.abort();assert.deepEqual(await cancelled,unavailable);
  const extra=queue('Extra',config,background());await tick(t,100);assert.equal(calls,10);
  pending.shift()(ok());await tick(t,0);assert.equal(calls,11);
  pending.forEach(r=>r(ok()));await tick(t,0);assert.deepEqual(await extra,ok());
});

test('queue expiry is five seconds and job expiry remains active after dispatch',async t=>{
  clock(t);const pending=[], signals=[];let calls=0;
  const queue=createBaiduThinkingQueue((_text,_config,signal)=>{signals.push(signal);calls++;return new Promise(r=>pending.push(r));},Date.now);
  const jobs=Array.from({length:10},(_,i)=>queue(`Busy ${i}`,config,background()));
  for(let i=0;i<9;i++)await tick(t,100);
  const extra=queue('Expiry',config,background());await tick(t,5000);assert.deepEqual(await extra,{error:'busy'});assert.equal(calls,10);
  await tick(t,50000);assert.deepEqual(await Promise.all(jobs),Array(10).fill(unavailable));
  assert.ok(signals.every(signal=>signal.aborted), 'job deadline aborts all unsettled attempts');
  pending.forEach(r=>r(ok()));await tick(t,0);
});

test('retries exactly three times with spacing, terminal errors once, abort stops backoff',async t=>{
  clock(t);let calls=0;const times=[];
  const queue=createBaiduThinkingQueue(async()=>{calls++;times.push(Date.now());return calls===4?ok():{error:'unavailable',retryable:true};},Date.now);
  const job=queue('Retry',config,background());await tick(t,0);await tick(t,500);await tick(t,1000);await tick(t,2000);
  assert.deepEqual(await job,ok());assert.deepEqual(times,[0,500,1500,3500]);
  assert.deepEqual(await queue('Retry',config,background()),ok());assert.equal(calls,4);
  for(const error of ['busy','budget','unavailable']){
    let count=0;const q=createBaiduThinkingQueue(async()=>{count++;return {error};},Date.now);
    assert.deepEqual(await q('Terminal',config,background()),{error});assert.equal(count,1);
  }
  let count=0;const q=createBaiduThinkingQueue(async()=>{count++;return {error:'unavailable',retryable:true};},Date.now);
  const abort=new AbortController();const cancelled=q('Backoff',config,abort.signal);await tick(t,0);abort.abort();assert.deepEqual(await cancelled,unavailable);await tick(t,5000);assert.equal(count,1);
  let failures=0;const fail=createBaiduThinkingQueue(async()=>{failures++;return {error:'unavailable',retryable:true};},Date.now);
  const failed=fail('Four fails',config,background());await tick(t,0);await tick(t,500);await tick(t,1000);await tick(t,2000);
  assert.deepEqual(await failed,unavailable);await tick(t,5000);assert.equal(failures,4);
});

test('every attempt charged in rolling character and request budgets and cache bounded',async t=>{
  clock(t);let calls=0;
  const queue=createBaiduThinkingQueue(async()=>{calls++;return {error:'unavailable',retryable:true};},Date.now);
  const fail=queue('🚀'.repeat(2000),config,background());await tick(t,0);await tick(t,500);await tick(t,1000);await tick(t,2000);
  assert.deepEqual(await fail,{error:'budget'});assert.equal(calls,3);
  assert.deepEqual(await queue('More',config,background()),{error:'budget'});
  await tick(t,3600000);
  let permanent=0;const q=createBaiduThinkingQueue(async()=>{permanent++;return unavailable;},Date.now);
  for(let i=0;i<30;i++){const j=q('Same failed text',config,background());await tick(t,100);assert.deepEqual(await j,unavailable);}
  assert.deepEqual(await q('Other',config,background()),{error:'budget'});assert.equal(permanent,30);
  await tick(t,60000);assert.deepEqual(await q('Other',config,background()),unavailable);
  let cached=0;const success=createBaiduThinkingQueue(async()=>{cached++;return ok();},Date.now);
  for(let i=0;i<129;i++){await tick(t,i%29===0?60000:100);assert.deepEqual(await success(`Cache ${i}`,config,background()),ok());}
  assert.equal(cached,129);assert.deepEqual(await success('Cache 128',config,background()),ok());assert.equal(cached,129);
  await tick(t,100);assert.deepEqual(await success('Cache 0',config,background()),ok());assert.equal(cached,130);
});

test('waiters bounded at 32 even for deduplicated jobs',async t=>{
  clock(t);let resolve;let calls=0;const q=createBaiduThinkingQueue(()=>{calls++;return new Promise(r=>resolve=r);},Date.now);
  const jobs=Array.from({length:32},()=>q('Shared 32',config,background()));
  assert.deepEqual(await q('Shared 32',config,background()),{error:'busy'});assert.equal(calls,1);
  resolve(ok());assert.deepEqual(await Promise.all(jobs),Array(32).fill(ok()));
});

test('default dispatch integration classifies actual HTTP responses without exposing retry metadata',async t=>{
  clock(t);const originalFetch=globalThis.fetch;let calls=0;
  t.after(()=>{globalThis.fetch=originalFetch;});
  const cases=[
    [()=>new Response('bad json'),1],
    [()=>new Response(new Uint8Array([...new TextEncoder().encode('{"trans_result":[{"src":"Integration","dst":"'),0xff,...new TextEncoder().encode('"}]}')])),1],
    [()=>new Response(new ReadableStream({start(controller){controller.error(new TypeError("terminated"));}})),4],
    [()=>Response.json({error_code:'52003',error_msg:'secret'}),1],
    [()=>Response.json({trans_result:[{src:'wrong',dst:'译'}]}),1],
    [()=>new Response('',{status:500}),4],
    [()=>Response.json({error_code:'54003'}),4],
  ];
  for(const [response,expected] of cases){
    calls=0;globalThis.fetch=async()=>{calls++;return response();};
    const queue=createBaiduThinkingQueue(undefined,Date.now);const result=queue('Integration',config,background());
    await tick(t,0);await tick(t,500);await tick(t,1000);await tick(t,2000);
    assert.deepEqual(await result,unavailable);assert.equal(calls,expected);
  }
  calls=0;globalThis.fetch=async(_url,options)=>{calls++;assert.ok(options.signal instanceof AbortSignal);return calls===1?new Response('',{status:429}):Response.json({trans_result:[{src:'Integration',dst:'译文'}]});};
  const queue=createBaiduThinkingQueue(undefined,Date.now);const result=queue('Integration',config,background());await tick(t,0);await tick(t,500);assert.deepEqual(await result,ok());assert.equal(calls,2);
});

test('hourly request and character caps persist across minute resets',async t=>{
  clock(t);let calls=0;const q=createBaiduThinkingQueue(async()=>{calls++;return unavailable;},Date.now);
  for(let minute=0;minute<10;minute++){
    for(let i=0;i<30;i++){const reply=q(`Request ${minute} ${i}`,config,background());await tick(t,100);assert.deepEqual(await reply,unavailable);}
    await tick(t,60000);
  }
  assert.equal(calls,300);assert.deepEqual(await q('Hour exhausted',config,background()),{error:'budget'});
  await tick(t,3600000);assert.deepEqual(await q('Hour reset',config,background()),unavailable);
  let chars=0;const letters=createBaiduThinkingQueue(async()=>{chars++;return unavailable;},Date.now);
  for(let minute=0;minute<10;minute++){
    for(let i=0;i<3;i++){const reply=letters('🚀'.repeat(2000),config,background());await tick(t,100);assert.deepEqual(await reply,unavailable);}
    await tick(t,60000);
  }
  assert.equal(chars,30);assert.deepEqual(await letters('Char hour exhausted',config,background()),{error:'budget'});
});

test('one deduplicated waiter cancelling in backoff leaves the other retry chain alive',async t=>{
  clock(t);let calls=0;const q=createBaiduThinkingQueue(async()=>++calls===4?ok():{error:'unavailable',retryable:true},Date.now);
  const abort=new AbortController();const a=q('Backoff shared',config,abort.signal),b=q('Backoff shared',config,background());
  await tick(t,0);abort.abort();assert.deepEqual(await a,unavailable);
  await tick(t,500);await tick(t,1000);await tick(t,2000);assert.deepEqual(await b,ok());assert.equal(calls,4);
});

test('job lifetime overrides a long queued and retry chain, aborting its last attempt',async t=>{
  clock(t);const blocked=[],controllers=Array.from({length:10},()=>new AbortController());let attempts=0,lastSignal;
  const q=createBaiduThinkingQueue((text,_config,signal)=>{
    if(text.startsWith('Block'))return new Promise(resolve=>blocked.push(resolve));
    attempts++;lastSignal=signal;
    return new Promise(resolve=>setTimeout(()=>resolve({error:'unavailable',retryable:true}),11000));
  },Date.now);
  const blockers=controllers.map((c,i)=>q(`Block ${i}`,config,c.signal));
  for(let i=0;i<9;i++)await tick(t,100);
  const pending=q('Slow retry chain',config,background());
  await tick(t,4500);blocked[0](ok());await tick(t,0);
  await tick(t,11000);await tick(t,500);await tick(t,11000);await tick(t,1000);await tick(t,11000);await tick(t,2000);
  assert.equal(attempts,4);assert.equal(lastSignal.aborted,false);
  await tick(t,9000);assert.deepEqual(await pending,unavailable);assert.equal(lastSignal.aborted,true);
  controllers.forEach(c=>c.abort());blocked.forEach(resolve=>resolve(ok()));await tick(t,11000);await Promise.all(blockers);
});
