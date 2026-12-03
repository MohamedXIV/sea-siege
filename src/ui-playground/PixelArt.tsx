import type { ArtKind } from "./catalog";

export function EntityArt({ kind }: { kind: ArtKind }) {
  const ship = kind === "scout" || kind === "gunboat" || kind === "siege";
  const wide = kind === "siege" ? 18 : kind === "gunboat" ? 14 : 10;
  return <svg className="ss-entity-art" viewBox="0 0 48 48" aria-hidden="true" shapeRendering="crispEdges">
    {ship ? <>
      <path d={`M24 2 L${24+wide} 16 V40 L${24+wide-4} 46 H${24-wide+4} L${24-wide} 40 V16 Z`} fill="#081728" />
      <path d={`M24 5 L${24+wide-2} 17 V39 L${24+wide-5} 43 H${24-wide+5} L${24-wide+2} 39 V17 Z`} fill="#97b5c9" />
      <path d={`M24 8 L${24+wide-5} 19 V38 H${24-wide+5} V19 Z`} fill="#456d8e"/>
      <path d="M20 20h8v15h-8z" fill="#dce9e9"/><path d="M20 21h8v4h-8z" fill="#0a263e"/>
      <path d="M22 12h4v9h-4z" fill="#e4e9eb"/><path d="M18 38h12v3H18z" fill="#edb54c"/>
      {kind !== "scout" && <><rect x="17" y="10" width="14" height="10" fill="#203e57"/><rect x="22" y="4" width="4" height="15" fill="#bdced4"/></>}
    </> : <>
      <rect x="2" y="2" width="44" height="44" fill="#071b2a"/><rect x="4" y="4" width="40" height="40" fill="#617d90"/>
      <path d="M5 5h38v3H5z M5 5h3v38H5z" fill="#b1c9d1"/><path d="M8 24h32M24 8v32" stroke="#314e64" strokeWidth="2"/>
      {kind === "platform" ? <path d="M10 10h28v28H10z" fill="none" stroke="#9badb9" strokeWidth="2"/> :
      kind === "shipyard" ? <><path d="M9 10h10v28H9z M29 10h10v28H29z" fill="#c8d8df"/><rect x="19" y="11" width="10" height="27" fill="#123850"/><path d="M9 10h30v5H9z M9 34h30v4H9z" fill="#d9aa42"/><path d="M24 18l4 7v6h-8v-6z" fill="#89b9d2"/></> :
      kind === "cannon" ? <><rect x="11" y="11" width="26" height="26" fill="#adc3ce"/><rect x="15" y="15" width="18" height="18" fill="#304e69"/><rect x="21" y="5" width="6" height="23" fill="#d6e4e9"/></> :
      kind === "salvage_rig" ? <><rect x="9" y="10" width="12" height="26" fill="#c4a14b"/><rect x="25" y="10" width="12" height="26" fill="#c4a14b"/><path d="M12 14h6v4h-6zM28 14h6v4h-6z" fill="#fff0ab"/><path d="M12 25h6v5h-6zM28 25h6v5h-6z" fill="#6b5023"/></> :
      <><rect x="9" y="9" width="30" height="30" fill="#b4c9d4"/><rect x="12" y="12" width="24" height="24" fill="#426b8a"/><path d="M15 15h18v5H15zM15 28h18v5H15z" fill="#19354d"/><rect x="21" y="20" width="6" height="8" fill="#eeb74b"/></>}
      <path d="M4 4h6v3H4z M38 4h6v3h-6z M4 41h6v3H4z M38 41h6v3h-6z" fill="#e7b44a"/>
    </>}
  </svg>;
}
export function ResourceArt({ kind }: { kind: string }) {
  return <svg className={"ss-resource-art ss-resource-" + kind} viewBox="0 0 24 24" aria-hidden="true" shapeRendering="crispEdges">
    {kind === "oil" ? <><path d="M12 2L5 12v7l4 3h6l4-3v-7Z" fill="currentColor"/><path d="M8 13v5h3" fill="none" stroke="#fff2b3" strokeWidth="2"/></> :
    kind === "isotope" ? <><path d="M12 1L22 9l-4 12H6L2 9Z" fill="currentColor"/><path d="M12 1v20L2 9Z" fill="#fff" opacity=".3"/></> :
    <><path d="M2 10l6-6h12l2 10-6 6H3Z" fill="currentColor"/><path d="M2 10h14l4-6M16 10v10" stroke="#eff9ff" strokeWidth="1.5" fill="none"/><path d="M3 20h13l6-6v-3l-6 5H3z" fill="#152c42" opacity=".5"/></>}
  </svg>;
}
