<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow">
<title>Crown Admin Terminal</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&family=Manrope:wght@400;500;600;700&family=Space+Grotesk:wght@500;600;700&display=swap" rel="stylesheet">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">
<style>
  :root{
    --bg:#050405;--rail:#0A0709;--panel:#0E0A0D;--panel2:#130D11;--line:rgba(255,45,149,.16);--line2:rgba(255,45,149,.34);
    --ink:#F2EDE4;--white:#FFFFFF;--muted:#A99F91;--faint:#7A7165;
    --pink:#FF2D95;--pink2:#FF6FB6;--deep:#C81E73;--wash:rgba(255,45,149,.08);
    --green:#58B88A;--amber:#E0A63A;--red:#E0566C;
    --head:'Space Grotesk',sans-serif;--sans:'Manrope',system-ui,sans-serif;--mono:'JetBrains Mono',ui-monospace,monospace;
  }
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{height:100%}
  body{background:var(--bg);color:var(--ink);font-family:var(--sans);font-size:14.5px;line-height:1.45;-webkit-font-smoothing:antialiased;font-variant-ligatures:none;font-feature-settings:"calt" 0,"liga" 0;
    background-image:radial-gradient(900px 520px at 12% -8%,rgba(255,45,149,.10),transparent 60%),radial-gradient(700px 500px at 105% 108%,rgba(200,30,115,.08),transparent 60%)}
  button{font-family:inherit;color:inherit}
  a{color:var(--pink2);text-decoration:none}
  .app{display:grid;grid-template-columns:236px minmax(0,1fr);min-height:100vh}

  /* ---- rail ---- */
  .rail{background:linear-gradient(180deg,var(--rail),#070506);border-right:1px solid var(--line);position:sticky;top:0;height:100vh;display:flex;flex-direction:column;padding:20px 14px 16px}
  .brand{display:flex;gap:11px;align-items:center;padding:2px 8px 20px}
  .brand svg{filter:drop-shadow(0 0 7px rgba(255,45,149,.55))}
  .brand b{font-family:var(--head);font-size:1.02rem;letter-spacing:.14em;color:var(--white);display:block}
  .brand span{font-family:var(--head);font-size:.55rem;letter-spacing:.3em;color:var(--pink)}
  .nav{display:flex;flex-direction:column;gap:2px}
  .nav button{display:flex;align-items:center;gap:11px;width:100%;text-align:left;background:transparent;border:1px solid transparent;border-radius:7px;
    padding:9px 10px;font-size:.92rem;font-weight:600;color:var(--muted);cursor:pointer;transition:color .15s,background .15s,border-color .15s}
  .nav button svg{flex:none;opacity:.8}
  .nav button:hover{color:var(--ink);background:rgba(255,255,255,.03)}
  .nav button.on{color:var(--white);background:var(--wash);border-color:var(--line2)}
  .nav button.on svg{color:var(--pink);opacity:1}
  .nav .cnt{margin-left:auto;font-family:var(--mono);font-size:.7rem;color:var(--faint);padding:1px 6px;border-radius:9px;border:1px solid var(--line)}
  .nav .cnt.hot{color:#0D0D11;background:var(--pink);border-color:var(--pink);font-weight:700}
  .railfoot{margin-top:auto;border-top:1px solid var(--line);padding:14px 8px 0;font-size:.8rem;color:var(--muted)}
  .railfoot .who{color:var(--ink);font-weight:600;word-break:break-all}
  .railfoot .exp{font-family:var(--mono);font-size:.72rem;color:var(--faint);margin:3px 0 11px}
  .railfoot .row{display:flex;gap:7px}

  /* ---- main ---- */
  .main{min-width:0;padding:22px 30px 60px}
  .top{display:flex;align-items:flex-end;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:18px}
  .top h1{font-family:var(--head);font-weight:700;font-size:1.55rem;color:var(--white);letter-spacing:.01em}
  .top p{color:var(--muted);font-size:.9rem;margin-top:2px}
  .top .act{display:flex;align-items:center;gap:10px}
  .stamp{font-family:var(--mono);font-size:.72rem;color:var(--faint)}
  .btn{font-family:var(--sans);font-weight:600;font-size:.84rem;border-radius:6px;padding:8px 14px;cursor:pointer;border:1px solid var(--line2);background:transparent;color:var(--ink);transition:border-color .15s,color .15s,background .15s;white-space:nowrap}
  .btn:hover{border-color:var(--pink2);color:var(--white)}
  .btn.sm{padding:6px 11px;font-size:.8rem}
  .btn.pri{background:var(--pink);border-color:var(--pink);color:#0D0D11}
  .btn.pri:hover{background:var(--pink2);border-color:var(--pink2);color:#0D0D11}
  .btn.danger{border-color:rgba(224,86,108,.5);color:#F2A3B0}
  .btn.danger:hover,.btn.arm{background:rgba(224,86,108,.2);border-color:var(--red);color:#fff}
  .btn:disabled{opacity:.5;cursor:wait}
  .view{display:none}.view.on{display:block}

  .grid{display:grid;gap:14px}
  .g-2-1{grid-template-columns:minmax(0,1.7fr) minmax(0,1fr)}
  .g-1-1{grid-template-columns:repeat(2,minmax(0,1fr))}
  .g-3{grid-template-columns:repeat(3,minmax(0,1fr))}
  .mt{margin-top:14px}
  .panel{background:linear-gradient(180deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:10px;padding:16px 18px;min-width:0}
  .panel h3{font-family:var(--head);font-weight:600;font-size:.7rem;letter-spacing:.2em;text-transform:uppercase;color:var(--muted);margin-bottom:12px;display:flex;justify-content:space-between;gap:10px;align-items:center}
  .panel h3 small{font-family:var(--sans);font-weight:500;letter-spacing:0;text-transform:none;color:var(--faint);font-size:.76rem}

  /* attention list */
  .att{list-style:none;display:flex;flex-direction:column;gap:9px}
  .att li{display:flex;gap:11px;align-items:flex-start;font-size:.93rem;line-height:1.45;color:var(--ink)}
  .att i{flex:none;width:9px;height:9px;border-radius:2px;transform:rotate(45deg);margin-top:6px}
  .att .bad i{background:var(--red);box-shadow:0 0 9px rgba(224,86,108,.7)}
  .att .warn i{background:var(--amber)}
  .att .info i{background:var(--pink2);opacity:.7}
  .att .ok i{background:var(--green)}
  .att .ok{color:var(--muted)}

  /* system list */
  .sys{display:flex;flex-direction:column}
  .sys div{display:flex;align-items:center;gap:10px;padding:7px 0;border-bottom:1px solid rgba(255,255,255,.045);font-size:.9rem}
  .sys div:last-child{border-bottom:0}
  .sys i{width:8px;height:8px;border-radius:50%;flex:none}
  .sys i.g{background:var(--green);box-shadow:0 0 8px rgba(88,184,138,.6)}.sys i.a{background:var(--amber)}.sys i.r{background:var(--red);box-shadow:0 0 8px rgba(224,86,108,.6)}.sys i.n{background:#4a443d}
  .sys span{margin-left:auto;font-family:var(--mono);font-size:.74rem;color:var(--muted);text-align:right}

  /* kpis */
  .kpis{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:14px}
  .kpi{background:linear-gradient(180deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:10px;padding:14px 16px 12px;position:relative;overflow:hidden;min-width:0}
  .kpi .l{font-size:.74rem;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}
  .kpi .n{font-family:var(--head);font-weight:700;font-size:1.85rem;line-height:1.1;color:var(--white);margin-top:6px}
  .kpi .n.p{color:var(--pink)}
  .kpi .s{font-size:.78rem;color:var(--faint);margin-top:3px;min-height:1.1em}
  .kpi svg{position:absolute;right:10px;bottom:10px;width:84px;height:30px;opacity:.9}

  /* funnel */
  .funnel{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:0}
  .fstep{padding:4px 16px 2px 0;position:relative}
  .fstep + .fstep{padding-left:18px;border-left:1px dashed var(--line2)}
  .fstep .n{font-family:var(--head);font-weight:700;font-size:1.5rem;color:var(--white)}
  .fstep .l{font-size:.82rem;color:var(--muted)}
  .fstep .r{font-family:var(--mono);font-size:.72rem;color:var(--pink2);margin-top:5px}
  .fbar{height:5px;background:rgba(255,255,255,.06);border-radius:3px;margin-top:8px;overflow:hidden}
  .fbar i{display:block;height:100%;background:linear-gradient(90deg,var(--deep),var(--pink))}

  .chart{width:100%;height:auto;display:block}
  .legend{display:flex;gap:16px;margin-top:8px;font-size:.76rem;color:var(--muted)}
  .legend i{display:inline-block;width:9px;height:9px;border-radius:2px;margin-right:6px}
  .rows{width:100%;border-collapse:collapse;font-size:.88rem}
  .rows td{padding:7px 0;border-bottom:1px solid rgba(255,255,255,.045)}
  .rows tr:last-child td{border-bottom:0}
  .rows td.v{text-align:right;font-family:var(--mono);font-size:.78rem;color:var(--pink2);white-space:nowrap;padding-left:10px}
  .rows td.k{overflow:hidden;text-overflow:ellipsis;max-width:0;width:100%;white-space:nowrap}
  .meter{height:7px;background:rgba(255,255,255,.06);border-radius:4px;overflow:hidden;margin-top:6px}
  .meter i{display:block;height:100%;background:linear-gradient(90deg,var(--deep),var(--pink),var(--pink2))}
  .empty{color:var(--faint);font-size:.88rem;padding:6px 0}
  .note{font-size:.8rem;color:var(--faint);line-height:1.55;margin-top:10px}

  /* accounts */
  .bar{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-bottom:12px}
  .chips{display:flex;gap:6px;flex-wrap:wrap}
  .chip{font-size:.8rem;font-weight:600;padding:6px 11px;border-radius:20px;border:1px solid var(--line);background:transparent;color:var(--muted);cursor:pointer}
  .chip b{font-family:var(--mono);font-weight:500;color:var(--faint);margin-left:5px}
  .chip.on{border-color:var(--pink);color:var(--white);background:var(--wash)}
  .chip.on b{color:var(--pink2)}
  .search{margin-left:auto;min-width:240px;background:#000;border:1px solid var(--line2);color:var(--ink);font-family:var(--sans);font-size:.88rem;padding:8px 12px;outline:none;border-radius:6px}
  .search:focus{border-color:var(--pink2)}
  .tablewrap{border:1px solid var(--line);border-radius:10px;background:var(--panel);overflow-x:auto}
  table.t{width:100%;border-collapse:collapse;font-size:.88rem;min-width:860px}
  table.t th{font-family:var(--head);font-weight:600;font-size:.62rem;letter-spacing:.18em;text-transform:uppercase;color:var(--faint);text-align:left;padding:11px 14px;background:rgba(0,0,0,.45);border-bottom:1px solid var(--line);white-space:nowrap}
  table.t td{padding:11px 14px;border-bottom:1px solid rgba(255,255,255,.045);vertical-align:middle}
  table.t tbody tr{cursor:pointer}
  table.t tbody tr:hover{background:rgba(255,45,149,.05)}
  table.t tbody tr.sel{background:rgba(255,45,149,.09)}
  table.t tbody tr:last-child td{border-bottom:0}
  .acct b{display:block;color:var(--white);font-weight:600}
  .acct span{color:var(--muted);font-size:.82rem}
  .num{font-family:var(--mono);font-size:.78rem;color:var(--muted);white-space:nowrap}
  .tag{display:inline-block;font-family:var(--head);font-weight:600;font-size:.58rem;letter-spacing:.14em;padding:3px 7px;border-radius:4px;margin:1px 4px 1px 0;border:1px solid var(--line);color:var(--muted);white-space:nowrap}
  .tag.pro{background:var(--pink);border-color:var(--pink);color:#0D0D11}
  .tag.floor{border-color:var(--pink2);color:var(--pink2)}
  .tag.ok{border-color:rgba(88,184,138,.5);color:var(--green)}
  .tag.wait{border-color:rgba(224,166,58,.55);color:var(--amber)}
  .tag.bad{border-color:rgba(224,86,108,.6);color:var(--red)}
  .tag.adm{border-color:#fff;color:#fff}
  .use{min-width:120px}
  .use .meter{margin-top:4px;height:4px}

  /* drawer */
  .scrim{position:fixed;inset:0;background:rgba(0,0,0,.55);opacity:0;pointer-events:none;transition:opacity .2s;z-index:40}
  .scrim.on{opacity:1;pointer-events:auto}
  .drawer{position:fixed;top:0;right:0;height:100vh;width:min(440px,100vw);background:linear-gradient(180deg,#120C10,#0A0709);border-left:1px solid var(--line2);
    transform:translateX(102%);transition:transform .22s ease;z-index:41;display:flex;flex-direction:column}
  .drawer.on{transform:none}
  .dhead{padding:20px 22px 14px;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:flex-start}
  .dhead h2{font-family:var(--head);font-size:1.2rem;color:var(--white);word-break:break-word}
  .dhead p{color:var(--muted);font-size:.86rem;word-break:break-all}
  .dhead .x{margin-left:auto;background:transparent;border:1px solid var(--line);border-radius:6px;width:30px;height:30px;cursor:pointer;color:var(--muted);flex:none}
  .dbody{padding:16px 22px 28px;overflow-y:auto}
  .facts{display:grid;grid-template-columns:1fr 1fr;gap:10px 16px;margin:4px 0 6px}
  .facts div span{display:block;font-size:.68rem;letter-spacing:.12em;text-transform:uppercase;color:var(--faint)}
  .facts div b{font-family:var(--mono);font-weight:500;font-size:.84rem;color:var(--ink)}
  .dsec{margin-top:18px;padding-top:14px;border-top:1px solid var(--line)}
  .dsec h4{font-family:var(--head);font-size:.66rem;letter-spacing:.2em;text-transform:uppercase;color:var(--pink);margin-bottom:4px}
  .dsec p{font-size:.82rem;color:var(--muted);margin-bottom:10px}
  .dsec .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
  .dsec input{width:104px;background:#000;border:1px solid var(--line2);color:var(--ink);font-family:var(--mono);font-size:.86rem;padding:7px 10px;border-radius:6px;outline:none}
  .dsec input:focus{border-color:var(--pink2)}

  /* security + controls */
  .tiles{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
  .tile{background:linear-gradient(180deg,var(--panel2),var(--panel));border:1px solid var(--line);border-radius:10px;padding:13px 15px}
  .tile .n{font-family:var(--head);font-weight:700;font-size:1.5rem;color:var(--white)}
  .tile .n.hot{color:var(--red)}
  .tile .l{font-size:.8rem;color:var(--muted);margin-top:2px}
  .guard{list-style:none}
  .guard li{display:flex;gap:10px;padding:8px 0;border-bottom:1px solid rgba(255,255,255,.045);font-size:.89rem}
  .guard li:last-child{border-bottom:0}
  .guard i{flex:none;width:8px;height:8px;border-radius:50%;margin-top:6px;background:var(--green)}
  .guard li.off i{background:var(--amber)}
  .guard b{color:var(--white);font-weight:600}
  .guard span{color:var(--muted)}
  .audit{width:100%;border-collapse:collapse;font-size:.84rem}
  .audit th{font-family:var(--head);font-size:.6rem;letter-spacing:.16em;text-transform:uppercase;color:var(--faint);text-align:left;padding:6px 10px 8px 0;font-weight:600}
  .audit td{padding:7px 10px 7px 0;border-top:1px solid rgba(255,255,255,.045);vertical-align:top}
  .audit td.t{font-family:var(--mono);font-size:.74rem;color:var(--faint);white-space:nowrap}
  .audit td.a b{font-weight:600;color:var(--ink)}
  .audit td.a.bad b{color:var(--red)}.audit td.a.good b{color:var(--green)}.audit td.a.adm b{color:var(--pink2)}
  .audit td.d{color:var(--muted);word-break:break-word}
  .scroll{max-height:520px;overflow-y:auto}
  .sw{display:flex;gap:16px;align-items:flex-start;padding:14px 0;border-bottom:1px solid rgba(255,255,255,.05)}
  .sw:last-child{border-bottom:0}
  .sw b{display:block;color:var(--white);font-weight:600;font-size:.96rem}
  .sw p{color:var(--muted);font-size:.86rem;margin-top:2px;max-width:70ch}
  .toggle{margin-left:auto;flex:none;width:46px;height:26px;border-radius:14px;border:1px solid var(--line2);background:#1b1418;position:relative;cursor:pointer;transition:background .15s,border-color .15s}
  .toggle::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#7a7165;transition:transform .15s,background .15s}
  .toggle.on{background:rgba(255,45,149,.28);border-color:var(--pink)}
  .toggle.on::after{transform:translateX(20px);background:var(--pink)}
  .toggle.danger.on{background:rgba(224,86,108,.3);border-color:var(--red)}
  .toggle.danger.on::after{background:var(--red)}
  .state{font-family:var(--mono);font-size:.72rem;margin-left:8px;color:var(--faint)}
  .inline{display:flex;gap:10px;align-items:center;flex-wrap:wrap}
  .inline input{width:70px;background:#000;border:1px solid var(--line2);color:var(--ink);font-family:var(--mono);font-size:.86rem;padding:7px 10px;border-radius:6px;outline:none}

  .toast{position:fixed;left:50%;bottom:26px;transform:translate(-50%,20px);background:#17101499;backdrop-filter:blur(8px);border:1px solid var(--line2);color:var(--ink);padding:10px 16px;border-radius:8px;font-size:.88rem;opacity:0;pointer-events:none;transition:opacity .2s,transform .2s;z-index:60;max-width:min(560px,92vw)}
  .toast.on{opacity:1;transform:translate(-50%,0)}
  .toast.err{border-color:var(--red)}
  .loading{color:var(--faint);padding:60px 0;text-align:center}

  @media(max-width:1500px){.kpi svg{display:none}}
  @media(max-width:1180px){.kpis{grid-template-columns:repeat(3,minmax(0,1fr))}.tiles{grid-template-columns:repeat(2,minmax(0,1fr))}}
  @media(max-width:940px){
    .app{grid-template-columns:1fr}
    .rail{position:static;height:auto;flex-direction:row;align-items:center;gap:8px;padding:10px 12px;overflow-x:auto;border-right:0;border-bottom:1px solid var(--line)}
    .brand{padding:0 6px 0 2px}.brand div{display:none}
    .nav{flex-direction:row}.nav button{padding:8px 10px}.nav button span.lbl{white-space:nowrap}
    .railfoot{margin:0 0 0 auto;border:0;padding:0}.railfoot .who,.railfoot .exp{display:none}
    .main{padding:18px 14px 50px}
    .g-2-1,.g-1-1,.g-3{grid-template-columns:1fr}
    .kpis{grid-template-columns:repeat(2,minmax(0,1fr))}
    .funnel{grid-template-columns:repeat(2,minmax(0,1fr));row-gap:14px}
    .fstep:nth-child(3){padding-left:0;border-left:0}
    .search{margin-left:0;width:100%}
  }
  @media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
</head>
<body>
<div class="app">
  <aside class="rail">
    <div class="brand">
      <svg width="30" height="25" viewBox="0 0 36 30" fill="none" stroke="#FF2D95" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M4 24 L4 9 L12 16 L18 5 L24 16 L32 9 L32 24 Z"/><line x1="7" y1="28" x2="29" y2="28"/></svg>
      <div><b>CROWN</b><span>ADMIN TERMINAL</span></div>
    </div>
    <nav class="nav" id="nav"></nav>
    <div class="railfoot">
      <div class="who" id="who"></div>
      <div class="exp" id="exp"></div>
      <div class="row"><button class="btn sm" onclick="lockNow()">Lock</button><a class="btn sm" href="/chat">Open Crown</a></div>
    </div>
  </aside>

  <main class="main">
    <div class="top">
      <div><h1 id="vTitle">Overview</h1><p id="vSub"></p></div>
      <div class="act"><span class="stamp" id="stamp"></span><button class="btn sm" id="refreshBtn" onclick="load(true)">Refresh</button></div>
    </div>
    <div class="loading" id="loading">Opening the ledgers&hellip;</div>

    <section class="view" id="v-overview">
      <div class="grid g-2-1">
        <div class="panel"><h3>Needs your attention <small id="attCount"></small></h3><ul class="att" id="att"></ul></div>
        <div class="panel"><h3>Systems <small>checked live on every refresh</small></h3><div class="sys" id="sys"></div></div>
      </div>
      <div class="kpis mt" id="kpis"></div>
      <div class="panel mt"><h3>From visitor to customer <small>last 30 days of visitors against every account on file</small></h3><div class="funnel" id="funnel"></div></div>
      <div class="grid g-2-1 mt">
        <div class="panel"><h3>Views and visitors <small>last 14 days</small></h3><svg class="chart" id="ovChart" viewBox="0 0 640 170" preserveAspectRatio="none"></svg>
          <div class="legend"><span><i style="background:#FF2D95"></i>Page views</span><span><i style="background:#FF9CCB"></i>Unique visitors</span></div></div>
        <div class="panel"><h3>Latest activity</h3><table class="audit" id="ovAudit"></table></div>
      </div>
    </section>

    <section class="view" id="v-traffic">
      <div class="kpis" id="trKpis"></div>
      <div class="grid g-2-1 mt">
        <div class="panel"><h3>Views and visitors <small>last 14 days</small></h3><svg class="chart" id="trChart" viewBox="0 0 640 200" preserveAspectRatio="none"></svg>
          <div class="legend"><span><i style="background:#FF2D95"></i>Page views</span><span><i style="background:#FF9CCB"></i>Unique visitors</span></div>
          <p class="note">Counted by Crown's own page beacon. No cookies and no stored addresses: each visitor is a one-day scrambled fingerprint, and known crawlers are left out.</p></div>
        <div class="grid">
          <div class="panel"><h3>Top pages <small>30 days</small></h3><table class="rows" id="topPaths"></table></div>
          <div class="panel"><h3>Where visitors came from <small>30 days</small></h3><table class="rows" id="topRefs"></table></div>
        </div>
      </div>
    </section>

    <section class="view" id="v-usage">
      <div class="kpis" id="usKpis"></div>
      <div class="grid g-2-1 mt">
        <div class="panel"><h3>Model spend <small>last 14 days, shown as room credit</small></h3><svg class="chart" id="usChart" viewBox="0 0 640 200" preserveAspectRatio="none"></svg></div>
        <div class="grid">
          <div class="panel"><h3>By room <small>30 days</small></h3><div id="byRoom"></div></div>
          <div class="panel"><h3>Free trial budget <small>visitors without an account, today</small></h3><div id="trial"></div></div>
        </div>
      </div>
    </section>

    <section class="view" id="v-revenue">
      <div class="kpis" id="rvKpis"></div>
      <div class="grid g-1-1 mt">
        <div class="panel"><h3>Recent Stripe receipts</h3><table class="rows" id="payRecent"></table></div>
        <div class="panel"><h3>Receipts by product <small>30 days</small></h3><table class="rows" id="payKinds"></table>
          <p class="note">Receipts are written the moment a signed Stripe webhook says a payment cleared. Monthly revenue is an estimate from active Crowned accounts; Stripe stays the source of truth for refunds and proration.</p></div>
      </div>
    </section>

    <section class="view" id="v-accounts">
      <div class="bar"><div class="chips" id="chips"></div><input class="search" id="filter" placeholder="Search name or email" oninput="renderUsers()"></div>
      <div class="tablewrap"><table class="t">
        <thead><tr><th>Account</th><th>Status</th><th>Signed up</th><th>Last sign-in</th><th>Used this period</th><th>Credit</th><th>Devices</th></tr></thead>
        <tbody id="userRows"></tbody>
      </table></div>
      <p class="note">Select an account to confirm it, suspend it, sign it out, change its plan, add credit or delete it.</p>
    </section>

    <section class="view" id="v-security">
      <div class="tiles" id="secTiles"></div>
      <div class="grid g-1-1 mt">
        <div class="panel"><h3>Protections in force</h3><ul class="guard" id="guards"></ul></div>
        <div class="panel"><h3>If something looks wrong</h3>
          <div class="sw"><div><b>Sign out every device</b><p>Ends every signed-in session on Crown except this one. Everyone, customers included, signs in again. Use it if you think a session or the database was copied.</p></div><button class="btn danger" style="margin-left:auto" onclick="arm(this,signOutAll)">Sign out all</button></div>
          <div class="sw"><div><b>Pause Crown</b><p>Stops every chat, room and image request for everyone but you. The switch lives under Controls.</p></div><button class="btn" style="margin-left:auto" onclick="go('controls')">Open Controls</button></div>
          <div class="sw"><div><b>Lock this terminal</b><p>Closes the terminal now. Opening it again needs your password and a fresh emailed code.</p></div><button class="btn" style="margin-left:auto" onclick="lockNow()">Lock now</button></div>
        </div>
      </div>
      <div class="panel mt"><h3>Audit trail <small>the last 120 events, newest first</small></h3><div class="scroll"><table class="audit" id="auditRows"></table></div></div>
    </section>

    <section class="view" id="v-controls">
      <div class="grid g-2-1">
        <div class="panel"><h3>Switches <small>take effect immediately</small></h3><div id="switches"></div></div>
        <div class="grid" style="align-content:start">
          <div class="panel"><h3>Clean-up</h3>
            <p style="color:var(--muted);font-size:.88rem;margin-bottom:12px">Remove accounts that never confirmed their email. Anyone who paid, holds credit or has The Floor is never touched.</p>
            <div class="inline"><span style="color:var(--muted);font-size:.88rem">Older than</span><input id="purgeDays" type="number" min="1" max="365" value="7"><span style="color:var(--muted);font-size:.88rem">days</span>
              <button class="btn danger" onclick="arm(this,purge)">Remove unconfirmed</button></div>
          </div>
          <div class="panel"><h3>Limits <small>set in crown.env on the server</small></h3><table class="rows" id="limits"></table></div>
        </div>
      </div>
    </section>
  </main>
</div>

<div class="scrim" id="scrim" onclick="closeDrawer()"></div>
<aside class="drawer" id="drawer" aria-hidden="true">
  <div class="dhead"><div><h2 id="dName"></h2><p id="dMail"></p><div id="dTags" style="margin-top:8px"></div></div><button class="x" onclick="closeDrawer()" aria-label="Close">&#10005;</button></div>
  <div class="dbody" id="dBody"></div>
</aside>
<div class="toast" id="toast"></div>

<script>
try{ history.replaceState(null, "", "/admin"); }catch(e){}
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt = n => (n || 0).toLocaleString();
const money = c => "$" + ((c || 0) / 100).toLocaleString(undefined, { minimumFractionDigits:2, maximumFractionDigits:2 });
let D = null, VIEW = "overview", FILTER = "all", OPEN = null, TPU = 50000;
const credit = t => "$" + ((t || 0) / TPU).toLocaleString(undefined, { minimumFractionDigits:2, maximumFractionDigits:2 });
const day = ts => ts ? new Date(ts).toLocaleDateString(undefined, { month:"short", day:"numeric", year:"numeric" }) : "never";
const when = ts => { if(!ts) return "never"; const s=(Date.now()-ts)/1000; if(s<90) return "just now"; if(s<3600) return Math.round(s/60)+" min ago"; if(s<86400) return Math.round(s/3600)+" h ago"; if(s<86400*14) return Math.round(s/86400)+" d ago"; return day(ts); };
const ROOMNAMES = { "console":"Crown Console", "room:unfiltered":"Room I · Unfiltered", "room:deep-logic":"Room II · Deep-Logic", "room:visual-analysis":"Room III · Visual", "room:creativity":"Room IV · Creativity", "room:the-floor":"Room V · The Floor", "cowork":"Co-Work" };
const ICON = {
  overview:'<path d="M3 13h8V3H3zM13 21h8V11h-8zM3 21h8v-6H3zM13 3v6h8V3z"/>',
  traffic:'<path d="M3 20h18M6 16v-5M11 16V6M16 16v-8M21 16v-3"/>',
  usage:'<path d="M12 3v9l6 3M21 12a9 9 0 1 1-9-9"/>',
  revenue:'<path d="M12 2v20M17 6H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
  accounts:'<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  security:'<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  controls:'<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>'
};
const VIEWS = [
  ["overview","Overview","What matters right now, at a glance."],
  ["traffic","Traffic","Who is arriving and from where."],
  ["usage","Usage","What the product is being used for and what it costs."],
  ["revenue","Revenue","What Crown has earned."],
  ["accounts","Accounts","Everyone with a Crown account, and what you can do for them."],
  ["security","Security","What is protecting Crown and what has been tried against it."],
  ["controls","Controls","Switches and clean-up for the whole product."]
];

function toast(msg, err){ const t=$("toast"); t.textContent=msg; t.classList.toggle("err",!!err); t.classList.add("on"); clearTimeout(toast._t); toast._t=setTimeout(()=>t.classList.remove("on"), err?5200:3000); }
async function api(path, body){
  const r = await fetch(path, body===undefined ? { credentials:"include" } : { method:"POST", headers:{"Content-Type":"application/json"}, credentials:"include", body:JSON.stringify(body) });
  if(r.status===401){ location.replace("/admin"); throw new Error("locked"); }
  const d = await r.json().catch(()=>({}));
  if(!r.ok) throw new Error(d.message || ("Request failed ("+r.status+")"));
  return d;
}
/* two-press confirm: the first press arms the button, the second within four seconds runs it */
function arm(btn, fn){
  if(btn.dataset.armed!=="1"){ btn.dataset.armed="1"; btn.dataset.label=btn.textContent; btn.classList.add("arm"); btn.textContent="Press again to confirm";
    btn._t=setTimeout(()=>{ btn.dataset.armed=""; btn.classList.remove("arm"); btn.textContent=btn.dataset.label; },4000); return; }
  clearTimeout(btn._t); btn.dataset.armed=""; btn.classList.remove("arm"); btn.textContent=btn.dataset.label; fn(btn);
}

function nav(){
  const hot = D ? D.attention.filter(a=>a.level==="bad"||a.level==="warn").length : 0;
  const badge = { overview: hot ? `<span class="cnt hot">${hot}</span>` : "", accounts: D ? `<span class="cnt">${D.users.length}</span>` : "" };
  $("nav").innerHTML = VIEWS.map(([k,l]) => `<button class="${k===VIEW?"on":""}" onclick="go('${k}')"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICON[k]}</svg><span class="lbl">${l}</span>${badge[k]||""}</button>`).join("");
}
function go(v){
  VIEW=v; const m=VIEWS.find(x=>x[0]===v); $("vTitle").textContent=m[1]; $("vSub").textContent=m[2];
  document.querySelectorAll(".view").forEach(s=>s.classList.toggle("on", !!D && s.id==="v-"+v));
  nav(); try{ sessionStorage.setItem("crown_admin_view", v); }catch(e){}
}

async function load(manual){
  const b=$("refreshBtn"); b.disabled=true;
  try{
    D = await api("/api/admin/overview"); TPU = (D.limits && D.limits.tokensPerUsd) || 50000;
    $("loading").style.display="none"; render(); go(VIEW);
    $("stamp").textContent = "Updated " + new Date().toLocaleTimeString();
    if(manual) toast("Refreshed");
  }catch(e){ if(e.message!=="locked"){ $("loading").textContent="Could not reach the server. Is the backend running?"; toast(e.message, true); } }
  finally{ b.disabled=false; }
}

function kpi(l, n, s, pink, spark){ return `<div class="kpi"><div class="l">${l}</div><div class="n${pink?" p":""}">${n}</div><div class="s">${s||""}</div>${spark||""}</div>`; }
function spark(vals){
  const w=84,h=30,max=Math.max(1,...vals),n=vals.length; if(!vals.some(v=>v)) return "";
  const pts=vals.map((v,i)=>`${(i/(n-1)*w).toFixed(1)},${(h-2-(v/max)*(h-6)).toFixed(1)}`).join(" ");
  return `<svg viewBox="0 0 ${w} ${h}"><polyline points="${pts}" fill="none" stroke="#FF2D95" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}
function bars(svg, series, keys, H, label){
  const W=640,pad=6,n=Math.max(1,series.length),bw=(W-pad*2)/n,max=Math.max(1,...series.flatMap(s=>keys.map(k=>s[k]||0)));
  let out=`<line x1="0" y1="${H-20}" x2="${W}" y2="${H-20}" stroke="rgba(255,45,149,.2)"/>`;
  series.forEach((s,i)=>{ const x=pad+i*bw;
    keys.forEach((k,j)=>{ const v=s[k]||0,h=Math.round((v/max)*(H-40)),w=bw*0.62/keys.length,xo=x+bw*0.19+j*w;
      out+=`<rect x="${xo.toFixed(1)}" y="${H-20-h}" width="${Math.max(1,w-2).toFixed(1)}" height="${h}" rx="1.5" fill="${j===0?"#FF2D95":"#FF9CCB"}"><title>${s.d}: ${label?label(v):fmt(v)}</title></rect>`; });
    out+=`<text x="${(x+bw/2).toFixed(1)}" y="${H-5}" text-anchor="middle" font-family="JetBrains Mono, monospace" font-size="9" fill="#7A7165">${s.d}</text>`; });
  if(!series.some(s=>keys.some(k=>s[k]))) out+=`<text x="${W/2}" y="${H/2-8}" text-anchor="middle" font-family="Manrope, sans-serif" font-size="13" fill="#7A7165">Nothing recorded in this window yet</text>`;
  svg.innerHTML=out;
}
const rows = (list, f, empty) => list.length ? list.map(f).join("") : `<tr><td class="k" style="color:var(--faint)">${empty}</td><td class="v"></td></tr>`;
const AUDIT_TEXT = { register:"New sign-up", verified:"Email confirmed", login_fail:"Failed sign-in", login_locked:"Account locked after 8 failed sign-ins", login_suspended:"Suspended account tried to sign in",
  signup_blocked:"Sign-up refused", origin_block:"Cross-site request blocked", mail_sent:"Email sent", mail_fail:"Email failed", mail_capped:"Email held: daily cap reached",
  password_changed:"Password changed", password_reset:"Password reset by email", email_changed:"Address corrected before confirming",
  admin_denied:"Admin sign-in refused", admin_password_ok:"Admin password accepted", admin_code_bad:"Wrong admin code", admin_code_fail:"Admin code could not be emailed",
  admin_unlock:"Terminal unlocked", admin_lock:"Terminal locked", admin_setting:"Switch changed", admin_verify:"Admin confirmed an email", admin_resend:"Admin re-sent confirmation",
  admin_suspend:"Account suspended", admin_unsuspend:"Suspension lifted", admin_signout:"Account signed out", admin_floor:"The Floor changed", admin_tier:"Plan changed",
  admin_credit:"Credit changed", admin_reset_usage:"Usage reset", admin_delete:"Account deleted", admin_purge:"Unconfirmed accounts removed", admin_signout_all:"Every device signed out" };
const auditClass = a => /fail|locked|denied|blocked|block|bad|suspended$/.test(a) ? "bad" : /^admin_/.test(a) ? "adm" : /verified|unlock/.test(a) ? "good" : "";
const MAILKIND = { verify:"confirmation code", admin_code:"admin sign-in code", reset:"password reset link" };
const auditDetail = a => /^mail_/.test(a.action) && a.detail ? a.detail.replace(/^(verify|admin_code|reset)/, m => MAILKIND[m]) : a.detail;
const auditRow = a => `<tr><td class="t" title="${esc(new Date(a.ts).toLocaleString())}">${when(a.ts)}</td><td class="a ${auditClass(a.action)}"><b>${esc(AUDIT_TEXT[a.action]||a.action)}</b></td><td class="d">${esc(a.target||"")}${a.detail?` <span style="color:var(--faint)">· ${esc(auditDetail(a))}</span>`:""}</td></tr>`;

function render(){
  const d=D, t=d.traffic, u=d.usage, S=d.statuses, st=d.stats, rv=d.revenue, rc=d.receipts, sec=d.security;
  $("who").textContent=d.me.email; tick();

  /* overview */
  const hot=d.attention.filter(a=>a.level!=="info").length;
  $("attCount").textContent = d.attention.length ? d.attention.length+" item"+(d.attention.length>1?"s":"") : "";
  $("att").innerHTML = d.attention.length ? d.attention.map(a=>`<li class="${a.level}"><i></i><span>${esc(a.text)}</span></li>`).join("") : `<li class="ok"><i></i><span>Nothing needs you right now. Every check passed.</span></li>`;
  const sysRow=(c,l,v)=>`<div><i class="${c}"></i>${l}<span>${v}</span></div>`;
  $("sys").innerHTML = [
    sysRow(S.anthropic?"g":"r","Crown model key", S.anthropic?"key loaded":"missing"),
    sysRow(!S.roomsSet?"n":S.rooms?"g":"r","Room engine", !S.roomsSet?"not set up":S.rooms?("answering · "+S.roomsMs+" ms"):"not answering"),
    sysRow(S.floorAgeMin===null?"n":S.floorAgeMin>S.floorMaxMin?"a":"g","Korvus feed for The Floor", S.floorAgeMin===null?"no feed file":(S.floorAgeMin+" min old")),
    sysRow(S.email?(sec.mailFailed24h?"a":"g"):"r","Email", S.email?(sec.mailFailed24h?(sec.mailFailed24h+" failed today"):(sec.mailSent24h+" sent today")):"not set up"),
    sysRow(S.stripe&&S.priceSet&&S.webhook?"g":S.stripe?"a":"n","Stripe", S.stripe?(S.priceSet&&S.webhook?"keys, price, webhook":"incomplete: "+[!S.priceSet&&"price",!S.webhook&&"webhook"].filter(Boolean).join(", ")):"not set up"),
    sysRow(S.images?"g":"n","Image generation", S.images?"key loaded":"not set up"),
    sysRow("g","Database","open")
  ].join("");
  $("kpis").innerHTML = [
    kpi("Visitors · 7 days", fmt(t.d7.uniques), fmt(t.d7.views)+" page views", false, spark(t.series.map(s=>s.u))),
    kpi("Sign-ups · 7 days", fmt(st.signups7d), fmt(st.signups30d)+" in 30 days", false, spark(t.series.map(s=>s.s))),
    kpi("Active users · 7 days", fmt(u.active7d), fmt(u.activeToday)+" today"),
    kpi("Model spend · 30 days", credit(u.d30.t), fmt(u.d30.c)+" requests", false, spark(t.series.map(s=>s.t))),
    kpi("Monthly revenue", money((rv.mrr||0)*100), fmt(rv.proCount)+" Crowned at $"+rv.pricePerMonth, true)
  ].join("");
  const confirmed = st.total - st.unverified, v30 = t.d30.uniques;
  const pct=(a,b)=> b ? (Math.round(a/b*1000)/10)+"% of the step before" : "no one at the step before yet";
  const fs=[["Visitors, 30 days",v30,"",100],["Accounts",st.total,pct(st.total,v30),v30?Math.min(100,st.total/v30*100):st.total?100:0],["Confirmed email",confirmed,pct(confirmed,st.total),st.total?confirmed/st.total*100:0],["Crowned",st.pro,pct(st.pro,confirmed),confirmed?st.pro/confirmed*100:0]];
  $("funnel").innerHTML = fs.map(([l,n,r,w])=>`<div class="fstep"><div class="n">${fmt(n)}</div><div class="l">${l}</div><div class="fbar"><i style="width:${Math.max(n?3:0,Math.min(100,w)).toFixed(0)}%"></i></div><div class="r">${r}</div></div>`).join("");
  bars($("ovChart"), t.series, ["v","u"], 170);
  $("ovAudit").innerHTML = d.audit.length ? d.audit.slice(0,7).map(auditRow).join("") : `<tr><td class="d">Nothing has happened yet.</td></tr>`;

  /* traffic */
  $("trKpis").innerHTML = [ kpi("Visitors today", fmt(t.today.uniques), fmt(t.today.views)+" page views"), kpi("Visitors · 7 days", fmt(t.d7.uniques), fmt(t.d7.views)+" page views"),
    kpi("Visitors · 30 days", fmt(t.d30.uniques), fmt(t.d30.views)+" page views"), kpi("Sign-ups · 30 days", fmt(st.signups30d), v30?((Math.round(st.signups30d/v30*1000)/10)+"% of visitors"):""), kpi("Accounts on file", fmt(st.total), fmt(st.unverified)+" unconfirmed") ].join("");
  bars($("trChart"), t.series, ["v","u"], 200);
  $("topPaths").innerHTML = rows(t.topPaths, p=>`<tr><td class="k">${esc(p.path)}</td><td class="v">${fmt(p.c)}</td></tr>`, "No page views recorded yet");
  $("topRefs").innerHTML = rows(t.topRefs, p=>`<tr><td class="k">${esc(p.ref)}</td><td class="v">${fmt(p.c)}</td></tr>`, "Every visit so far was direct");

  /* usage */
  $("usKpis").innerHTML = [ kpi("Spend today", credit(u.today.t), fmt(u.today.c)+" requests", true), kpi("Spend · 30 days", credit(u.d30.t), fmt(u.d30.c)+" requests"),
    kpi("Active today", fmt(u.activeToday), "signed-in accounts"), kpi("Active · 7 days", fmt(u.active7d), "signed-in accounts"), kpi("Free allowance", credit(d.limits.free), "per account each month") ].join("");
  bars($("usChart"), t.series, ["t"], 200, credit);
  const maxT=Math.max(1,...u.byKind30.map(x=>x.t));
  $("byRoom").innerHTML = u.byKind30.length ? u.byKind30.map(x=>`<table class="rows"><tr><td class="k">${esc(ROOMNAMES[x.kind]||x.kind)}</td><td class="v">${credit(x.t)} · ${fmt(x.c)} req</td></tr></table><div class="meter"><i style="width:${Math.round(x.t/maxT*100)}%"></i></div><div style="height:9px"></div>`).join("") : `<div class="empty">No usage in the last 30 days.</div>`;
  const tp=Math.min(100,Math.round(u.anonToday/Math.max(1,u.anonDailyCap)*100));
  $("trial").innerHTML = `<table class="rows"><tr><td class="k">Used today</td><td class="v">${credit(u.anonToday)} of ${credit(u.anonDailyCap)}</td></tr></table><div class="meter"><i style="width:${tp}%"></i></div><p class="note">Everyone chatting without an account shares this daily budget. When it is spent, visitors are asked to create a free account, so a crowd of anonymous addresses cannot run up the model bill.</p>`;

  /* revenue */
  $("rvKpis").innerHTML = [ kpi("Monthly revenue", money((rv.mrr||0)*100), "estimated", true), kpi("Crowned accounts", fmt(rv.proCount), "at $"+rv.pricePerMonth+" a month"),
    kpi("Receipts · 30 days", money(rc.d30.cents), fmt(rc.d30.count)+" payments"), kpi("Lifetime receipts", money(rc.lifetime.cents), fmt(rc.lifetime.count)+" payments"), kpi("Yearly run rate", money((rv.annualRunRate||0)*100), st.conversionPct+"% of accounts pay") ].join("");
  $("payRecent").innerHTML = rows(rc.recent, p=>`<tr><td class="k">${day(p.ts)} · ${esc(p.kind)} <span style="color:var(--faint)">${esc(p.email||"")}</span></td><td class="v">${money(p.amount_cents)}</td></tr>`, "No Stripe receipts recorded yet");
  $("payKinds").innerHTML = rows(rc.byKind30, p=>`<tr><td class="k">${esc(p.kind)}</td><td class="v">${money(p.s)} · ${fmt(p.c)}</td></tr>`, "No receipts in the last 30 days");

  /* security */
  const tile=(n,l,hot)=>`<div class="tile"><div class="n${hot&&n?" hot":""}">${fmt(n)}</div><div class="l">${l}</div></div>`;
  $("secTiles").innerHTML = [ tile(sec.failedLogins24h,"Failed sign-ins, 24 h",true), tile(sec.lockouts24h,"Accounts locked, 24 h",true), tile(sec.blockedSignups24h,"Sign-ups refused, 24 h"), tile(sec.blockedOrigins24h,"Cross-site requests blocked, 24 h",true),
    tile(sec.adminDenied24h,"Refused at the admin door, 24 h",true), tile(sec.mailFailed24h,"Emails failed, 24 h",true), tile(sec.sessions,"Devices signed in now"), tile(sec.unverified,"Unconfirmed accounts") ].join("");
  const g=(on,b,s)=>`<li class="${on?"":"off"}"><i></i><div><b>${b}</b> <span>${s}</span></div></li>`;
  $("guards").innerHTML = [
    g(d.verificationActive, "Email confirmation on sign-up.", d.verificationActive ? "A new account cannot chat, enter a room or pay until it enters the code sent to its inbox. Placeholder and throwaway addresses are refused at the door." : (d.settings.require_verification ? "Switched on, but email is not set up, so it cannot run." : "Switched off under Controls.")),
    g(d.me.twoFactor, "Two locks on this terminal.", d.me.twoFactor ? "Password plus a one-time code emailed to the admin address. It locks itself after "+d.limits.adminHours+" hours." : "The emailed code is off, so the password alone opens it."),
    g(true, "Sign-in lockout.", "Eight wrong passwords on one account lock it for 15 minutes, from any number of addresses."),
    g(true, "Sessions stored as hashes.", "A copy of the database cannot be used to sign in as anyone."),
    g(true, "Own-site requests only.", "Anything that changes data must come from Crown's own pages. Requests sent from another site are refused and logged."),
    g(true, "Spend caps for visitors.", "Text only and a bounded length for trial and free chats, plus one shared daily budget for everyone without an account."),
    g(true, "Quiet errors.", "A fault shows the visitor a plain message. Stack traces and provider messages stay in the server log.")
  ].join("");
  $("auditRows").innerHTML = `<tr><th>When</th><th>What</th><th>Who or what</th></tr>` + (d.audit.length ? d.audit.map(auditRow).join("") : `<tr><td class="d" colspan="3">Nothing recorded yet.</td></tr>`);

  /* controls */
  const SW=[["signups_open","Accept new sign-ups","When off, the sign-up form tells visitors that new accounts are paused. Existing customers are unaffected.",false],
    ["anon_trial","Free trial without an account","Lets a visitor try Crown chat before signing up. When off, every chat needs an account.",false],
    ["require_verification","Require email confirmation","New accounts must enter the code sent to their inbox before they can chat or pay. Turn it off only if email is broken and you need sign-ups to keep working.",false],
    ["chat_paused","Pause Crown","Stops every chat, room, Co-Work and image request for everyone except you. Use it if the model key is being abused or a provider is misbehaving.",true]];
  $("switches").innerHTML = SW.map(([k,b,p,dz])=>`<div class="sw"><div><b>${b}<span class="state">${d.settings[k]?"ON":"OFF"}</span></b><p>${p}</p></div><button class="toggle${dz?" danger":""}${d.settings[k]?" on":""}" role="switch" aria-checked="${!!d.settings[k]}" aria-label="${b}" onclick="setSwitch('${k}',${!d.settings[k]})"></button></div>`).join("");
  const L=d.limits;
  $("limits").innerHTML = [["Free account, each month",credit(L.free)+" · "+fmt(L.free)+" tokens"],["Visitor without an account",credit(L.anon)+" · "+fmt(L.anon)+" tokens"],["All visitors together, each day",credit(u.anonDailyCap)],
    ["Crowned fair-use ceiling",credit(L.proFairUse)],["Sign-up code lifetime",L.verifyMinutes+" minutes"],["Terminal stays open",L.adminHours+" hours"],["Emails the server may send",fmt(L.mailDailyCap)+" a day"]]
    .map(([k,v])=>`<tr><td class="k">${k}</td><td class="v">${v}</td></tr>`).join("");

  renderUsers(); if(OPEN) openDrawer(OPEN, true);
}

/* ---- accounts ---- */
const isPlaceholder = e => /@(example\.(com|org|net)|test\.com|localhost)$|\.(test|example|invalid|local)$/i.test(e||"");
const FILTERS = [["all","All",u=>true],["confirmed","Confirmed",u=>u.email_verified],["unconfirmed","Unconfirmed",u=>!u.email_verified],["crowned","Crowned",u=>u.tier==="pro"],["floor","The Floor",u=>u.floor],["suspended","Suspended",u=>u.suspended],["placeholder","Placeholder address",u=>isPlaceholder(u.email)]];
function tags(u){
  return (u.admin?'<span class="tag adm">ADMIN</span>':"") + `<span class="tag ${u.tier==="pro"?"pro":""}">${u.tier==="pro"?"CROWNED":"FREE"}</span>` + (u.floor?'<span class="tag floor">FLOOR</span>':"")
    + (u.email_verified?'<span class="tag ok">CONFIRMED</span>':'<span class="tag wait">UNCONFIRMED</span>') + (u.suspended?'<span class="tag bad">SUSPENDED</span>':"") + (isPlaceholder(u.email)?'<span class="tag bad">PLACEHOLDER</span>':"");
}
function renderUsers(){
  if(!D) return;
  $("chips").innerHTML = FILTERS.map(([k,l,f])=>{ const n=D.users.filter(f).length; return (k==="all"||n||k===FILTER) ? `<button class="chip${k===FILTER?" on":""}" onclick="FILTER='${k}';renderUsers()">${l}<b>${n}</b></button>` : ""; }).join("");
  const f=($("filter").value||"").toLowerCase(), pick=FILTERS.find(x=>x[0]===FILTER)[2];
  const list=D.users.filter(u=>pick(u) && (!f || (u.username||"").toLowerCase().includes(f) || (u.email||"").toLowerCase().includes(f)));
  const allowance = u => u.tier==="pro"||u.admin ? D.limits.proFairUse : D.limits.free;
  $("userRows").innerHTML = list.map(u=>`<tr class="${OPEN===u.id?"sel":""}" onclick="openDrawer(${u.id})">
    <td class="acct"><b>${esc(u.username)}</b><span>${esc(u.email)}</span></td><td>${tags(u)}</td>
    <td class="num">${day(u.created_at)}</td><td class="num">${when(u.last_login)}</td>
    <td class="use"><span class="num">${credit(u.tokens_used)} <span style="color:var(--faint)">of ${credit(allowance(u))}</span></span><div class="meter"><i style="width:${Math.min(100,Math.round(u.tokens_used/Math.max(1,allowance(u))*100))}%"></i></div></td>
    <td class="num">${credit(u.topup_tokens)}</td><td class="num">${u.sessions}</td></tr>`).join("") || `<tr><td colspan="7" style="color:var(--faint);cursor:default">No accounts match.</td></tr>`;
}
function openDrawer(id, keep){
  const u=D.users.find(x=>x.id===id); if(!u){ closeDrawer(); return; }
  OPEN=id; $("dName").textContent=u.username; $("dMail").textContent=u.email; $("dTags").innerHTML=tags(u);
  const A=(action,label,cls,value)=>`<button class="btn sm ${cls||""}" onclick="${cls==="danger"?`arm(this,()=>act(${u.id},'${action}'${value!==undefined?","+JSON.stringify(value).replace(/"/g,"&quot;"):""}))`:`act(${u.id},'${action}'${value!==undefined?","+JSON.stringify(value).replace(/"/g,"&quot;"):""})`}">${label}</button>`;
  $("dBody").innerHTML = `
    <div class="facts">
      <div><span>Signed up</span><b>${day(u.created_at)}</b></div><div><span>Last sign-in</span><b>${when(u.last_login)}</b></div>
      <div><span>Used this period</span><b>${credit(u.tokens_used)} · ${fmt(u.tokens_used)} tokens</b></div><div><span>Used in 30 days</span><b>${credit(u.tokens30)}</b></div>
      <div><span>Credit balance</span><b>${credit(u.topup_tokens)}</b></div><div><span>Devices signed in</span><b>${u.sessions}</b></div>
      <div><span>Stripe customer</span><b>${u.stripe?"yes":"no"}</b></div><div><span>Account number</span><b>${u.id}</b></div>
    </div>
    <div class="dsec"><h4>Access</h4><p>${u.email_verified?"This address is confirmed.":"This address has not been confirmed, so the account cannot chat or pay yet."}</p><div class="row">
      ${u.email_verified?"":A("resend","Send the code again")+A("verify","Confirm it myself")}
      ${A("signout","Sign out everywhere")}
      ${u.admin?"":(u.suspended?A("unsuspend","Lift suspension"):A("suspend","Suspend","danger"))}</div></div>
    <div class="dsec"><h4>Plan</h4><p>Give a plan without charging, for a tester, a partner or a make-good. Stripe is not touched.</p><div class="row">
      ${u.tier==="pro"?A("tier","Set to Free","","free"):A("tier","Crown without charge","","pro")}
      ${u.floor?A("floor","Remove The Floor","",false):A("floor","Grant The Floor","",true)}</div></div>
    <div class="dsec"><h4>Credit</h4><p>Add or remove room credit in dollars. It never expires.</p><div class="row">
      <span class="num">$</span><input id="crAmt" type="number" min="0" max="500" step="1" value="5">
      <button class="btn sm" onclick="act(${u.id},'credit',+$('crAmt').value)">Add</button><button class="btn sm" onclick="act(${u.id},'credit',-$('crAmt').value)">Remove</button></div></div>
    <div class="dsec"><h4>Usage</h4><p>Set this period's usage back to zero so the account has its full allowance again.</p><div class="row">${A("reset_usage","Reset this period")}</div></div>
    ${u.admin?"":`<div class="dsec"><h4>Remove</h4><p>Deletes the account, its saved chats and its sign-ins for good. Past usage and receipts stay in the ledger.</p><div class="row">${A("delete","Delete account","danger")}</div></div>`}`;
  $("drawer").classList.add("on"); $("scrim").classList.add("on"); $("drawer").setAttribute("aria-hidden","false");
  if(!keep) renderUsers();
}
function closeDrawer(){ OPEN=null; $("drawer").classList.remove("on"); $("scrim").classList.remove("on"); $("drawer").setAttribute("aria-hidden","true"); renderUsers(); }
async function act(id, action, value){
  if(action==="credit" && !(Math.abs(value)>0)){ toast("Enter an amount first", true); return; }
  try{
    const r = await api("/api/admin/user", { id, action, value });
    toast(r.message || "Done");
    if(r.deleted){ D.users = D.users.filter(u=>u.id!==id); closeDrawer(); nav(); return; }
    if(r.user){ const i=D.users.findIndex(u=>u.id===id); if(i>=0) D.users[i]=r.user; openDrawer(id, true); renderUsers(); }
  }catch(e){ if(e.message!=="locked") toast(e.message, true); }
}

/* ---- controls and security actions ---- */
async function setSwitch(key, value){ try{ const r=await api("/api/admin/settings",{ key, value }); D.settings=r.settings; D.verificationActive=r.verificationActive; toast("Saved"); await load(); }catch(e){ if(e.message!=="locked") toast(e.message,true); } }
async function purge(){ try{ const r=await api("/api/admin/purge-unverified",{ days:+$("purgeDays").value||7 }); toast(r.removed ? r.removed+" unconfirmed account"+(r.removed>1?"s":"")+" removed" : "Nothing to remove"); await load(); }catch(e){ if(e.message!=="locked") toast(e.message,true); } }
async function signOutAll(){ try{ const r=await api("/api/admin/signout-all",{}); toast(r.removed+" session"+(r.removed===1?"":"s")+" ended"); await load(); }catch(e){ if(e.message!=="locked") toast(e.message,true); } }
async function lockNow(){ try{ await fetch("/api/admin/lock",{ method:"POST", headers:{"Content-Type":"application/json"}, credentials:"include", body:"{}" }); }catch(e){} location.replace("/admin"); }
function tick(){ if(!D) return; const ms=D.me.until-Date.now(); if(ms<=0){ location.replace("/admin"); return; } const h=Math.floor(ms/3600000), m=Math.floor(ms%3600000/60000); $("exp").textContent="locks in "+(h?h+" h ":"")+m+" min"; }

document.addEventListener("keydown", e=>{ if(e.key==="Escape") closeDrawer(); });
try{ const v=sessionStorage.getItem("crown_admin_view"); if(v && VIEWS.some(x=>x[0]===v)) VIEW=v; }catch(e){}
nav(); go(VIEW); load();
setInterval(tick, 30000);
setInterval(()=>{ if(document.visibilityState==="visible" && !OPEN) load(); }, 60000);
</script>
</body>
</html>
