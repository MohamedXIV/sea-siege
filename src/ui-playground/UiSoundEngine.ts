import { UI_SOUNDS, SOUND_LIMITS, clampVolume, canPlaySound, type UiSound } from "./sound-recipes";

type Voice = { sources: AudioScheduledSourceNode[]; nodes: AudioNode[]; remaining: number };
type AudioWindow = Window & { webkitAudioContext?: typeof AudioContext };

export function supportsUiAudio(): boolean {
  return typeof window !== "undefined" && !!(window.AudioContext || (window as AudioWindow).webkitAudioContext);
}

/** One lazy context, limited concurrency, bounded original synthesis. No network or autoplay. */
export class UiSoundEngine {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private enabled = false;
  private volume: number = SOUND_LIMITS.defaultVolume;
  private generation = 0;
  private request = 0;
  private voices = new Set<Voice>();
  private last = -Infinity;
  private lastByCue = new Map<UiSound,number>();

  setEnabled(enabled:boolean) {
    this.enabled=enabled;
    if(!enabled)this.silence();
  }
  setVolume(value:number) {
    this.volume=clampVolume(value);
    if(this.context && this.master) this.master.gain.setTargetAtTime(this.volume*SOUND_LIMITS.masterGain,this.context.currentTime,.025);
    if(this.volume===0)this.silence();
  }
  /** Unlock without playing a cue, only from an actual user gesture. */
  async unlock(): Promise<void> {
    if (!this.enabled || !this.volume || typeof document === "undefined" || document.hidden) return;
    try { const ctx = this.getContext(); if (ctx?.state === "suspended") await ctx.resume(); } catch { /* unavailable audio is nonfatal */ }
  }
  isUnlocked(): boolean { return this.context?.state === "running"; }
  private getContext(): AudioContext | null {
    if(this.context)return this.context;
    if(!supportsUiAudio())return null;
    const AC=window.AudioContext || (window as AudioWindow).webkitAudioContext;
    if(!AC)return null;
    const ctx=new AC();
    const master=ctx.createGain();
    master.gain.value=this.volume*SOUND_LIMITS.masterGain;
    master.connect(ctx.destination);
    this.context=ctx;this.master=master;
    const buffer=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*.20),ctx.sampleRate);
    const samples=buffer.getChannelData(0);
    for(let i=0;i<samples.length;i++)samples[i]=Math.random()*2-1;
    this.noiseBuffer=buffer;
    return ctx;
  }
  private release(voice:Voice,stop=false) {
    if(!this.voices.delete(voice))return;
    for(const source of voice.sources){
      source.onended=null;
      if(stop){try{source.stop();}catch{/* already ended */}}
    }
    for(const node of voice.nodes)node.disconnect();
  }
  silence() {
    this.generation++;
    for(const voice of [...this.voices])this.release(voice,true);
  }
  dispose() {
    this.silence();
    const ctx=this.context;
    this.context=null;this.master=null;this.noiseBuffer=null;
    this.last=-Infinity;this.lastByCue.clear();
    if(ctx && ctx.state!=="closed")void ctx.close().catch(()=>undefined);
  }

  /** Call only in a deliberate pointer/keyboard event or an already-unlocked UI outcome. */
  async play(cue:UiSound):Promise<boolean> {
    if(!this.enabled || !this.volume || typeof document==="undefined" || document.hidden)return false;
    const generation=this.generation, request=++this.request;
    let voice:Voice|undefined;
    try {
      const ctx=this.getContext();
      if(!ctx || !this.master || !this.noiseBuffer)return false;
      if(ctx.state==="suspended")await ctx.resume();
      if(ctx.state!=="running" || generation!==this.generation || request!==this.request || ctx!==this.context || !this.enabled || !this.volume || document.hidden)return false;
      const now=performance.now();
      if(!canPlaySound(now,this.last,this.lastByCue.get(cue)??-Infinity,this.voices.size))return false;
      this.last=now;this.lastByCue.set(cue,now);
      const parts=UI_SOUNDS[cue], start=ctx.currentTime+.008;
      const current:Voice={sources:[],nodes:[],remaining:parts.length};
      voice=current;this.voices.add(current);
      for(const part of parts){
        const t=start+part.offset, end=t+part.duration;
        const gain=ctx.createGain();current.nodes.push(gain);
        gain.gain.setValueAtTime(.0001,t);
        gain.gain.exponentialRampToValueAtTime(part.gain,t+Math.min(.008,part.duration/3));
        gain.gain.exponentialRampToValueAtTime(.0001,end);
        gain.connect(this.master);
        let source:AudioScheduledSourceNode;
        if(part.kind==="tone"){
          const oscillator=ctx.createOscillator();
          oscillator.type=part.wave??"triangle";
          oscillator.frequency.setValueAtTime(part.from,t);
          oscillator.frequency.exponentialRampToValueAtTime(part.to,end);
          oscillator.connect(gain);source=oscillator;
        } else {
          const sample=ctx.createBufferSource(),filter=ctx.createBiquadFilter();
          sample.buffer=this.noiseBuffer;filter.type="bandpass";filter.frequency.value=part.from;filter.Q.value=.9;
          sample.connect(filter);filter.connect(gain);current.nodes.push(filter);source=sample;
        }
        current.sources.push(source);current.nodes.push(source);
        source.onended=()=>{if(--current.remaining===0)this.release(current);};
        source.start(t);source.stop(end);
      }
      return true;
    }catch{
      if(voice)this.release(voice,true);
      return false;
    }
  }
}
