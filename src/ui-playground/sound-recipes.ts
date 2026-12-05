export type SoundPart = Readonly<{
  kind: "tone" | "noise"; offset: number; duration: number; gain: number;
  from: number; to: number; wave?: OscillatorType;
}>;
const tone = (from:number,to:number,duration:number,offset=0,gain=.24,wave:OscillatorType="triangle"):SoundPart =>
  ({kind:"tone",from,to,duration,offset,gain,wave});
const noise = (frequency:number,duration:number,offset=0,gain=.15):SoundPart =>
  ({kind:"noise",from:frequency,to:frequency,duration,offset,gain});

/** Original short naval-console cues; no recorded media. Seconds and Hz. */
export const UI_SOUNDS = {
  click: [noise(2100,.045),tone(210,90,.055,0,.24)],
  select: [tone(540,760,.075),tone(880,920,.065,.055,.17,"sine")],
  open: [noise(1000,.13),tone(180,520,.16,0,.21)],
  close: [tone(480,160,.14),noise(850,.09)],
  order: [tone(480,560,.085),tone(720,900,.11,.08,.19)],
  error: [tone(200,155,.11,0,.12,"sawtooth"),tone(165,110,.14,.13,.2)],
  queue: [noise(1400,.05),tone(320,420,.09),tone(620,740,.11,.085,.2)],
  complete: [tone(440,440,.11),tone(660,660,.11,.10),tone(880,880,.18,.20,.19,"sine")],
  build: [noise(850,.08),tone(110,60,.11,0,.3),tone(1100,770,.06,.045,.1,"sine")],
  cancel: [tone(420,230,.09)],
  resource: [tone(1250,920,.09,0,.18,"sine"),tone(1650,1300,.10,.02,.09,"sine")],
  alert: [tone(450,580,.13),tone(450,580,.13,.20)],
} as const satisfies Record<string, readonly SoundPart[]>;
export type UiSound = keyof typeof UI_SOUNDS;
export const SOUND_LIMITS = { maxVoices:4, minGapMs:45, repeatGapMs:110, masterGain:.24, defaultVolume:.30 } as const;
export function isUiSound(value: string | undefined): value is UiSound {
  return value !== undefined && Object.prototype.hasOwnProperty.call(UI_SOUNDS,value);
}
export function clampVolume(value:number):number {
  return Number.isFinite(value) ? Math.max(0,Math.min(1,value)) : 0;
}
export function canPlaySound(now:number,last:number,lastSame:number,voices:number):boolean {
  return voices < SOUND_LIMITS.maxVoices &&
    now-last >= SOUND_LIMITS.minGapMs && now-lastSame >= SOUND_LIMITS.repeatGapMs;
}
