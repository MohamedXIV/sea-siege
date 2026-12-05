import {describe,it,expect} from "vitest";
import {createCameraFocusStore,focusForMatch} from "../src/game/camera-focus-store";
describe("match-scoped minimap camera focus",()=>{
  it("uses home before camera data, never a previous match",()=>{
    const home={gridX:41,gridY:41,width:3,height:3};
    expect(focusForMatch(null,2n,56,home)).toEqual({x:42.5,y:42.5});
    expect(focusForMatch({matchId:1n,x:3,y:4},2n,56,home)).toEqual({x:42.5,y:42.5});
    expect(focusForMatch(null,2n,56)).toBeNull();
  });
  it("follows actual camera and clamps endless visual sea at map edges",()=>{
    expect(focusForMatch({matchId:2n,x:-2,y:80},2n,56)).toEqual({x:0,y:56});
  });
  it("retains stable snapshot on tiny changes, unsubscribes and resets",()=>{
    const store=createCameraFocusStore();let calls=0;
    const stop=store.subscribe(()=>calls++);
    store.publish({matchId:1n,x:3.01,y:4.01});const previous=store.getSnapshot();
    store.publish({matchId:1n,x:3.02,y:4.02});expect(store.getSnapshot()).toBe(previous);
    store.publish({matchId:1n,x:3.26,y:4});expect(calls).toBe(2);
    store.publish({matchId:2n,x:3.26,y:4});expect(calls).toBe(3);
    stop();store.publish(null);expect(store.getSnapshot()).toBeNull();expect(calls).toBe(3);
  });
});
