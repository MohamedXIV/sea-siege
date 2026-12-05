import {DEFAULT_AI_DIFFICULTY,isBotDifficulty,type BotDifficulty} from "./skirmish-options";

const LIMIT=32;
type Entry={matchId:string;difficulty:BotDifficulty};
type StorageLike=Pick<Storage,"getItem"|"setItem">;
/** Local convenience only, never authority. Scoped to server/database and
 * authenticated identity, bounded to recent successful Quick Play matches.
 * No tokens or server writes. Old/manual/other-device matches use Normal. */
export function skirmishPreferenceKey(host:string,database:string,identity:string){
  return "sea-siege:skirmish:v1:"+JSON.stringify([host,database,identity]);
}
function read(storage:StorageLike,key:string):Entry[]{
  try{
    const rows:unknown=JSON.parse(storage.getItem(key)??"[]");
    if(!Array.isArray(rows))return [];
    return rows.slice(0,LIMIT).filter((row):row is Entry=>row!==null&&typeof row==="object"&&typeof row.matchId==="string"&&/^\d{1,20}$/.test(row.matchId)&&typeof row.difficulty==="string"&&isBotDifficulty(row.difficulty));
  }catch{return []}
}
export function rememberSkirmish(storage:StorageLike,key:string,matchId:bigint,difficulty:BotDifficulty){
  if(!isBotDifficulty(difficulty))return;
  try{
    storage.setItem(key,JSON.stringify([{matchId:String(matchId),difficulty},...read(storage,key).filter(row=>row.matchId!==String(matchId))].slice(0,LIMIT)));
  }catch{/* Storage may be unavailable. */}
}
export function rematchDifficulty(storage:StorageLike,key:string,matchId:bigint):BotDifficulty{
  return read(storage,key).find(row=>row.matchId===String(matchId))?.difficulty??DEFAULT_AI_DIFFICULTY;
}
