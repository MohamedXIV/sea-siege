import type {BotDifficulty} from "../../spacetimedb/src/sim/bot-policy";
export type {BotDifficulty};
export const AI_DIFFICULTIES=[
  {id:"easy",label:"Easy",description:"Learn construction and fleet commands at a gentler pace."},
  {id:"normal",label:"Normal",description:"A more active opponent that expands and responds faster."},
  {id:"hard",label:"Hard",description:"The most demanding strategic AI."},
] as const satisfies readonly {id:BotDifficulty;label:string;description:string}[];
export const DEFAULT_AI_DIFFICULTY:BotDifficulty="normal";
export function isBotDifficulty(value:string):value is BotDifficulty{
  return AI_DIFFICULTIES.some(item=>item.id===value);
}
