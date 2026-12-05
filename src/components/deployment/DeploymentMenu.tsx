import { useEffect, useRef, useState } from "react";
import { Anchor, ArrowLeft, ChevronRight, Copy, Crosshair, Radio, Settings2, Users, Waves, Zap } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { useSpacetime } from "@/network/useSpacetime";
import { MatchBrowser } from "./MatchBrowser";
import {DifficultySelect} from "./DifficultySelect";
import {DEFAULT_AI_DIFFICULTY,type BotDifficulty} from "@/network/skirmish-options";
import { LOBBY_CAPACITIES, phaseLabel, resumeLabel, browserMatches, type DeploymentMode } from "./deployment-model";

type Session = ReturnType<typeof useSpacetime>;
type Action = "quick"|"host"|"join"|"start"|"cancel"|"addBot"|"removeBot";
const ACTION_LABELS:Record<Action,string>={quick:"Preparing skirmish",host:"Creating lobby",join:"Joining match",start:"Deploying fleet",cancel:"Cancelling lobby",addBot:"Adding AI faction",removeBot:"Removing AI faction"};

export function DeploymentMenu({state,onResume,onSettings}:{state:Session;onResume:()=>void;onSettings:(element:HTMLElement)=>void}) {
  const {activeMatch,activeMatchId,myMembership,identity,status,subscriptionStatus}=state;
  const ready=status==="connected"&&subscriptionStatus==="applied";
  const [mode,setMode]=useState<DeploymentMode>(()=>activeMatch?.phase==="lobby"&&myMembership?"current":"home");
  const [slots,setSlots]=useState<number>(2);
  const [difficulty,setDifficulty]=useState<BotDifficulty>(DEFAULT_AI_DIFFICULTY);
  const [botDifficulty,setBotDifficulty]=useState<BotDifficulty>(DEFAULT_AI_DIFFICULTY);
  const [busy,setBusy]=useState<Action|null>(null);
  const busyRef=useRef(false);
  const [error,setError]=useState("");
  const [copied,setCopied]=useState<bigint|null>(null);
  const [advanced,setAdvanced]=useState(false);
  const [confirmReset,setConfirmReset]=useState(false);
  const heading=useRef<HTMLHeadingElement>(null);
  const previousMatch=useRef(activeMatchId);
  const currentHeadingFocus=useRef(false);
  const isHost=!!activeMatch&&!!identity&&activeMatch.host.toHexString()===identity;
  const current=activeMatch&&myMembership?activeMatch:null;
  const currentId=current?.id??null;
  const currentPhase=current?.phase;
  const roster=state.lobbyRoster.filter(row=>row.matchId===currentId).sort((a,b)=>a.slot-b.slot);
  const canManageBots=isHost&&roster.some(row=>row.isYou&&row.canManageBots);
  const occupied=roster.length;
  const humans=roster.filter(row=>row.controller==="human").length;
  useEffect(()=>{
    if(previousMatch.current!==activeMatchId){
      previousMatch.current=activeMatchId;
      setCopied(null);
      setMode(activeMatchId!==null?"current":"home");
    }
  },[activeMatchId]);
  useEffect(()=>{if(currentHeadingFocus.current){heading.current?.focus();currentHeadingFocus.current=false;}},[mode]);
  const changeMode=(next:DeploymentMode)=>{if(busyRef.current||next===mode)return;currentHeadingFocus.current=true;setError("");setMode(next)};
  async function run(action:Action,job:()=>Promise<unknown>) {
    if(busyRef.current||!ready)return;
    busyRef.current=true;setBusy(action);setError("");
    try { await job(); if(action==="host"||action==="join"){currentHeadingFocus.current=true;setMode("current");} }
    catch(reason){setError(reason instanceof Error?reason.message:"Could not complete this request. Try again.")}
    finally{busyRef.current=false;setBusy(null)}
  }
  async function createLobby() {
    const before=state.client.getState().activeMatchId;
    await state.createMatch(slots);
    // Reducer completion and the authorized membership subscription can arrive
    // separately. Do not announce or display the previous lobby as the new one.
    const selectedNewLobby=()=>{const snapshot=state.client.getState();return snapshot.activeMatchId!==null&&snapshot.activeMatchId!==before&&snapshot.activeMatch?.phase==="lobby"&&!!snapshot.myMembership;};
    if(selectedNewLobby())return;
    await new Promise<void>((resolve,reject)=>{
      let unsubscribe=()=>{};
      let settled=false;
      const finish=(error?:Error)=>{if(settled)return;settled=true;window.clearTimeout(timer);unsubscribe();if(error)reject(error);else resolve()};
      const timer=window.setTimeout(()=>finish(new Error("Lobby request accepted, but the new match has not appeared. Check the match browser before retrying.")),10000);
      unsubscribe=state.client.subscribe(()=>{if(selectedNewLobby())finish()});
      if(settled)unsubscribe();
    });
  }
  async function copyId(){
    if(currentId===null)return;
    try{await navigator.clipboard.writeText(currentId.toString());setCopied(currentId)}
    catch{setError("Clipboard unavailable. Select and copy the match code instead.")}
  }
  const connection=ready?"Connected":status==="connected"&&subscriptionStatus==="error"?"Subscription failed":status==="error"?"Connection failed":status==="disconnected"?"Offline":status==="reconnecting"?"Reconnecting":"Connecting";
  return <div className="sea-deployment" data-game-ui="true">
    <header className="sea-deployment-header">
      <div className="sea-deploy-brand"><Anchor aria-hidden="true"/><span>SEA SIEGE</span><small>FLEET COMMAND</small></div>
      <div className="sea-deploy-header-actions">
        <span className="sea-connection-indicator" role="status" data-ready={ready}><i aria-hidden="true"/>{connection}</span>
        <Button type="button" variant="outline" data-game-settings-trigger="true" onClick={e=>onSettings(e.currentTarget)}><Settings2 size={17} aria-hidden="true"/> Settings</Button>
      </div>
    </header>
    <div className="sea-deployment-body">
      <nav className="sea-mission-nav" aria-label="Deployment modes">
        <div className="sea-title-block"><span className="sea-eyebrow"><Waves size={16} aria-hidden="true"/> DROWNED WORLD</span><h1>SEA <em>SIEGE</em></h1><p>Build your stronghold. Command the fleet. Own the sea.</p></div>
        <div className="sea-mission-actions">
          {current&&<Button type="button" variant="outline" className="sea-mission-button" aria-pressed={mode==="current"} disabled={!!busy} onClick={()=>changeMode("current")}><Anchor aria-hidden="true"/><span><strong>{resumeLabel(current.phase,state.myFaction?.eliminated===true)}</strong><small>Match #{current.id.toString()} · {phaseLabel(current.phase)}</small></span><ChevronRight aria-hidden="true"/></Button>}
          <Button type="button" className="sea-mission-button" aria-pressed={mode==="home"} disabled={!!busy} onClick={()=>changeMode("home")}><Zap aria-hidden="true"/><span><strong>Quick Play</strong><small>Solo skirmish vs AI</small></span><ChevronRight aria-hidden="true"/></Button>
          <Button type="button" variant="outline" className="sea-mission-button" aria-pressed={mode==="host"} disabled={!!busy} onClick={()=>changeMode("host")}><Crosshair aria-hidden="true"/><span><strong>Host multiplayer</strong><small>Create a lobby and invite opponents</small></span><ChevronRight aria-hidden="true"/></Button>
          <Button type="button" variant="outline" className="sea-mission-button" aria-pressed={mode==="join"} disabled={!!busy} onClick={()=>changeMode("join")}><Users aria-hidden="true"/><span><strong>Join multiplayer</strong><small>Browse lobbies or enter a code</small></span><ChevronRight aria-hidden="true"/></Button>
        </div>
      </nav>
      <section className="sea-hud-panel sea-mission-panel" data-host-lobby={mode==="current"&&currentPhase==="lobby"&&isHost} aria-labelledby="sea-mission-heading" aria-busy={!!busy}>
        <div className="sea-mission-heading">
          <div><span className="sea-eyebrow">DEPLOYMENT / {mode==="home"?"SKIRMISH":mode==="host"?"HOST":mode==="join"?"MATCH BROWSER":"CURRENT MATCH"}</span><h2 ref={heading} tabIndex={-1} id="sea-mission-heading">{mode==="home"?"Ready for battle":mode==="host"?"Host a lobby":mode==="join"?"Find a match":"Your operation"}</h2></div>
          {mode!=="home"&&<Button type="button" variant="outline" disabled={!!busy} aria-label="Back to Quick Play" onClick={()=>changeMode("home")}><ArrowLeft size={16}/></Button>}
        </div>
        {(error||state.error)&&<div role="alert" className="sea-inline-error">{error||state.error}</div>}
        <div className="sea-mission-content" key={mode}>
          {mode==="home"&&<div className="sea-skirmish">
            <div className="sea-skirmish-mark" aria-hidden="true"><Crosshair/><Anchor/></div>
            <div><h3>Naval skirmish</h3><p>Face a server-controlled AI fleet in a real 1v1 battle.</p></div>
            <div className="sea-mission-facts"><span>02 <small>FACTIONS</small></span><span>1v1 <small>AI SKIRMISH</small></span><span>12m <small>TIME LIMIT</small></span></div>
            <DifficultySelect value={difficulty} onChange={setDifficulty} disabled={!!busy} describe/>
            <Button type="button" className="sea-launch" data-deploy-primary="true" disabled={!ready||!!busy} onClick={()=>void run("quick",()=>state.quickPlay(difficulty))}><Zap size={19} aria-hidden="true"/> {busy==="quick"?"Preparing battle…":"Launch skirmish"}</Button>
            {current&&<p className="sea-note">A new battle is a separate match. Your existing match is not reset.</p>}
          </div>}
          {mode==="host"&&<div className="sea-host-form">
            <p>Choose the maximum number of factions. Share the lobby code with your opponents after creation.</p>
            <div className="sea-capacity-grid" role="group" aria-label="Maximum players">{LOBBY_CAPACITIES.map(n=><Button type="button" key={n} variant="outline" aria-pressed={slots===n} disabled={!!busy} onClick={()=>setSlots(n)}><strong>{n}</strong><small>{n===2?"DUEL":"PLAYERS"}</small></Button>)}</div>
            <Button type="button" className="sea-launch" data-deploy-primary="true" disabled={!ready||!!busy} onClick={()=>void run("host",createLobby)}><Users size={19} aria-hidden="true"/> {busy==="host"?"Creating lobby…":"Create lobby"}</Button>
            <p className="sea-note">At least two members are needed to start. The server checks membership.</p>
          </div>}
          {mode==="join"&&<MatchBrowser matches={browserMatches(state.matches,state.myMatches)} currentId={currentId} disabled={!ready||!!busy} join={id=>void run("join",()=>state.joinMatch(id))}/>}
          {mode==="current"&&(current?<div className="sea-current-match">
            <div className="sea-current-code"><span className="sea-eyebrow">MATCH CODE</span><strong>{current.id.toString()}</strong><div>{phaseLabel(current.phase)} · {current.maxSlots} slots · {isHost?"Host":"Member"}</div></div>
            {currentPhase==="lobby"?<><Button type="button" variant="outline" disabled={!!busy} onClick={()=>void copyId()}><Copy size={16}/> {copied===currentId?"Code copied":"Copy lobby code"}</Button>
              <section className="sea-lobby-roster" aria-label="Lobby seats">
              <div role="status" className="sea-lobby-roster-summary">{occupied>0?`${occupied}/${current.maxSlots} occupied · ${humans} human ${humans===1?"player":"players"}`:"Waiting for roster…"}</div>
              {Array.from({length:current.maxSlots},(_,slot)=>{
                const seat=roster.find(row=>row.slot===slot);
                return <div key={slot} className="sea-lobby-seat">
                  <span>Faction {slot+1}</span>
                  <span>{seat?seat.controller==="bot"?`AI · ${seat.difficulty}`:`Human${seat.isYou?" (You)":""}${seat.isHost?" · Host":""}`:"Open seat"}</span>
                  {seat?.controller==="bot"&&canManageBots&&<Button type="button" variant="outline" size="sm" disabled={!ready||!!busy} aria-label={`Remove AI faction ${slot+1}`} onClick={()=>void run("removeBot",()=>state.client.removeLobbyBot(current.id,slot))}>Remove</Button>}
                </div>;
              })}
              {canManageBots&&occupied<current.maxSlots&&<div className="sea-lobby-bot-controls"><DifficultySelect value={botDifficulty} onChange={setBotDifficulty} disabled={!!busy} label="New AI difficulty"/><Button type="button" variant="outline" disabled={!ready||!!busy} onClick={()=>void run("addBot",()=>state.client.addLobbyBot(current.id,botDifficulty))}>Add AI</Button></div>}
            </section>
            {isHost?<><p>{occupied<2?"Invite another player or add an AI faction before starting.":"Ready to start. Open seats may remain empty."}</p></>:<p role="status" className="sea-note">Waiting for the host to start.</p>}</>:currentPhase==="cancelled"||currentPhase==="expired"?<p role="status" className="sea-note">{currentPhase==="expired"?"This lobby expired due to inactivity.":"The host cancelled this lobby."} No match result was recorded.</p>:<Button type="button" className="sea-launch" data-deploy-primary="true" disabled={!ready||!!busy} onClick={onResume}>{resumeLabel(current.phase,state.myFaction?.eliminated===true)}</Button>}
          </div>:<div className="sea-empty"><Radio size={22} aria-hidden="true"/><strong>Waiting for match data</strong><span>The server has not provided an authorized match yet.</span><Button type="button" variant="outline" disabled={!!busy} onClick={()=>changeMode("join")}>Browse matches</Button></div>)}
        </div>
        {mode==="current"&&current&&currentPhase==="lobby"&&isHost&&<div className="sea-lobby-actions" role="group" aria-label="Host lobby actions"><Button type="button" className="sea-launch" data-deploy-primary="true" disabled={!ready||!!busy||occupied<2} onClick={()=>void run("start",()=>state.startMatch(current.id))}>{busy==="start"?"Deploying…":"Start match"}</Button><Button type="button" variant="outline" disabled={!ready||!!busy} onClick={()=>void run("cancel",()=>state.client.cancelLobby(current.id))}>Cancel lobby</Button></div>}
        <div className="sea-mission-status" role="status">{busy?ACTION_LABELS[busy]+"…":ready?"Ready for orders":"Waiting for server connection"}</div>
      </section>
    </div>
    <footer className="sea-deployment-footer">
      <span>FLEET COMMAND <span aria-hidden="true">/</span> NAVAL RTS</span>
      <Button type="button" variant="outline" aria-expanded={advanced} aria-controls="sea-connection-details" onClick={()=>{setAdvanced(!advanced);setConfirmReset(false)}}><Radio size={15} aria-hidden="true"/> Connection details</Button>
      {advanced&&<section id="sea-connection-details" className="sea-hud-panel sea-connection-details" aria-label="Connection details">
        <p>Server: <strong>{state.client.database}</strong></p><p>Identity: <strong title={identity??undefined}>{identity?identity.slice(0,10)+"…"+identity.slice(-6):"Unavailable"}</strong></p>
        {status==="connected"&&subscriptionStatus==="error"&&<Button type="button" disabled={!!busy} onClick={state.resubscribe}>Retry subscription</Button>}
        {!confirmReset?<Button type="button" variant="outline" disabled={!!busy} onClick={()=>setConfirmReset(true)}>New local identity (testing)</Button>:<><p role="alert">This forgets the local identity token. You may lose access to previous matches.</p><div className="sea-form-row"><Button type="button" disabled={!!busy} onClick={()=>{state.resetIdentity();setMode("home");setConfirmReset(false);setAdvanced(false);setError("")}}>Confirm reset</Button><Button type="button" variant="outline" onClick={()=>setConfirmReset(false)}>Cancel</Button></div></>}
      </section>}
    </footer>
  </div>;
}
