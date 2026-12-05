/** Local presentation only; quarter-cell quantization suppresses subpixel churn. */
export type CameraFocus=Readonly<{matchId:bigint;x:number;y:number}>;
export function createCameraFocusStore(){
  let snapshot:CameraFocus|null=null;
  const listeners=new Set<()=>void>();
  const publish=(next:CameraFocus|null)=>{
    if(next){
      if(!Number.isFinite(next.x)||!Number.isFinite(next.y))return;
      next={matchId:next.matchId,x:Math.round(next.x*4)/4,y:Math.round(next.y*4)/4};
    }
    if(snapshot===next||(snapshot&&next&&snapshot.matchId===next.matchId&&snapshot.x===next.x&&snapshot.y===next.y))return;
    snapshot=next;
    for(const listener of listeners)listener();
  };
  return {getSnapshot:()=>snapshot,subscribe:(fn:()=>void)=>{listeners.add(fn);return ()=>{listeners.delete(fn)}},publish};
}
export const cameraFocusStore=createCameraFocusStore();
export function focusForMatch(snapshot:CameraFocus|null,matchId:bigint|undefined,cells:number,home?:{gridX:number;gridY:number;width:number;height:number}){
  const point=snapshot&&snapshot.matchId===matchId?snapshot:home?{x:home.gridX+home.width/2,y:home.gridY+home.height/2}:null;
  if(!point)return null;
  return {x:Math.max(0,Math.min(cells,point.x)),y:Math.max(0,Math.min(cells,point.y))};
}
