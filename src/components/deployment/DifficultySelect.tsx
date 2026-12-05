import {AI_DIFFICULTIES,isBotDifficulty,type BotDifficulty} from "@/network/skirmish-options";

/** Explicit difficulty choice, including rematches from old matches. */
export function DifficultySelect({value,onChange,disabled,label="AI difficulty",describe=false}:{
  value:BotDifficulty;onChange:(value:BotDifficulty)=>void;disabled:boolean;label?:string;describe?:boolean;
}){
  return <label className="sea-difficulty-select">
    <span>{label}</span>
    <select value={value} disabled={disabled} onChange={event=>{const next=event.currentTarget.value;if(isBotDifficulty(next))onChange(next)}}>
      {AI_DIFFICULTIES.map(option=><option key={option.id} value={option.id}>{option.label}</option>)}
    </select>
    {describe&&<small>{AI_DIFFICULTIES.find(option=>option.id===value)?.description}</small>}
  </label>;
}
