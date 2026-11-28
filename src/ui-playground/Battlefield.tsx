import { EntityArt } from "./PixelArt";
import type { Selection } from "./catalog";

const islands = [[80,80,1.1],[790,70,.9],[940,410,1.2],[100,445,.7],[520,40,.45]] as const;
export function Battlefield({ selection, onSelect, mode, onTarget, target }: {
  selection: Selection; onSelect: (s: Selection) => void; mode: string | null;
  onTarget: (x: number, y: number) => void; target: { x: number; y: number } | null;
}) {
  return <div className="ss-world">
    <svg className="ss-water-art" viewBox="0 0 1000 560" preserveAspectRatio="xMidYMid slice" aria-hidden="true" shapeRendering="crispEdges">
      <defs>
        <pattern id="lab-waves" width="73" height="43" patternUnits="userSpaceOnUse"><path d="M4 8h14m12 17h12m19 10h6M4 39h8" stroke="#3a8db1" opacity=".36" strokeWidth="2"/><path d="M16 9h10m16 17h9" stroke="#092d53" opacity=".7" strokeWidth="2"/></pattern>
        <pattern id="lab-grid" width="50" height="50" patternUnits="userSpaceOnUse"><path d="M50 0H0V50" stroke="#85cad7" opacity=".10" fill="none"/><path d="M0 0h5M0 0v5" stroke="#8cd5dd" opacity=".35"/></pattern>
      </defs>
      <rect width="1000" height="560" fill="#08436d"/><rect width="1000" height="560" fill="url(#lab-waves)"/><rect width="1000" height="560" fill="url(#lab-grid)"/>
      {islands.map(([x,y,s],i)=><g key={i} transform={`translate(${x} ${y}) scale(${s})`}>
        <path d="M-64 0h12v-23h24v-14h47v11h31v24h17v35H45v15H7v13h-40V48h-29V23h-10Z" fill="#227f97"/>
        <path d="M-55 0h12v-17h21v-12h40v11h25V4h15v25H39v14H2v10h-29V40h-26V19h-9Z" fill="#dcc484" stroke="#8dd2d8" strokeWidth="3"/>
        <path d="M-43 0h14v-12h43V0h18v17h13v9H22v12h-40V26h-25Z" fill="#557d43"/>
        {[[0,0],[-24,8],[21,17],[-8,27]].map(([a,b],j)=><g key={j} transform={`translate(${a} ${b})`}><rect x="-7" y="-7" width="14" height="14" fill="#285a3d"/><path d="M-5-5h9v8h-9z" fill="#77a74d"/></g>)}
      </g>)}
    </svg>
    <button type="button" data-sfx={mode?(mode.startsWith("Place ")?"build":"order"):"click"} className="ss-water-target" aria-label={mode ? "Choose a simulated target" : "Clear selection"} onClick={event=>{
      if (!mode) return onSelect("none");
      const rect=event.currentTarget.getBoundingClientRect();
      onTarget(event.detail === 0 ? 50 : (event.clientX-rect.left)/rect.width*100, event.detail === 0 ? 50 : (event.clientY-rect.top)/rect.height*100);
    }}/>
    <div className="ss-base" aria-hidden="true"><div className="ss-deck"/><EntityArt kind="command_core"/><EntityArt kind="workshop"/><EntityArt kind="salvage_rig"/></div>
    <button data-sfx="select" className="ss-world-entity ss-yard" aria-label="Select Shipyard" aria-pressed={selection==="shipyard"} onClick={()=>onSelect("shipyard")}><EntityArt kind="shipyard"/></button>
    <button data-sfx="select" className="ss-world-entity ss-scout" aria-label="Select Scout" aria-pressed={selection==="scout" || selection==="fleet"} onClick={()=>onSelect("scout")}><EntityArt kind="scout"/></button>
    <button data-sfx="select" className="ss-world-entity ss-fleet" aria-label="Select fleet" aria-pressed={selection==="fleet"} onClick={()=>onSelect("fleet")}><EntityArt kind="gunboat"/></button>
    <div className="ss-world-entity ss-enemy" aria-hidden="true"><EntityArt kind="siege"/></div>
    {target && <span className="ss-target-marker" style={{left:target.x+"%",top:target.y+"%"}} aria-hidden="true"/>}
  </div>;
}
