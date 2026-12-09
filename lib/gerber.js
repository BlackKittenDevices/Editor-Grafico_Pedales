/* Lector de Gerber RS-274X + Excellon (taladros) + ZIP, sin dependencias.
   Uso: const pcb = await GERBER.loadFiles([{name, text}])  ó  await GERBER.loadZip(arrayBuffer)
   Devuelve geometría en mm, centrada en el contorno de la placa, con Y hacia ABAJO (coordenadas SVG):
   {w,h, outline:'path d', fill:bool, layers:{silkTop:[{w,d}], silkBot:[...], cuTop:[...], cuBot:[...]},
    pads:{top:[...], bot:[...]}, drills:[{x,y,d}], files:[{name,kind}]}  */
(function(){
"use strict";
const IN=25.4;

/* ---------- ZIP (usa DecompressionStream nativo del navegador) ---------- */
async function unzip(buf){
  const dv=new DataView(buf), u8=new Uint8Array(buf), out=[];
  let eocd=-1;
  for(let i=u8.length-22;i>=Math.max(0,u8.length-66000);i--) if(dv.getUint32(i,true)===0x06054b50){eocd=i;break;}
  if(eocd<0) throw new Error('No es un ZIP válido');
  const n=dv.getUint16(eocd+10,true); let p=dv.getUint32(eocd+16,true);
  for(let k=0;k<n;k++){
    if(dv.getUint32(p,true)!==0x02014b50) break;
    const method=dv.getUint16(p+10,true), csize=dv.getUint32(p+20,true);
    const nlen=dv.getUint16(p+28,true), xlen=dv.getUint16(p+30,true), clen=dv.getUint16(p+32,true), loff=dv.getUint32(p+42,true);
    const name=new TextDecoder().decode(u8.subarray(p+46,p+46+nlen));
    p+=46+nlen+xlen+clen;
    if(name.endsWith('/')) continue;
    const lnl=dv.getUint16(loff+26,true), lxl=dv.getUint16(loff+28,true);
    const data=u8.subarray(loff+30+lnl+lxl, loff+30+lnl+lxl+csize);
    let raw;
    if(method===0) raw=data;
    else if(method===8){ const ds=new DecompressionStream('deflate-raw'); raw=new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(ds)).arrayBuffer()); }
    else continue;
    out.push({name:name.split('/').pop(), text:new TextDecoder('latin1').decode(raw)});
  }
  return out;
}

/* ---------- Gerber ---------- */
function parseGerber(text){
  let fmt={zero:'L',xi:2,xd:4,yi:2,yd:4}, unit=IN, aps={}, cur=null, x=0,y=0, interp=1, quad='multi', region=false, regionPts=[];
  const segs=[], flashes=[], regions=[];
  const num=(s,dec)=>{
    if(s==null) return null;
    if(s.includes('.')) return parseFloat(s)*unit;
    let sign=1; if(s[0]==='-'){sign=-1;s=s.slice(1);} else if(s[0]==='+') s=s.slice(1);
    if(fmt.zero==='T'){ const tot=(dec===fmt.xd?fmt.xi:fmt.yi)+dec; while(s.length<tot) s+='0'; }
    return sign*parseInt(s,10)/Math.pow(10,dec)*unit;
  };
  // separar bloques extendidos %...% de los comandos normales
  const parts=text.replace(/\r/g,'').split('%');
  const cmds=[];
  parts.forEach((pt,i)=>{ if(i%2===1) cmds.push({ext:pt.replace(/\n/g,'')}); else pt.replace(/\n/g,'').split('*').forEach(c=>{ c=c.trim(); if(c) cmds.push({c}); }); });
  for(const o of cmds){
    if(o.ext!=null){
      for(const e of o.ext.split('*')){
        if(e.startsWith('FS')){ const m=e.match(/FS([LT])?[AI]?.*X(\d)(\d)Y(\d)(\d)/); if(m) fmt={zero:m[1]||'L',xi:+m[2],xd:+m[3],yi:+m[4],yd:+m[5]}; }
        else if(e.startsWith('MO')) unit = e.includes('MM')?1:IN;
        else if(e.startsWith('AD')){
          const m=e.match(/ADD(\d+)([A-Za-z_][A-Za-z0-9_.]*),?([\d.X]*)/); if(!m) continue;
          const pr=(m[3]||'').split('X').filter(Boolean).map(Number);
          const t=m[2]; let a;
          if(t==='C') a={t:'c',d:(pr[0]||0)*unit};
          else if(t==='R') a={t:'r',w:(pr[0]||0)*unit,h:(pr[1]||pr[0]||0)*unit};
          else if(t==='O') a={t:'o',w:(pr[0]||0)*unit,h:(pr[1]||pr[0]||0)*unit};
          else if(t==='P') a={t:'c',d:(pr[0]||0)*unit};
          else a={t:'c',d:0.2,macro:true};
          aps[m[1]]=a;
        }
      }
      continue;
    }
    let c=o.c;
    if(c.startsWith('G04')) continue;
    if(/^M0?2$|^M00$/.test(c)) break;
    let g;
    while((g=c.match(/^G(\d+)/))){
      const n=+g[1]; c=c.slice(g[0].length);
      if(n===1) interp=1; else if(n===2) interp=2; else if(n===3) interp=3;
      else if(n===74) quad='single'; else if(n===75) quad='multi';
      else if(n===36){ region=true; regionPts=[]; } else if(n===37){ if(regionPts.length>2) regions.push(regionPts); region=false; regionPts=[]; }
      else if(n===70) unit=IN; else if(n===71) unit=1;
      else if(n===54||n===55){}
    }
    if(!c) continue;
    const dm=c.match(/D(\d+)$/); let d=dm?+dm[1]:null;
    if(d!==null&&d>=10&&!/[XYIJ]/.test(c)){ cur=aps[dm[1]]||null; continue; }
    const X=c.match(/X([+-]?[\d.]+)/), Y=c.match(/Y([+-]?[\d.]+)/), I=c.match(/I([+-]?[\d.]+)/), J=c.match(/J([+-]?[\d.]+)/);
    const nx=X?num(X[1],fmt.xd):x, ny=Y?num(Y[1],fmt.yd):y;
    if(d===null) d=1;
    if(d===2){ x=nx;y=ny; if(region){ if(regionPts.length>2) regions.push(regionPts); regionPts=[[x,y]]; } continue; }
    if(d===3){ x=nx;y=ny; if(cur) flashes.push({x,y,ap:cur}); continue; }
    if(d===1){
      const w=cur&&cur.t==='c'?cur.d:(cur?Math.min(cur.w,cur.h):0.15);
      let pts=[[x,y],[nx,ny]];
      if(interp!==1){
        const ii=I?num(I[1],fmt.xd):0, jj=J?num(J[1],fmt.yd):0;
        let cx=x+ii, cy=y+jj;
        if(quad==='single'){ // elegir el centro con signos que mejor cierre el arco
          let best=null; for(const sx of [1,-1]) for(const sy of [1,-1]){ const ccx=x+sx*Math.abs(ii), ccy=y+sy*Math.abs(jj);
            const e=Math.abs(Math.hypot(x-ccx,y-ccy)-Math.hypot(nx-ccx,ny-ccy)); if(!best||e<best.e) best={e,ccx,ccy}; } cx=best.ccx; cy=best.ccy; }
        const r=Math.hypot(x-cx,y-cy); let a0=Math.atan2(y-cy,x-cx), a1=Math.atan2(ny-cy,nx-cx);
        if(interp===3){ if(a1<=a0) a1+=2*Math.PI; } else { if(a1>=a0) a1-=2*Math.PI; }
        if(quad==='single'&&Math.abs(a1-a0)>Math.PI/2+1e-3) a1 = interp===3? a1-2*Math.PI : a1+2*Math.PI;
        const n=Math.max(6,Math.ceil(Math.abs(a1-a0)/(Math.PI/24)));
        pts=[]; for(let i=0;i<=n;i++){ const a=a0+(a1-a0)*i/n; pts.push([cx+r*Math.cos(a),cy+r*Math.sin(a)]); }
      }
      if(region){ regionPts.push(...pts.slice(regionPts.length?1:0)); }
      else for(let i=1;i<pts.length;i++) segs.push({x1:pts[i-1][0],y1:pts[i-1][1],x2:pts[i][0],y2:pts[i][1],w});
      x=nx;y=ny;
    }
  }
  return {segs,flashes,regions};
}

/* ---------- Excellon ---------- */
function parseDrill(text){
  let unit=IN, mode='TZ', ii=2, dd=4, tools={}, t=null, x=0,y=0; const holes=[];
  const lines=text.replace(/\r/g,'').split('\n').map(l=>l.trim()).filter(Boolean);
  const num=s=>{ if(s.includes('.')) return parseFloat(s)*unit;
    let sign=1; if(s[0]==='-'){sign=-1;s=s.slice(1);} else if(s[0]==='+') s=s.slice(1);
    if(mode==='LZ'){ while(s.length<ii+dd) s+='0'; }
    return sign*parseInt(s,10)/Math.pow(10,dd)*unit; };
  for(const l of lines){
    if(l.startsWith(';')){ const m=l.match(/FILE_FORMAT=(\d):(\d)/); if(m){ii=+m[1];dd=+m[2];} continue; }
    if(/^(INCH|M72)/.test(l)){ unit=IN; ii=2; dd=4; if(l.includes('LZ')) mode='LZ'; else if(l.includes('TZ')) mode='TZ'; continue; }
    if(/^(METRIC|M71)/.test(l)){ unit=1; ii=3; dd=3; if(l.includes('LZ')) mode='LZ'; else if(l.includes('TZ')) mode='TZ';
      const f=l.match(/0+\.0+/); if(f){ const [a,b]=f[0].split('.'); ii=a.length; dd=b.length; } continue; }
    let m=l.match(/^T(\d+)(?:[^C]*)C([\d.]+)/);
    if(m){ tools[+m[1]]=parseFloat(m[2])*unit; t=+m[1]; continue; }
    m=l.match(/^T(\d+)$/); if(m){ t=+m[1]; continue; }
    if(/^[XY]/.test(l)){
      const X=l.match(/X([+-]?[\d.]+)/), Y=l.match(/Y([+-]?[\d.]+)/);
      if(X) x=num(X[1]); if(Y) y=num(Y[1]);
      if(/G85/.test(l)) continue;
      holes.push({x,y,d:tools[t]||0.8});
    }
  }
  return holes;
}

/* ---------- clasificación de capas por nombre / contenido ---------- */
function classify(name,text){
  const n=name.toLowerCase();
  const isDrill = /^\s*M48/m.test(text) || (/\.(drl|xln|drd|exc|nc)$/.test(n) && !/%FS/.test(text));
  if(isDrill) return 'drill';
  if(!/%FS|%MO|G0?4|D0?[123]\*/.test(text)) return 'ignore';
  if(/paste|resist|mask|\.gts$|\.gbs$|\.gtp$|\.gbp$|\.stc$|\.sts$|\.crc$|\.crs$|readme|read-me/.test(n)) return 'ignore';
  if(/mechanical|outline|edge|\.gko$|\.gm1$|\.gml$|\.dim$|profile|board ?shape|\.mill/.test(n)) return 'outline';
  if(/silk|legend|overlay|\.gto$|\.gbo$|\.plc$|\.pls$|\.sst$|\.ssb$/.test(n)) return /bottom|bot\b|\.gbo$|\.pls$|\.ssb$|b[._]silk/.test(n)?'silkBot':'silkTop';
  if(/copper|\.gtl$|\.gbl$|\.cmp$|\.sol$|f[._]cu|b[._]cu|top layer|bottom layer/.test(n)) return /bottom|\.gbl$|\.sol$|b[._]cu/.test(n)?'cuBot':'cuTop';
  return 'ignore';
}

/* ---------- arma la placa ---------- */
function build(files){
  const L={outline:[],silkTop:[],silkBot:[],cuTop:[],cuBot:[]}, F={cuTop:[],cuBot:[],outline:[]}; let drills=[]; const info=[];
  for(const f of files){
    const kind=classify(f.name,f.text); info.push({name:f.name,kind});
    if(kind==='ignore') continue;
    try{
      if(kind==='drill') drills=drills.concat(parseDrill(f.text));
      else { const g=parseGerber(f.text); L[kind]=L[kind].concat(g.segs);
        if(kind==='cuTop'||kind==='cuBot') F[kind]=F[kind].concat(g.flashes);
        if(kind==='outline') g.regions.forEach(r=>{ for(let i=1;i<r.length;i++) L.outline.push({x1:r[i-1][0],y1:r[i-1][1],x2:r[i][0],y2:r[i][1],w:0.1}); }); }
    }catch(e){ info[info.length-1].error=String(e); }
  }
  // límites: contorno, si no hay, todo lo demás
  let pts=[]; const add=s=>{ pts.push([s.x1,s.y1],[s.x2,s.y2]); };
  L.outline.forEach(add);
  const hasOutline=pts.length>0;
  if(!hasOutline){ ['silkTop','cuTop','cuBot'].forEach(k=>L[k].forEach(add)); drills.forEach(d=>pts.push([d.x,d.y])); F.cuTop.concat(F.cuBot).forEach(f=>pts.push([f.x,f.y])); }
  if(!pts.length) throw new Error('No encontré geometría en esos archivos');
  const xs=pts.map(p=>p[0]), ys=pts.map(p=>p[1]);
  const x0=Math.min(...xs),x1=Math.max(...xs),y0=Math.min(...ys),y1=Math.max(...ys);
  const cx=(x0+x1)/2, cy=(y0+y1)/2, T=(x,y)=>[(x-cx),-(y-cy)];
  const f2=v=>Math.round(v*1000)/1000;
  const toPaths=segs=>{ // agrupa por ancho y une tramos contiguos
    const byW={};
    for(const s of segs){ const k=f2(s.w); (byW[k]=byW[k]||[]).push(s); }
    return Object.entries(byW).map(([w,ss])=>{
      let d='', lx=null, ly=null;
      for(const s of ss){ const [a,b]=T(s.x1,s.y1), [c,e]=T(s.x2,s.y2);
        if(lx===null||Math.abs(lx-a)>1e-4||Math.abs(ly-b)>1e-4) d+=`M${f2(a)} ${f2(b)}`;
        d+=`L${f2(c)} ${f2(e)}`; lx=c; ly=e; }
      return {w:+w,d};
    });
  };
  const padList=fl=>fl.map(f=>{ const [x,y]=T(f.x,f.y); const a=f.ap; return a.t==='c'?{t:'c',x:f2(x),y:f2(y),d:f2(a.d)}:{t:a.t,x:f2(x),y:f2(y),w:f2(a.w),h:f2(a.h)}; });
  // contorno cerrado como un solo path
  const outline=toPaths(L.outline.map(s=>({...s,w:0.1}))).map(p=>p.d).join('');
  return {
    w:f2(x1-x0), h:f2(y1-y0), outline: outline || `M${f2(-(x1-x0)/2)} ${f2(-(y1-y0)/2)}h${f2(x1-x0)}v${f2(y1-y0)}h${f2(-(x1-x0))}Z`,
    hasOutline,
    layers:{silkTop:toPaths(L.silkTop), silkBot:toPaths(L.silkBot), cuTop:toPaths(L.cuTop), cuBot:toPaths(L.cuBot)},
    pads:{top:padList(F.cuTop), bot:padList(F.cuBot)},
    drills:drills.map(d=>{ const [x,y]=T(d.x,d.y); return {x:f2(x),y:f2(y),d:f2(d.d)}; }),
    files:info
  };
}

const API={ unzip, parseGerber, parseDrill, classify, build,
  async loadZip(buf){ return build(await unzip(buf)); },
  loadFiles(files){ return build(files); } };
if(typeof window!=='undefined') window.GERBER=API;
if(typeof module!=='undefined') module.exports=API;
})();
