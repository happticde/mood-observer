const get=id=>document.getElementById(id);
const art={
light:'M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 1.5v2m0 17v2M1.5 12h2m17 0h2M4.6 4.6 6 6m12 12 1.4 1.4M4.6 19.4 6 18M18 6l1.4-1.4',
dark:'M20.9 14.3A9.3 9.3 0 0 1 9.7 3.1a9.3 9.3 0 1 0 11.2 11.2Z',
system:'M3 4h18v13H3zM12 17v4M8 21h8',

monitor:'M3 4h18v13H3zM12 17v4M8 21h8',
phone:'M7 2h10q1 0 1 1v18q0 1-1 1H7q-1 0-1-1V3q0-1 1-1ZM11 19h2',
scan:'M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14v3h3m0-3h.1',

break:'M4 8h13v6a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z M17 9h2a3 3 0 0 1 0 6h-2M3 22h17M8 5V2m5 3V2',
walk:'M12 22v-8M12 17l-3-3M12 14l3-3M12 19C-1 19 5 5 12 2c8 5 13 17 0 17Z',
stretch:'M3 6l9 4 9-4M12 10l-1 5-6 6M11 15l7 6M14 4a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
pulse:'M2 12h4l3-8 5 16 3-8h5',
rush:'M21 13a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 9v4l3 2M9 2h6',
red:'M13 2 4 14h7l-1 8 10-13h-8Z',
cloud:'M6 18a4.5 4.5 0 0 1-1-8.9A7 7 0 0 1 18.5 10 4 4 0 0 1 18 18H6M9 13l2 2 4-4',
sync:'M3 10a9 9 0 0 1 15-5l3 3M21 3v5h-5M21 14a9 9 0 0 1-15 5l-3-3M3 21v-5h5',
offline:'M2 2l20 20M4 15a5 5 0 0 0 4 3h7M3 12a5 5 0 0 1 4-3M10 5a7 7 0 0 1 9 6 4 4 0 0 1 2 5',
settings:'M10 3V2h4l.7 2.7 2 .9 2.6-1.1 2.1 3.6-2 2.1v3.6l2 2.1-2.1 3.6-2.6-1.1-2 .9L14 22h-4l-.7-2.7-2-.9-2.6 1.1-2.1-3.6 2-2.1v-3.6L2.6 8.1l2.1-3.6 2.6 1.1 2-.9Z M15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z',
undo:'M8 5 3 10l5 5M3 10h11a6 6 0 0 1 6 6v3',
arrow:'M9 5l7 7-7 7',close:'M6 6l12 12M6 18 18 6',
box:'M7 3h10q4 0 4 4v10q0 4-4 4H7q-4 0-4-4V7q0-4 4-4Z',
check:'M4 12l5 5L20 6',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2'};
function icon(key){
 const face={green:"M8 14q4 5 8 0",yellow:"M9 15h6",red:"M8 16q4-5 8 0"}[key];
 return `<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${face?'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM8 10h.3M16 10h.3'+face:art[key]}"/></svg>`;
}
const themeNames={system:"System",light:"Hell",dark:"Dunkel"};
function syncTheme(){
 const dark=activePalette()==="dark";
 document.documentElement.dataset.theme=activePalette();
 document.querySelector('meta[name="theme-color"]').content=dark?"#101b28":"#f6f9fc";
 const b=get("theme");
 if(b){
   b.title=dark?"Hellen Modus einschalten":"Dunkelmodus einschalten";
   b.setAttribute("aria-label",b.title);
   b.innerHTML=icon(dark?"light":"dark");
 }
 document.querySelectorAll("[data-look]").forEach(b=>b.setAttribute("aria-pressed",String(themeChoice()===b.dataset.look)));
}
function chooseTheme(next){
 if(!Object.hasOwn(themeNames,next))return;
 try{history.replaceState(null,"","#"+next)}catch{location.hash=next}
 syncTheme();
}
function themeSettings(){
 return '<p id="lookTitle" class="lookTitle">Darstellung auf diesem Gerät</p><div class="looks" role="group" aria-labelledby="lookTitle">'+Object.entries(themeNames).map(([v,n])=>`<button type="button" data-look="${v}" aria-pressed="${v===themeChoice()}">${icon(v)}${n}</button>`).join("")+'</div>';
}
systemTheme.addEventListener("change",syncTheme);
window.addEventListener("hashchange",syncTheme);


const names={break:"Kurze Pause",walk:"Spaziergang",stretch:"Dehnen",yellow:"Unruhe",rush:"Zeitdruck",red:"Überlastung",sleep:"Gut geschlafen",lunch:"Mittagspause",extra:"Überstunden",head:"Kopfweh"};
const colors={green:"Grün",yellow:"Gelb",red:"Rot",unknown:"Offen"};
const symbol={green:"●",yellow:"▲",red:"◆",unknown:"?"};
const signal=c=>`<span class="${c}">${symbol[c]} ${colors[c]}</span>`;
const deviceName=d=>d==="phone"?"Handy":"Desktop";
const frame=get("frame"),main=document.querySelector("main"),sheet=get("sheet");
const initial="/*MODE*/";
let device=initial==="phone"?"phone":"desktop",app,picker,timer,editing=false;
let returnFocus;
const base=main.innerHTML;
function toast(message){
 clearTimeout(timer);get("confirmation").textContent=message;
 timer=setTimeout(()=>{if(get("confirmation"))get("confirmation").textContent=""},2400);
}
function reason(r){
 if(r.color==="unknown")return "Für heute gibt es noch keine Einträge.";
 const text=Object.entries(names).filter(([k])=>r.reason.includes(app.indicators.find(i=>i.key===k).label)).map(([,s])=>s).join(", ");
 return r.color==="red"?text+" zählt rot. Ein roter Eintrag reicht aus.":r.color==="yellow"?text+" zählt gelb. Es gibt keinen roten Eintrag.":"Alle bisherigen Einträge sind grün. "+text+".";
}
function ranking(r){return signal(r.color)+(r.provisional?" · vorläufig":"")}
function reflect(){
 const box=get("reflection");
 if(app.asking)box.innerHTML=`<h2>Wie geht es dir heute?</h2><div class="answers">${["green","yellow","red"].map(c=>`<button class="answer ${c}" data-answer="${c}">${icon(c)}${colors[c]}</button>`).join("")}</div><button class="link" id="skip">${app.decidedToday?"Schließen":"Heute überspringen"}</button>`;
 else if(app.result){
  const r=app.result;
  box.innerHTML=`<h2>Tagessignal</h2><div class="current">${ranking(r)}</div><p class="reason">${reason(r)}</p>`+
    app.comparisons.map(c=>`<section class="saved"><div class="deviceLine"><span>${deviceName(c.device)} · ${c.time}</span>${app.home.has(c.id)?"":"<span>Ausstehend</span>"}</div><p>Mein Eindruck ${signal(c.impression)}</p><p>Signal beim Check-in <span>${ranking(c.result)}</span></p><details><summary>Grund beim Check-in</summary>${reason(c.result)}</details></section>`).join("")+
    (app.answeredHere?"":'<button class="link" id="manual">Selbst einschätzen</button>');
 }else box.innerHTML='<button id="manual" class="link">Wie geht es dir heute? '+icon("arrow")+'</button>';
 if(app.handover){
  const who=deviceName(app.other);
  const msg=app.handover.includes("still ask")?who+" fragt eventuell noch, bis beide Geräte synchronisiert sind.":app.handover.includes("may not ask")?who+" bekommt die Tagesfrage nach dem Abgleich beider Geräte.":"Änderung der Tagesfrage noch nicht synchronisiert.";
  box.insertAdjacentHTML("beforeend",`<p class="notice">${msg}</p>`);
 }
}
function render(reset=false){
 const n=app.pending.length,atHome=app.local.connection==="home";
 frame.classList.toggle("phone",device==="phone");
 const title=atHome?(app.local.signedIn?"Zu Hause":"Abgleichen"):app.local.connection==="away"?"Unterwegs":"Offline";
 get("connection").innerHTML=icon(atHome?(n||!app.local.signedIn?"sync":"cloud"):"offline")+`<span class="${n||!atHome||!app.local.signedIn?'':'synced'}">${n?n+" offen":title}</span>`;
 get("connection").classList.toggle("unsent",!!n);
 get("connection").setAttribute("aria-label",n?"Synchronisieren, "+n+" offen":title+" · Synchronisieren");
 get("date").textContent=new Date(2027,4,12+app.day).toLocaleDateString("de-DE",{weekday:"long",day:"numeric",month:"long"});
 picker.update({favorites:app.favorites,entries:app.entries,indicators:app.indicators.map(i=>({...i,label:names[i.key]})),hold:app.settings.activation==="hold"},reset);
 reflect();
 const list=app.entries.slice().reverse();
 get("amount").textContent=list.length||"";
 get("rows").innerHTML=list.map(e=>`<li class="entry"><time>${e.time}</time><span class="label">${names[e.key]}</span>${app.home.has(e.id)?'<span class="state">'+icon('cloud')+' Bestätigt</span>':'<span class="state">'+icon("clock")+' Offen</span>'}<button class="undo" data-undo="${e.id}" aria-label="${names[e.key]} von ${e.time} rückgängig machen" title="Rückgängig">${icon("undo")}</button></li>`).join("")||'<li class="empty">Heute noch keine Einträge.</li>';
}
function enter(settings,seed=false){
 main.innerHTML=base;syncTheme();app=new DailyExample(settings);
 if(seed){
  app.minutes=510;app.record("walk");app.minutes=605;app.record("stretch");app.sync();app.open("phone");app.sync();
 }
 app.devices[device].opened=null;
 app.open(device);editing=false;
 get("settings").innerHTML=icon("settings");
 picker=makePicker(get("capture"),key=>{
   const removed=app.record(key).kind==="undo";render();toast(names[key]+(removed?" entfernt":" gespeichert"));
 },key=>{app.toggleFavorite(key);render()});
 render(true);window.scrollTo(0,0);
}
function options(id,title,items,selected){
 return `<label>${title}<select id="${id}">${Object.entries(items).map(([v,n])=>`<option value="${v}" ${v===selected?"selected":""}>${n}</option>`).join("")}</select></label>`;
}
function preferences(s){
 return options("activation","Erfassen",{hold:"Halten und loslassen",tap:"Einmal tippen oder klicken"},s.activation)+options("prompt","Tagesfrage",{desktop:"Auf dem Desktop",phone:"Auf dem Handy",off:"Nur auf Wunsch"},s.prompt);
}
function breakOptions(s){
 return '<details class="custom"><summary>Kurze Pause anpassen</summary>'+options("color","Farbe",colorsForBreak,s.color)+options("mode","Art des Eintrags",{repeat:"Ereignis",daily:"Tagesmerkmal"},s.mode)+'</details>';
}
const colorsForBreak={green:"Grün",yellow:"Gelb",red:"Rot"};
function selected(){return {activation:get("activation").value,prompt:get("prompt").value,color:get("color").value,mode:get("mode").value}}
const mock=(name,value="••••••••••••••••")=>`<div class="exampleField">${name}<span>${value}</span></div>`;
function setup(stage="choose"){
 clearTimeout(timer);
 const choice=(next,label,hint,iconName)=>`<button class="choice" data-go="${next}">${icon(iconName)}<span>${label}<small>${hint}</small></span>${icon('arrow')}</button>`;
 const steps={
  choose:["Willkommen","Wie möchtest du starten?","",
    choice("invite","Erstes Gerät einrichten","Am Desktop mit einer Einladung","monitor")+choice("offer","Handy verbinden","Mit einem bestehenden Konto","phone")],
  invite:["Desktop · 1 von 4","Einladung prüfen","Die Einladung für dein Konto gilt einmal. Öffne sie zu Hause.",mock("Einladung","Beispieleinladung"),"Einladung prüfen","copy"],
  copy:["Desktop · 2 von 4","Kopie sichern","Bewahre das Dokument außerhalb des Browsers an einem sicheren Ort auf.",
   '<div class="paper"><strong>Wiederherstellung</strong><p>Mit dem Kontocode setzt du dein Kontopasswort zurück. Der Inhaltsschlüssel stellt deine verschlüsselten Einträge wieder her.</p></div>',
   "Speichern simulieren","verify"],
  verify:["Desktop · 3 von 4","Kopie prüfen","Lies je eine Gruppe aus beiden Teilen deiner Kopie ab.",
   '<div class="halves">'+mock("Kontocode · 2","••••")+mock("Inhaltsschlüssel · 3","••••")+'</div>'+mock("Zeitzone","Europa / Berlin")+mock("Lokales Passwort für diesen Desktop")+'<p class="fieldNote">Damit entsperrst du Mood Observer auch offline.</p>',
   "Lokal prüfen","activate"],
  activate:["Desktop · 4 von 4","Konto aktivieren","Deine Kopie ist geprüft. Verwende für dein Konto ein anderes Passwort als zum lokalen Entsperren.",
   mock("Kontoname","Beispielkonto")+mock("Kontopasswort")+mock("Lokales Passwort für diesen Desktop"),"Aktivieren und starten","desktop"],
  offer:["Desktop · 1 von 4","Handy verbinden","Öffne am angemeldeten Desktop einen einmaligen QR-Code. Scanne ihn mit deinem Handy.",
   '<div class="scanMark">'+icon("scan")+'</div>',"Scan simulieren","unlock"],
  unlock:["Handy · 2 von 4","Handy entsperren","Wähle ein Passwort für Mood Observer auf diesem Handy. Es gilt auch offline.",
   mock("Lokales Passwort für dieses Handy"),"Freigabe anfragen","wait"],
  wait:["Handy · 3 von 4","Warte auf Freigabe","Prüfe, ob dein Desktop denselben Namen zeigt. Lass diese Ansicht auf dem Handy geöffnet.",
   '<div class="match">Blauer See · 42</div>',"Zur Desktopansicht","check"],
  check:["Desktop · 4 von 4","Ist das dein Handy?","Bestätige nur, wenn der Name auf dem Handy übereinstimmt.",
   '<div class="match">Blauer See · 42</div><p class="rights">Das Handy erhält deine aktuellen Einstellungen, Merkmale, Regeln und Empfehlungen sowie Einträge ab heute, 0 Uhr (Berlin). Frühere Tage bleiben privat.</p>'+mock("Lokales Passwort für Mood Observer auf diesem Desktop"),
   "Handy freigeben","paired"],
  paired:["Handy","Handy verbunden","Deine Einstellungen sind da. Du kannst jetzt Einträge erfassen.",'<div class="scanMark">'+icon("check")+'</div>',"Zu Heute","phone"],
  decline:["Handy","Anfrage abgelehnt","Dieses Handy hat keinen Zugriff erhalten.","","Zum Start","choose"]
 };
 const [tag,title,hint,content,button,next]=steps[stage];
 const phoneStep=tag.startsWith("Handy");
 frame.classList.toggle("phone",phoneStep);
 const section=stage==="choose"?"Dein Start": ["invite","copy","verify","activate"].includes(stage)?"Einrichtung":"Verbindung";
 main.innerHTML=`<header>${document.querySelector(".brand").outerHTML}<button id="theme" class="round" aria-label="Darstellung"></button></header>
 <section class="setup"><div class="setupArt"><h1>${section}</h1></div>
 <div class="step"><p class="stepTag">${tag}</p><h2 tabindex="-1" id="stepTitle">${title}</h2>
 ${hint?'<p class="stepHint">'+hint+'</p>':""}${content}
 ${button?`<button class="primary" data-go="${next}">${button}</button>`:""}
 ${["choose","paired","decline"].includes(stage)?"":`<button class="link cancel" data-go="${stage==="check"?"decline":"choose"}">${stage==="check"?"Ablehnen":"Abbrechen"}</button>`}
 </div></section><p class="footnote">Vorschau mit Beispieldaten · Alle Schritte sind simuliert.</p>`;
 main.querySelectorAll("[data-go]").forEach(b=>b.onclick=()=>{
   const step=b.dataset.go;
   if(step==="desktop"||step==="phone"){
    device=step;
    enter({activation:"hold",prompt:device,mode:"repeat",color:"green"});
    if(device==="phone"){app.local.signedIn=false;render()}
   }else setup(step);
 });
 syncTheme();get("stepTitle").focus({preventScroll:true});window.scrollTo(0,0);
}
function openSheet(title,content){
 returnFocus=document.activeElement;
 sheet.innerHTML=`<div class="dialogTitle"><h2 id="name">${title}</h2><button class="round" id="close" aria-label="Schließen">${icon("close")}</button></div>${content}`;sheet.showModal()
}
sheet.onclose=()=>{if(returnFocus?.isConnected)returnFocus.focus({preventScroll:true});sheet.innerHTML=""};
const action=(id,label)=>`<button id="${id}" class="option">${label}${icon("arrow")}</button>`;
document.addEventListener("click",ev=>{
 const b=ev.target.closest("button");if(!b)return;
 const id=b.id;
 if(id==="theme"){chooseTheme(activePalette()==="dark"?"light":"dark");return}
 if(b.dataset.look){chooseTheme(b.dataset.look);return}
 if(b.dataset.answer){app.answer(b.dataset.answer);render();toast("Einschätzung gespeichert");return}
 if(b.dataset.undo){app.undo(+b.dataset.undo);render();toast("Eintrag zurückgenommen");return}
 if(id==="skip"){app.skip();render()}
 if(id==="manual"){app.startCheck();render();get("reflection").scrollIntoView({block:"nearest"})}
 if(id==="close")sheet.close();
 if(id==="settings")openSheet("Einstellungen",themeSettings()+preferences(app.settings)+breakOptions(app.settings)+`<div class="actions"><button id="save" class="primary">Speichern</button></div><div style="margin-top:22px">${action("favorites","Favoriten bearbeiten")}</div>`);
 if(id==="save"){const changed=app.configure(selected());sheet.close();render();if(changed)toast("Einstellungen gespeichert")}
 if(id==="favorites"){sheet.close();get("edit-favorites").hidden=false;get("edit-favorites").click();get("capture").scrollIntoView({block:"nearest"})}
 if(id==="edit-favorites"){editing=!editing;get("edit-favorites").hidden=!editing}
 if(id==="connection"){
  const n=app.pending.length;
  const atHome=app.local.connection==="home",signIn=atHome&&!app.local.signedIn;
  const fields=signIn?mock("Kontoname","Beispielkonto")+mock("Kontopasswort")+'<p class="fieldNote">Simulierte Anmeldung mit Beispieldaten.</p>':"";
  const next=atHome?`<div class="actions"><button class="primary" id="sync">${signIn?"Anmelden und synchronisieren":"Jetzt synchronisieren"}</button></div>`:'<p class="notice">Der Heimserver ist gerade nicht erreichbar.</p>';
  openSheet(signIn?"Zum Abgleich anmelden":"Synchronisierung",`<p>${n?n===1?"Eine Änderung ist nur hier gespeichert.":n+" Änderungen sind nur hier gespeichert.":"Keine lokalen Änderungen ausstehend."}</p>${fields}${next}`);
 }
 if(id==="sync"){const ok=app.sync();sheet.close();render();toast(ok?"Synchronisiert":"Heimserver nicht erreichbar")}
 if(id==="demo"){
  openSheet("Vorschau",`<p class="small">Beispieldaten · Gerät, Verbindung und Zeit sind simuliert. Ein Neuladen setzt das Beispiel zurück.</p>${options("net","Verbindung dieses Geräts",{home:"Zu Hause",away:"Unterwegs",offline:"Offline"},app.local.connection)}<div class="actions"><button class="primary" id="netSave">Übernehmen</button></div><div style="margin-top:22px">${action("switch",device==="desktop"?"Zur Handyansicht":"Zur Desktopansicht")}${action("reopen","Erneut öffnen")}${action("day","Nächster Tag")}${action("reset","Neu einrichten")}</div>`);
 }
 if(id==="netSave"){app.connect(get("net").value);sheet.close();render()}
 if(["switch","reopen","day","reset"].includes(id)){
  sheet.close();if(id==="reset"){setup();return}
  if(id==="switch")device=app.other;
  if(id==="day")app.nextDay();
  editing=false;get("edit-favorites").hidden=true;app.open(device);render(true);toast(deviceName(device)+" · "+(id==="day"?"Nächster Tag":"Geöffnet"));window.scrollTo(0,0)
 }
});
if(initial==="setup")setup();
else enter({activation:"tap",prompt:device,mode:"repeat",color:"green"},true);
