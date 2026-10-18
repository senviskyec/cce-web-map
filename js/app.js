// CCE Exposure Explorer
// Loads two data files, then draws the map and charts with D3.
// The data files are made in R (see export_for_web.R).

// Both data files are loaded by <script> tags in index.html before this one,
// so they work even when index.html is opened straight from disk.
if (window.CCE_DATA && window.CCE_COUNTIES) {
  document.getElementById('loading').hidden = true;
  main(window.CCE_DATA, window.CCE_COUNTIES);
} else {
  document.getElementById('loading').textContent =
    'Data files did not load. Check that data/cce_data.js and data/counties.js sit next to index.html.';
}

function main(D, TOPO) {
  const RAMPS = {heat:d3.interpolateOranges, cold:d3.interpolateBlues, tc:d3.interpolatePurples,
    drought:d3.interpolateYlOrBr, wbgt:d3.interpolateReds, utci:d3.interpolateOrRd, smoke:d3.interpolateGreys};
  const NOTES = {
    heat:'Days in a ≥2-day heatwave above the county’s historical 95th percentile.',
    cold:'Days in a ≥2-day cold wave below the county’s historical 5th percentile.',
    tc:'Days with a tropical-cyclone track within 250 km of the county.',
    drought:'Days the county was flagged in severe drought (USDM D2 or worse).',
    wbgt:'Daily mean wet-bulb globe temperature, averaged over the period.',
    utci:'Daily mean Universal Thermal Climate Index, averaged over the period.',
    smoke:'Daily wildfire-smoke PM2.5 concentration, averaged. Available 2006 onward.'
  };
  const YEARS = D.years, NY = YEARS.length;
  const idx = new Map(D.fips.map((f,i)=>[f,i]));
  const state = {v:'heat', year:2024, all:false, sel:idx.get('48201') ?? 0};
  const fmtInt = d3.format(','), tip = document.getElementById('tip');
  const meta = k => D.vars.find(v=>v.key===k);
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();

  function fmtVal(k, x){ if (x==null||isNaN(x)) return '—'; const m=meta(k);
    if (m.kind==='days') return (Math.abs(x)<10 && x%1 ? x.toFixed(1) : fmtInt(Math.round(x)))+' days';
    return x.toFixed(k==='smoke'?2:1)+' '+m.unit; }
  function countyVal(k,i){ const row=D.county[k][i];
    if (!state.all) return row[state.year-2000];
    const v=row.filter(x=>x!=null); return v.length? d3.mean(v):null; }

  /* ---- controls ---- */
  const seg = d3.select('#vars');
  seg.selectAll('button').data(D.vars).join('button')
    .text(d=>({heat:'Heatwave',cold:'Cold wave',tc:'Tropical cyclone',drought:'Severe drought',wbgt:'WBGT',utci:'UTCI',smoke:'Smoke PM2.5'})[d.key])
    .attr('aria-pressed',d=>d.key===state.v)
    .on('click',(e,d)=>{state.v=d.key; seg.selectAll('button').attr('aria-pressed',x=>x.key===state.v); render();});
  const yr = document.getElementById('year'), allb = document.getElementById('allyrs'), playb=document.getElementById('play');
  yr.addEventListener('input',()=>{state.year=+yr.value; state.all=false; allb.setAttribute('aria-pressed','false'); render();});
  allb.addEventListener('click',()=>{state.all=!state.all; allb.setAttribute('aria-pressed',String(state.all)); stop(); render();});
  let timer=null;
  function stop(){ if(timer){clearInterval(timer);timer=null;playb.textContent='Play';} }
  playb.addEventListener('click',()=>{ if(timer) return stop();
    state.all=false; allb.setAttribute('aria-pressed','false'); if(state.year>=2024) state.year=1999;
    playb.textContent='Pause';
    timer=setInterval(()=>{ state.year++; yr.value=state.year; render(); if(state.year>=2024) stop(); }, 650); });

  /* ---- tooltip ---- */
  function showTip(e, html){ tip.innerHTML=html; tip.hidden=false;
    const r=tip.getBoundingClientRect(); let x=e.clientX+14, y=e.clientY+14;
    if (x+r.width>innerWidth-8) x=e.clientX-r.width-14; if (y+r.height>innerHeight-8) y=e.clientY-r.height-14;
    tip.style.left=x+'px'; tip.style.top=y+'px'; }
  const hideTip=()=>{tip.hidden=true};

  /* ---- map ---- */
  const conus = g => !['02','15','72','60','66','69','78'].includes(g.id.slice(0,2));
  const counties = topojson.feature(TOPO, {type:'GeometryCollection', geometries:TOPO.objects.counties.geometries.filter(conus)}).features;
  const statesMesh = topojson.mesh(TOPO, {type:'GeometryCollection', geometries:TOPO.objects.states.geometries.filter(conus)}, (a,b)=>a!==b);
  const box = d3.geoPath().bounds({type:'FeatureCollection',features:counties});
  const pad=4, W=box[1][0]-box[0][0]+pad*2, H=box[1][1]-box[0][1]+pad*2;
  const path = d3.geoPath();
  const msvg = d3.select('#map').append('svg').attr('viewBox',[box[0][0]-pad,box[0][1]-pad,W,H]).attr('role','img');
  const cpaths = msvg.append('g').selectAll('path').data(counties).join('path').attr('class','c').attr('d',path)
    .on('mousemove',(e,f)=>{ const i=idx.get(f.id); if(i==null) return;
      showTip(e, `<b>${D.name[i]??f.id}</b><br><span class="v">${fmtVal(state.v,countyVal(state.v,i))}</span> <span class="m">${state.all?'per-year avg':state.year}</span><br><span class="m">Pop ${D.pop[i]!=null?fmtInt(D.pop[i]):'—'} · AC ${D.ac[i]??'—'}%</span>`); })
    .on('mouseleave',hideTip)
    .on('click',(e,f)=>{ const i=idx.get(f.id); if(i!=null){state.sel=i; renderCounty(); drawSel();} });
  msvg.append('path').attr('class','states').attr('d',path(statesMesh));
  const selG = msvg.append('g');
  function drawSel(){ const f=counties.find(c=>c.id===D.fips[state.sel]); selG.selectAll('path').data(f?[f]:[]).join('path').attr('class','sel').attr('d',path); }

  function colorScale(vals){
    const ramp = RAMPS[state.v];
    const t = i => 0.12 + i*0.83;
    const q = [1,2,3,4,5,6].map(p=>d3.quantileSorted(vals,p/7));
    const th = [...new Set(q.map(x=>+x.toFixed(state.v==='smoke'?2:1)))].filter(x=>x>vals[0]);
    const n = th.length+1;
    const range = d3.range(n).map(i=>ramp(t(n===1?1:i/(n-1))));
    return d3.scaleThreshold().domain(th).range(range);
  }
  function renderMap(){
    const k=state.v, vals=[]; const cur=D.fips.map((f,i)=>{const v=countyVal(k,i); if(v!=null) vals.push(v); return v;});
    vals.sort(d3.ascending);
    const na = css('--na');
    if (!vals.length){ cpaths.attr('fill',na); d3.select('#ramp').html(''); return; }
    const sc=colorScale(vals);
    cpaths.attr('fill',f=>{const i=idx.get(f.id); const v=i==null?null:cur[i]; return v==null?na:sc(v);});
    const th=sc.domain(), dec = k==='smoke'?2:(meta(k).kind==='days'&&vals[vals.length-1]<20?1:0);
    const f=x=>d3.format(','+'.'+dec+'f')(x);
    const labels = sc.range().map((c,i)=> i===0 ? '< '+f(th[0]??vals[vals.length-1]) : i===th.length ? '≥ '+f(th[i-1]) : f(th[i-1])+'–'+f(th[i]));
    d3.select('#ramp').selectAll('div').data(sc.range()).join('div').html((c,i)=>`<i style="background:${c}"></i>${labels[i]}`);
  }

  /* ---- line/bar chart helpers ---- */
  function frame(sel, w, h, m){ const root=d3.select(sel); root.selectAll('svg').remove();
    return root.append('svg').attr('viewBox',[0,0,w,h]).attr('width','100%').style('display','block').append('g').attr('transform',`translate(${m.l},${m.t})`); }

  function lineChart(sel, series, {yLabel, w=520, h=230, fmt}){
    const m={l:46,r:14,t:10,b:26}, iw=w-m.l-m.r, ih=h-m.t-m.b, g=frame(sel,w,h,m);
    const all=series.flatMap(s=>s.values).filter(v=>v!=null);
    const x=d3.scaleLinear().domain([2000,2024]).range([0,iw]);
    const lo=d3.min(all), hi=d3.max(all);
    const y=d3.scaleLinear().domain([Math.min(0,lo), hi>0?hi:1]).nice().range([ih,0]);
    g.append('g').attr('class','grid').selectAll('line').data(y.ticks(4)).join('line').attr('x1',0).attr('x2',iw).attr('y1',y).attr('y2',y);
    g.append('g').attr('class','axis').attr('transform',`translate(0,${ih})`).call(d3.axisBottom(x).tickValues([2000,2006,2012,2018,2024]).tickFormat(d3.format('d')).tickSizeOuter(0));
    g.append('g').call(d3.axisLeft(y).ticks(4).tickSize(0).tickFormat(d3.format('~s'))).call(a=>a.select('.domain').remove()).selectAll('text').attr('x',-6);
    const ln=d3.line().defined(d=>d!=null).x((d,i)=>x(YEARS[i])).y(d=>y(d));
    series.forEach(s=>{
      g.append('path').attr('d',ln(s.values)).attr('fill','none').attr('stroke',s.color).attr('stroke-width',2).attr('stroke-dasharray',s.dash||null).attr('stroke-linejoin','round');
      const li=s.values.map((v,i)=>v!=null?i:-1).filter(i=>i>=0).pop();
      if(li!=null && s.endDot) g.append('circle').attr('cx',x(YEARS[li])).attr('cy',y(s.values[li])).attr('r',4).attr('fill',s.color).attr('stroke',css('--surface')).attr('stroke-width',2);
    });
    // crosshair + tooltip
    const cross=g.append('line').attr('y1',0).attr('y2',ih).attr('stroke',css('--ink-3')).attr('stroke-dasharray','2,3').style('opacity',0);
    const dots=g.append('g');
    g.append('rect').attr('width',iw).attr('height',ih).attr('fill','transparent')
      .on('mousemove',e=>{ const [mx]=d3.pointer(e); const yv=Math.round(x.invert(mx)), i=yv-2000; if(i<0||i>=NY) return;
        cross.attr('x1',x(yv)).attr('x2',x(yv)).style('opacity',1);
        dots.selectAll('circle').data(series.filter(s=>s.values[i]!=null)).join('circle').attr('cx',x(yv)).attr('cy',s=>y(s.values[i])).attr('r',4).attr('fill',s=>s.color).attr('stroke',css('--surface')).attr('stroke-width',2);
        showTip(e, `<b>${yv}</b>`+series.map(s=>`<br><span class="m">${s.name}</span> <span class="v">${fmt(s.values[i])}</span>`).join('')); })
      .on('mouseleave',()=>{cross.style('opacity',0); dots.selectAll('*').remove(); hideTip();});
  }

  function barChart(sel, values, {w=520,h=230,fmt,color}){
    const m={l:46,r:10,t:10,b:26}, iw=w-m.l-m.r, ih=h-m.t-m.b, g=frame(sel,w,h,m);
    const months=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const x=d3.scaleBand().domain(months).range([0,iw]).paddingInner(.22).paddingOuter(.1);
    const lo=Math.min(0,d3.min(values)), y=d3.scaleLinear().domain([lo,d3.max(values)||1]).nice().range([ih,0]);
    g.append('g').attr('class','grid').selectAll('line').data(y.ticks(4)).join('line').attr('x1',0).attr('x2',iw).attr('y1',y).attr('y2',y);
    g.append('g').attr('class','axis').attr('transform',`translate(0,${y(0)})`).call(d3.axisBottom(x).tickSizeOuter(0).tickSize(0)).selectAll('text').attr('dy','1.1em');
    g.append('g').call(d3.axisLeft(y).ticks(4).tickSize(0).tickFormat(d3.format('~g'))).call(a=>a.select('.domain').remove()).selectAll('text').attr('x',-6);
    const r=3;
    g.append('g').selectAll('path').data(values).join('path').attr('fill',color)
      .attr('d',(v,i)=>{ const x0=x(months[i]), bw=x.bandwidth(), y0=y(0), y1=y(v), top=Math.min(y0,y1), hh=Math.abs(y1-y0), rr=Math.min(r,hh);
        return v>=0 ? `M${x0},${y0}V${top+rr}Q${x0},${top} ${x0+rr},${top}H${x0+bw-rr}Q${x0+bw},${top} ${x0+bw},${top+rr}V${y0}Z`
                    : `M${x0},${y0}V${top+hh-rr}Q${x0},${top+hh} ${x0+rr},${top+hh}H${x0+bw-rr}Q${x0+bw},${top+hh} ${x0+bw},${top+hh-rr}V${y0}Z`; });
    g.append('g').selectAll('rect').data(values).join('rect').attr('x',(v,i)=>x(months[i])-x.step()*x.paddingInner()/2).attr('width',x.step()).attr('y',0).attr('height',ih).attr('fill','transparent')
      .on('mousemove',(e,v)=>{const i=values.indexOf(v); showTip(e,`<b>${months[i]}</b><br><span class="v">${fmt(v)}</span>`);}).on('mouseleave',hideTip);
  }

  /* ---- panels ---- */
  function natCountyMean(k){ return YEARS.map((_,j)=>{ const v=D.county[k].map(r=>r[j]).filter(x=>x!=null); return v.length?d3.mean(v):null; }); }
  function renderCounty(){
    const i=state.sel, k=state.v, m=meta(k);
    document.getElementById('cname').textContent = D.name[i] ?? ('County '+D.fips[i]);
    document.getElementById('cfips').textContent = 'FIPS '+D.fips[i];
    document.getElementById('fpop').innerHTML = D.pop[i]!=null? d3.format('.3~s')(D.pop[i]).replace('G','B') : '—';
    document.getElementById('fac').innerHTML = D.ac[i]!=null? D.ac[i]+'<small>%</small>' : '—';
    document.getElementById('fpov').innerHTML = D.pov[i]!=null? D.pov[i]+'<small>%</small>' : '—';
    document.getElementById('trendTitle').textContent = m.label + (m.kind==='days'?' per year':', annual mean');
    lineChart('#trend',[
      {name:'This county', values:D.county[k][i], color:css('--accent'), endDot:true},
      {name:'CONUS avg', values:natCountyMean(k), color:css('--ink-3'), dash:'5,4'}],
      {w:420,h:210,fmt:x=>fmtVal(k,x)});
  }
  function renderNational(){
    const k=state.v, m=meta(k), color=css('--accent');
    const pct = m.kind==='days';
    document.getElementById('natTitle').textContent = pct ? `${m.label}: share of all county-days, by year` : `${m.label}: CONUS mean, by year`;
    document.getElementById('natSub').textContent = pct ? 'Percent of the ~1.1 million county-days in each year' : 'Mean of every county-day in the year';
    const f = x => x==null?'—': pct ? x.toFixed(2)+'%' : x.toFixed(k==='smoke'?2:1)+' '+m.unit;
    lineChart('#nat',[{name:pct?'Share of county-days':'CONUS mean', values:D.national[k], color, endDot:true}],{fmt:f});
    document.getElementById('monTitle').textContent = `${m.label}: seasonality`;
    document.getElementById('monSub').textContent = pct ? 'Percent of county-days in each calendar month, 2000–2024' : 'Mean by calendar month, 2000–2024';
    barChart('#mon', D.monthly[k], {fmt:f, color});
  }
  function render(){
    const m=meta(state.v);
    document.getElementById('yrlab').textContent = state.all ? '2000–24' : state.year;
    document.getElementById('mapTitle').textContent = m.label + (state.all ? (m.kind==='days'?', average per year':', 25-year mean') : ', '+state.year);
    document.getElementById('mapSub').textContent = NOTES[state.v];
    renderMap(); renderCounty(); renderNational();
  }
  render(); drawSel();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change',render);
  new MutationObserver(render).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
}
