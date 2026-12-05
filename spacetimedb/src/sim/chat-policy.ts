/** Pilot-only limits. No claim of measured cost or final moderation policy. */
export const CHAT_RULES={
  maxTextUnits:280,maxTextBytes:1024,maxNonceLength:32,maxHistory:64,maxStoredMessages:4096,
  messageTtlUs:86_400_000_000n,minuteUs:60_000_000n,
  sendsPerMinute:6,sendsPerHour:60,globalSendsPerMinute:300,
  readsPerMinute:30,globalReadsPerMinute:600,
  maxMutes:64,mutesPerHour:64,maxReports:1000,maxReportsPerAccount:32,
  reportsPerHour:4,globalReportsPerHour:60,reviewPageSize:20,reviewsPerMinute:30,
  muteUs:3_600_000_000n,banUs:86_400_000_000n,
} as const;
export function normalizeChatBody(input:string):string|null{
  if(input.length>CHAT_RULES.maxTextUnits)return null;
  const body=input.trim();
  if(!body||/[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(input))return null;
  let bytes=0;
  for(const ch of body){
    const n=ch.codePointAt(0)!;
    if(n>=0xd800&&n<=0xdfff)return null;
    bytes+=n<128?1:n<2048?2:n<65536?3:4;
  }
  return bytes<=CHAT_RULES.maxTextBytes?body:null;
}
export function validChatNonce(nonce:string):boolean{
  return nonce.length>=1&&nonce.length<=CHAT_RULES.maxNonceLength&&/^[A-Za-z0-9_-]+$/.test(nonce);
}
export function validReportReason(reason:string):boolean{
  return ["harassment","hate","threat","spam","other"].includes(reason);
}
export function sanctionDuration(decision:string):bigint|null{
  switch(decision){case "dismiss":case "remove":return 0n;case "mute":return CHAT_RULES.muteUs;case "chat-ban":return CHAT_RULES.banUs;default:return null;}
}
