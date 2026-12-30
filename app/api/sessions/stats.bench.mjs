// Run after npm run build: node app/api/sessions/stats.bench.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { SessionManager } from '@earendil-works/pi-coding-agent';

process.env.NODE_ENV = 'production';
const { routeModule } = createRequire(import.meta.url)('../../../.next/server/app/api/sessions/stats/route.js');
await routeModule.ensureUserland();
const { POST } = routeModule.userland;
const start = Date.parse('2026-01-01T00:00:00Z');
const at = i => new Date(start + i * 1000).toISOString();
function setup(id, size, side) {
  const sm = SessionManager.inMemory(process.cwd());
  if (side) sm.appendCustomEntry('pi-web:side', {version:1,parentSessionId:'parent',createdAt:at(size/2)});
  let count = 0;
  function turn() {
    for (const role of ['user','assistant']) {
      const timestamp = start + 1000 * ++count;
      sm.appendMessage(role === 'user' ? {role,content:'go',timestamp} : {
        role, timestamp, provider:'bench',model:'m',content:[{type:'toolCall',name:'read',arguments:{}}],
        usage:{input:10,output:1,cacheRead:0,cacheWrite:0,cost:{total:0.125}},
      });
      sm.getLeafEntry().timestamp = at(count);
    }
  }
  while (count < size) turn();
  globalThis.__piSessions.set(id, {isAlive:()=>true,inner:{sessionManager:sm}});
  return turn;
}
async function measure(size, side, width, grow) {
  globalThis.__piSessions = new Map();
  const ids = Array.from({length:width},(_,i)=>`bench-${i}`);
  const turns = ids.map(id=>setup(id,size,side));
  const times = [];
  let expected = size / (side ? 4 : 2);
  for (let i = -16; i < 101; i++) {
    if (grow) { for (const turn of turns) turn(); expected++; }
    const request = new Request('http://localhost/api/sessions/stats', {method:'POST',headers:{host:'localhost','content-type':'application/json'},body:JSON.stringify({ids})});
    const t = performance.now();
    const res = await POST(request);
    const elapsed = performance.now() - t;
    assert.equal(res.status,200);
    const {stats} = await res.json();
    for (const id of ids) {
      assert.equal(stats[id]?.tokens.total,expected*11);
      assert.equal(stats[id].cost,expected/8);
      assert.equal(stats[id].toolCalls,expected);
      assert.equal(stats[id].totalActiveMs,expected*1000);
    }
    if (i>=0) times.push(elapsed);
  }
  times.sort((a,b)=>a-b);
  console.log({size,side,width,grow,p50:times[50].toFixed(4),p95:times[95].toFixed(4)});
}
for(const n of [2000,20000,60000]) await measure(n,true,1,true);
await measure(20000,true,8,true);
await measure(60000,true,1,false);
await measure(60000,false,1,true);
