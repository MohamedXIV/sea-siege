import { BOT_RULES } from './bot-policy.ts';

/** Keep the original 1-second match-relative grid and first decision.
 * Round up a delayed decision's due time, never replay missed decisions.
 * A null result means no live bots remain or the next tick is at/after end.
 */
export function nextBotWakeUs(startUs:bigint,nowUs:bigint,deadlineUs:bigint,
  nextDecisions:readonly bigint[]):bigint|null{
  if(!nextDecisions.length)return null;
  const tick=BOT_RULES.strategicTickUs;
  const earliest=nextDecisions.reduce((a,b)=>a<b?a:b);
  const minimum=nowUs+1n>earliest?nowUs+1n:earliest;
  const relative=minimum>startUs?minimum-startUs:1n;
  const wake=startUs+((relative+tick-1n)/tick)*tick;
  return wake<deadlineUs?wake:null;
}
