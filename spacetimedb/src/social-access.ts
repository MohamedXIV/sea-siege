import { socialDirectionKey, validSocialPair } from "./sim/social-policy.ts";

/** Reusable point-read guard for profile lookup and future chat/invitations.
 * Does not modify existing gameplay membership or matchmaking policy. */
export function socialContactAllowed(ctx:{db:{socialBlock:{directionKey:{find(key:string):unknown}}}},a:bigint,b:bigint):boolean{
  if(a===b)return a>0n;
  return validSocialPair(a,b)&&!ctx.db.socialBlock.directionKey.find(socialDirectionKey(a,b))&&
    !ctx.db.socialBlock.directionKey.find(socialDirectionKey(b,a));
}
