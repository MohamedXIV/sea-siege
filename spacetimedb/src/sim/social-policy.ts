/** Initial reviewable limits, not measured Maincloud capacity or final UI
 * policy. Incoming requests cannot consume accepted-friend capacity. */
export const SOCIAL_RULES = {
  maxFriends: 64, maxIncoming: 16, maxOutgoing: 16, maxBlocks: 128,
  maxRequestsPerAccountHour: 12, maxRequestsGlobalHour: 300,
  maxBlocksPerAccountHour: 128,
} as const;

const MAX_ID=(1n<<64n)-1n;
export function validSocialPair(a:bigint,b:bigint):boolean{
  return a>0n&&a<=MAX_ID&&b>0n&&b<=MAX_ID&&a!==b;
}
export function socialPairKey(a:bigint,b:bigint):string{
  if(!validSocialPair(a,b))throw new RangeError("Invalid social pair");
  return a<b?a+":"+b:b+":"+a;
}
export function socialDirectionKey(owner:bigint,target:bigint):string{
  if(!validSocialPair(owner,target))throw new RangeError("Invalid social pair");
  return owner+":"+target;
}
export type Relationship={id:bigint;requesterId:bigint;recipientId:bigint;state:string};
export function relationshipPerspective(row:Relationship,accountId:bigint):"friend"|"outgoing"|"incoming"|null{
  if(row.requesterId!==accountId&&row.recipientId!==accountId)return null;
  if(row.state==="friend")return "friend";
  if(row.state!=="pending")return null;
  return row.requesterId===accountId?"outgoing":"incoming";
}

/** Opt-in lease, not transport-connected truth. An active visible client may
 * renew after one minute; no writes for early renewals, no idle polling. */
export const PRESENCE_RULES={
  maxConnectionsPerAccount:4, leaseUs:120_000_000n, minRenewalUs:60_000_000n,
  maxStartsPerAccountHour:24,maxStartsGlobalHour:2000,
} as const;
