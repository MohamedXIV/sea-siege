import test from 'node:test';
import assert from 'node:assert/strict';
import { nextBotWakeUs } from '../spacetimedb/src/sim/bot-wake.ts';
const s=100000000n,U=1000000n,end=s+720n*U;
test('wake uses earliest due and original match-relative decision grid',()=>{
 assert.equal(nextBotWakeUs(s,s+U,end,[s+5n*U,s+3n*U]),s+3n*U);
 assert.equal(nextBotWakeUs(s,s+3n*U,end,[s+7n*U]),s+7n*U);
});
test('late execution does not backfill or drift off original grid',()=>{
 assert.equal(nextBotWakeUs(s,s+3n*U+123n,end,[s+5n*U+123n]),s+6n*U);
 assert.equal(nextBotWakeUs(s,s+10n*U,end,[s+2n*U]),s+11n*U);
});
test('no live controllers or deadline reached means no wake',()=>{
 assert.equal(nextBotWakeUs(s,s+U,end,[]),null);
 assert.equal(nextBotWakeUs(s,end-U,end,[end]),null);
 assert.equal(nextBotWakeUs(s,end,end,[end-U]),null);
});
