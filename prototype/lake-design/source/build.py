from pathlib import Path
import base64
dest=Path(__file__).parent
src=Path('prototype')
model=(src/'model.js').read_text()
picker=(src/'picker.js').read_text()
start=picker.index('        const mark =')
end=picker.index('        strip.append',start)
picker=picker[:start]+'''        const keyIcon = editing ? '<span class="fav">'+(star?"★":"☆")+'</span>' :
          daily ? icon(count ? "check" : "box") : icon(key === "red" ? "bolt" : key === "yellow" ? "pulse" : key);
        button.innerHTML = keyIcon + '<span>'+label+'</span>' +
          (!editing && !daily && count ? '<em>'+count+'×</em>' : '');
'''+picker[end:]
for a,b in [('Star your favorites','Favoriten wählen'),('Hold, then release','½ s halten'),('Tap to record',''),('Release to record','Zum Speichern loslassen'),('Too short · Hold for ½ s','Bitte ½ s halten'),('Edit favorites','Favoriten bearbeiten'),('"Done"','"Fertig"')]:
 picker=picker.replace(a,b)
def night_lake(svg):
    colors={"#d0daf3":"#415a7c","#a2b9e3":"#344f70","#7499c8":"#2b4464","#c2def1":"#315475",
            "#fff4cc":"#c3d9ee","#416b9d":"#203b5a","#214968":"#152c47","#153950":"#0d2033",
            "#779fbf":"#557da2"}
    for sun,night in colors.items():
        svg=svg.replace(sun,night)
    moon='''<defs>
      <radialGradient id="glow"><stop stop-color="#adc9ec" stop-opacity=".36"/><stop offset="1" stop-color="#8eacd8" stop-opacity="0"/></radialGradient>
      <linearGradient id="sky" x2="0" y2="1"><stop stop-color="#1b324c"/><stop offset="1" stop-color="#2a4569"/></linearGradient>
    </defs>
    <path d="M0 0H640V220H0Z" fill="url(#sky)"/>
    <circle cx="451" cy="112" r="118" fill="url(#glow)"/>
    <circle cx="451" cy="112" r="38" fill="#ecedda"/>
    <g fill="#e1edff" opacity=".85">
      <circle cx="311" cy="89" r="1.5"/><circle cx="242" cy="132" r="1.8"/>
      <circle cx="336" cy="122" r="1.4"/><circle cx="532" cy="94" r="1.6"/>
      <circle cx="552" cy="43" r="1.7"/><circle cx="360" cy="34" r="1.2"/>
      <circle cx="202" cy="76" r="1.4"/><circle cx="587" cy="107" r="1.5"/>
      <path d="M383 72l1.5 5.5L390 79l-5.5 1.5L383 86l-1.5-5.5L376 79l5.5-1.5Z"/>
      <path d="M509 109l1 4 4 1-4 1-1 4-1-4-4-1 4-1Z"/>
    </g>'''
    svg=svg.replace('<circle cx="451" cy="114" r="52" fill="#ffdc9b"/>',moon)
    start=svg.index('<g stroke="#284d6b"')
    svg=svg[:start]+svg[svg.index('</g>',start)+4:]
    return svg


lake='data:image/svg+xml;base64,'+base64.b64encode((src/'lake.svg').read_bytes()).decode()
night='data:image/svg+xml;base64,'+base64.b64encode(night_lake((src/'lake.svg').read_text()).encode()).decode()
style=((dest/'style.css').read_text()+(dest/'night.css').read_text()).replace('/*LAKE*/',lake).replace('/*NIGHT_LAKE*/',night)
ui=(dest/'interactions.js').read_text().replace("red:'M13 2","bolt:'M13 2")
tpl=(dest/'view.template').read_text().replace('/*THEME*/',(dest/'appearance.js').read_text()).replace('/*STYLE*/',style).replace('/*MODEL*/',model).replace('/*PICKER*/',picker).replace('/*INTERACTIONS*/',ui)
for mode in ('desktop','phone','setup'):
 (dest/(mode+'.html')).write_text(tpl.replace('/*MODE*/',mode))

 dark=tpl.replace('/*MODE*/',mode).replace('const systemTheme=','if(!location.hash){try{history.replaceState(null,"","#dark")}catch{location.hash="dark"}}\nconst systemTheme=')
 (dest/(mode+'-dark.html')).write_text(dark)
