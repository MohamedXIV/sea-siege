import { MATCH_CAPACITY } from "./capacity-policy.ts";
export const PARTY_RULES={
  maxMembers:MATCH_CAPACITY.publicMaxSlots,maxParties:128,maxInvitesPerParty:8,maxInvitesPerRecipient:8,
  partyTtlUs:1_800_000_000n,inviteTtlUs:300_000_000n,maxCreatesPerHour:6,globalCreatesPerHour:120,
  maxInvitesPerHour:12,globalInvitesPerHour:300,maxRevision:0xffff_ffff,
} as const;
export const NOTIFICATION_RULES={maxInbox:32} as const;
