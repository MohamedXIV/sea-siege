import { useMemo, useState, type FormEvent } from "react";
import { ChevronLeft, ChevronRight, Search, Users } from "lucide-react";
import { Button } from "@/components/ui/button";
import { validateMatchIdInput } from "@/network/match-id-validation";
import { filterMatches, pageMatches, phaseLabel, matchCountLabel, type MatchFilter, type BrowserMatch } from "./deployment-model";

const filters: readonly {id:MatchFilter;label:string}[] = [{id:"lobby",label:"Lobbies"},{id:"active",label:"In progress"},{id:"finished",label:"History"}];

export function MatchBrowser({matches, currentId, disabled, join}:{
  matches:BrowserMatch[]; currentId:bigint|null; disabled:boolean; join:(id:bigint)=>void;
}) {
  const [filter,setFilter]=useState<MatchFilter>("lobby");
  const [search,setSearch]=useState("");
  const [page,setPage]=useState(0);
  const [manual,setManual]=useState("");
  const [validation,setValidation]=useState("");
  const filtered=useMemo(()=>filterMatches(matches,filter,search),[matches,filter,search]);
  const result=pageMatches(filtered,page);
  function submit(event:FormEvent) {
    event.preventDefault();
    if(disabled)return;
    const parsed=validateMatchIdInput(manual);
    if(!parsed.valid){setValidation(parsed.error);return;}
    setValidation("");join(parsed.value);
  }
  return <div className="sea-browser">
    <form className="sea-join-form" onSubmit={submit}>
      <label htmlFor="sea-match-code">Have a match code?</label>
      <div className="sea-form-row"><input id="sea-match-code" inputMode="numeric" autoComplete="off" placeholder="Match ID" value={manual} onChange={e=>{setManual(e.target.value);setValidation("");}} disabled={disabled}/><Button type="submit" disabled={disabled||!manual.trim()} data-deploy-primary="true">Join by ID</Button></div>
      {validation&&<p role="alert" className="sea-inline-error">{validation}</p>}
    </form>
    <div className="sea-browser-tools">
      <div className="sea-filter-buttons" role="group" aria-label="Match phase">{filters.map(item=><Button key={item.id} type="button" variant="outline" aria-pressed={filter===item.id} onClick={()=>{setFilter(item.id);setPage(0)}}>{item.label}</Button>)}</div>
      <label className="sea-search"><Search size={15} aria-hidden="true"/><input aria-label="Filter match IDs" placeholder="Filter ID" value={search} onChange={e=>{setSearch(e.target.value);setPage(0)}}/></label>
    </div>
    <div className="sea-list-heading"><span><Users size={15} aria-hidden="true"/> {matchCountLabel(filtered.length,filter)}</span><span>Newest first</span></div>
    <div className="sea-match-list" aria-label="Match browser">
      {!result.rows.length?<div className="sea-empty"><Users size={24} aria-hidden="true"/><strong>No matching {filter==="lobby"?"lobbies":"matches"}</strong><span>{search?"Try another ID.":"Choose another filter or host a new lobby."}</span></div>:result.rows.map(m=><div key={m.id.toString()} className="sea-match-row">
        <div className="sea-match-id"><strong>Match #{m.id.toString()}</strong><small>{phaseLabel(m.phase)} · {m.occupiedSlots===undefined?m.maxSlots:m.occupiedSlots+"/"+m.maxSlots} slots</small></div>
        <Button type="button" variant="outline" disabled={disabled} onClick={()=>join(m.id)}>{currentId===m.id?"Return":m.mine?"Open":m.phase==="lobby"?"Join":"Open"}</Button>
      </div>)}
    </div>
    <div className="sea-browser-footer"><Button type="button" variant="outline" aria-label="Previous page" disabled={result.page===0} onClick={()=>setPage(result.page-1)}><ChevronLeft size={16}/></Button><span>Page {result.page+1} / {result.pages}</span><Button type="button" variant="outline" aria-label="Next page" disabled={result.page+1>=result.pages} onClick={()=>setPage(result.page+1)}><ChevronRight size={16}/></Button></div>
    <p className="sea-note">The server checks admission. In-progress matches and history are from your authorized personal match list.</p>
  </div>;
}
