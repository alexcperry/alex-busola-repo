from pathlib import Path
from PIL import Image,ImageDraw,ImageFont
from html import escape
import json,math,textwrap
OUT=Path(__file__).parent
FONT='/System/Library/Fonts/Supplemental/Arial.ttf'; BOLD='/System/Library/Fonts/Supplemental/Arial Bold.ttf'
C={'bg':'#F4F6F9','navy':'#102745','blue':'#173D67','line':'#8094AB','gold':'#DDB34F','ink':'#16324F','muted':'#526B83','teal':'#087F85','pale':'#E4F3F2','white':'#FFFFFF','border':'#CCD7E3'}
DETAILS={}
class Canvas:
 def __init__(self,w,h,name):
  self.w,self.h,self.name=w,h,name;self.img=Image.new('RGB',(w,h),C['bg']);self.d=ImageDraw.Draw(self.img);self.svg=[f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"><rect width="100%" height="100%" fill="{C["bg"]}"/>'];self.boxes=[]
 def rect(self,xy,fill,stroke=None,r=16,width=2):
  x,y,x2,y2=xy;self.d.rounded_rectangle(xy,radius=r,fill=fill,outline=stroke,width=width);self.svg.append(f'<rect x="{x}" y="{y}" width="{x2-x}" height="{y2-y}" rx="{r}" fill="{fill}" stroke="{stroke or fill}" stroke-width="{width}"/>')
 def txt(self,x,y,text,size=25,color=None,bold=False):
  font=ImageFont.truetype(BOLD if bold else FONT,size);color=color or C['ink'];self.d.text((x,y),text,font=font,fill=color);self.svg.append(f'<text x="{x}" y="{y+size*.85}" fill="{color}" font-family="Arial,sans-serif" font-size="{size}" font-weight="{700 if bold else 400}">{escape(text)}</text>')
 def wrap(self,text,size,maxw):
  f=ImageFont.truetype(FONT,size);out=[]
  for paragraph in text.split('\n'):
   line=''
   for word in paragraph.split():
    trial=(line+' '+word).strip()
    if f.getlength(trial)>maxw and line:out.append(line);line=word
    else:line=trial
   out.append(line)
  return out
 def lines(self,x,y,text,maxw,size=25,color=None,lineh=None):
  lines=self.wrap(text,size,maxw);lh=lineh or int(size*1.34)
  for i,l in enumerate(lines):self.txt(x,y+i*lh,l,size,color)
  return y+len(lines)*lh
 def arrow(self,pts,color=None,dashed=False,width=4):
  color=color or C['line'];self.d.line(pts,fill=color,width=width,joint='curve');p0,p1=pts[-2:];a=math.atan2(p1[1]-p0[1],p1[0]-p0[0]);sz=12
  tri=[p1,(p1[0]-sz*math.cos(a-.5),p1[1]-sz*math.sin(a-.5)),(p1[0]-sz*math.cos(a+.5),p1[1]-sz*math.sin(a+.5))];self.d.polygon(tri,fill=color)
  self.svg.append('<polyline points="'+' '.join(f'{x},{y}' for x,y in pts)+f'" fill="none" stroke="{color}" stroke-width="{width}" '+('stroke-dasharray="9 7"' if dashed else '')+'/>');self.svg.append('<polygon points="'+' '.join(f'{x},{y}' for x,y in tri)+f'" fill="{color}"/>')
 def card(self,id,x,y,w,h,title,body,tag=None,accent=False,light=False):
  fill=C['pale'] if light else C['white'];stroke=C['teal'] if light else C['border'];self.svg.append(f'<g class="node" data-node="{id}" tabindex="0" role="button" aria-label="{escape(title)}">');self.rect((x,y,x+w,y+h),fill,stroke);self.rect((x,y,x+8,y+h),C['gold'] if accent else C['teal'] if light else C['blue'],r=4)
  ty=y+24
  if tag:self.txt(x+25,ty,tag.upper(),18,C['teal'] if light else C['muted'],True);ty+=31
  titles=self.wrap(title,29,w-52)
  for line in titles:self.txt(x+25,ty,line,29,C['ink'],True);ty+=36
  by=self.lines(x+25,ty+14,body,w-52,size=22,color=C['muted'],lineh=29)
  if by>y+h-5:raise ValueError(f'Overflow {id}: {by} > {y+h}')
  self.svg.append('</g>');DETAILS[id]={'title':title,'body':body,'tag':tag};self.boxes.append((id,x,y,w,h))
 def header(self,title,subtitle):
  self.rect((0,0,self.w,175),C['navy'],r=0);self.txt(65,35,'BUSOLA / DESIRED DESIGN',22,C['gold'],True);self.txt(65,76,title,44,C['white'],True);self.txt(65,135,subtitle,22,'#C6D7E9')
 def section(self,n,y,label):
  self.txt(70,y,f'{n:02d}',22,C['teal'],True);self.txt(122,y,label.upper(),22,C['muted'],True)
 def save(self):
  self.img.save(OUT/(self.name+'.png'));(OUT/(self.name+'.svg')).write_text('\n'.join(self.svg)+'</svg>')

c=Canvas(2200,2480,'busola-desired-workflow');c.header('One travel team. One shared memory.','Target operating model • every AI call uses Headroom → OmniRoute • no client model preselection')
c.section(1,210,'Listen, remember and coordinate')
c.card('traveler',70,255,490,205,'Traveler','Text or voice\nDeepgram transcription\nElevenLabs speech • Simli avatar',tag='Human experience',accent=True)
c.card('concierge',610,255,490,205,'Warm AI concierge','Gather what is missing. Remember what is known. Understand intent, budget and priorities.',tag='Conversation director')
c.card('tripstate',1150,255,490,205,'Living trip state','Dates, stops, party, rooms, budget, pinned experiences and current choices.',tag='Shared working context')
c.arrow([(560,355),(610,355)]);c.arrow([(1100,355),(1150,355)])
c.section(2,500,'All model work enters the same intelligence layer')
c.card('headroom',70,545,760,220,'Headroom','Prepare useful context. Optimize/compress without losing facts. Reuse valid cache. Preserve the requested output contract.',tag='Context processing',accent=True)
c.card('omniroute',880,545,760,220,'OmniRoute','Interpret the task. Rank eligible models and accounts. Select best fit; use deadline-aware fallback, local last.',tag='Central model selection',accent=True)
c.arrow([(855,460),(855,485),(45,485),(45,655),(70,655)]);c.arrow([(830,655),(880,655)],C['gold'])
c.section(3,805,'Coordinate specialist work — route each AI call above')
for x,id,title,body in [(70,'flights','Flights','Routes, cabins, fare tradeoffs and sensible upgrades.'),(475,'stays','Stays','Rooms, location, board, conditions and traveler fit.'),(880,'ground','Transport','Airports, intercity legs and realistic connections.'),(1285,'experiences','Experiences','Interests, activities, dining and protected must-haves.')]:c.card(id,x,850,355,210,title,body,tag='AI specialist')
c.arrow([(1260,765),(1260,830),(247,830),(247,850)])
for xx in [652,1057,1462]:c.arrow([(1260,830),(xx,830),(xx,850)])
c.section(4,1100,'Use tools and inventory; attach evidence to every option')
c.card('toolbroker',70,1145,490,245,'Tool layer','AI chooses useful tools and arguments. Supplier adapters, search, browser, FX, arithmetic and itinerary tools.',tag='Execute • inspect • remember')
c.card('web',610,1145,490,245,'Search + browser','Firecrawl search/scrape. Browserbase cloud browser; local Chrome fallback. Read any relevant public source.',tag='Web discovery + retrieval')
c.card('suppliers',1150,1145,490,245,'Supplier inventory','Firm APIs and repositories (Coral when connected). Official airlines, hotels, tours, transport and aggregators.',tag='API-first + online fallback')
c.arrow([(1462,1060),(1660,1060),(1660,1130),(315,1130),(315,1145)]);c.arrow([(560,1267),(610,1267)])
c.arrow([(315,1390),(315,1410),(1395,1410),(1395,1390)])
c.section(5,1430,'Compile, validate and explain a coherent trip')
c.card('evidence',70,1475,760,235,'Evidence + itinerary engine','Bind source URL, read time, currency, price basis and quantities. Check dates, nights, transfers and return flight. Distinguish estimates from confirmed quotes.',tag='Tools validate facts and arithmetic')
c.card('recommendations',880,1475,760,235,'Thoughtful recommendations','AI compares the whole trip against budget and preferences. Explain tradeoffs; offer supported packages or near-price upgrades softly, never silently replace.',tag='AI chooses and explains')
c.arrow([(1640,1380),(1660,1380),(1660,1460),(450,1460),(450,1475)]);c.arrow([(830,1592),(880,1592)],C['gold'])
c.section(6,1750,'Traveler decides; the team adapts and continues')
c.card('booking',70,1795,490,255,'Booking handoff','Traveler chooses and pays with supplier. Keep checkout links; retrieve real supplier confirmations. A saved plan is not a booking.',tag='Human control')
c.card('changes',610,1795,490,255,'Changes + anticipation','Apply a budget/date edit once. Preserve must-haves. Reuse fresh evidence; refresh only changed or expired parts. Explain the revised plan.',tag='Continuous service')
c.card('recovery',1150,1795,490,255,'Recovery + resume','Select another eligible model when needed. Keep facts and completed searches. Resume safely; never fabricate prices or replay uncertain transactions.',tag='Useful failure handling')
c.arrow([(1260,1710),(1660,1710),(1660,1780),(315,1780),(315,1795)]);c.arrow([(560,1922),(610,1922)]);c.arrow([(1100,1922),(1150,1922)])
# Explicit shared-memory spine.
c.rect((1700,255,2130,2050),C['pale'],'#85BEBB',22);c.txt(1730,290,'ONE BRAIN',35,C['teal'],True);c.txt(1730,338,'SHARED MEMORY BACKBONE',19,C['teal'],True)
y=402
for title,body in [('Recall before asking','Traveler facts, preferences, decisions, constraints and open tasks.'),('One current trip','Every specialist works from the same versioned trip, not separate remembered copies.'),('Evidence has a clock','Store sources and conditions. A remembered price is not a current quote.'),('Persist outcomes','Save choices, edits, confirmations, failures and resumable work.'),('Prove the save','Write receipt → exact readback → later retrieval. No “saved” claim from a bare HTTP200.'),('Shared, scoped context','Authorized agents and tools share useful memory; traveler/session boundaries remain distinct.'),('Busola memory adapter','Public save receipts observed; existing memory preference honored. Independent exact readback verified. SQLite remains the working trip state.')]:
 c.txt(1730,y,title,25,C['teal'],True);y=c.lines(1730,y+41,body,365,23,C['muted'],31)+48
for yy in [357,655,1267,1592,1922]:
 c.arrow([(1640,yy-5),(1698,yy-5)],C['teal'],True,3)
 c.arrow([(1698,yy+5),(1640,yy+5)],C['teal'],True,3)
c.rect((70,2110,2130,2290),C['navy'],r=18);c.txt(100,2140,'OBSERVABILITY + LEARNING',22,C['gold'],True);c.lines(100,2180,'Record request IDs, selected provider/model, latency, fallback attempts, source evidence, trip changes and save receipts. Feed observed reliability and task outcomes back into central routing and team memory.',1980,25,'#E4EDF7',34)
c.txt(70,2330,'READ THIS AS THE TARGET DESIGN — not a claim that every connection is already live.',23,C['ink'],True)
c.lines(70,2370,'Verified update: routing repair is public with no build-stamp gate or forced Headroom bypass. Browserbase read passed in 4.89s; session closed. One Brain public save receipts observed; independent exact readback verified. 667 tests pass. Direct answer-quality scoring remains unavailable.',2050,22,C['muted'],30);c.save()

c=Canvas(2200,1780,'busola-model-selection');c.header('How one ask becomes the right AI calls','Selection repeats per AI subtask • context, task, tool use and model choice remain connected')
c.card('ask',70,240,490,210,'One traveler ask','“Cut €250, keep the Alfama tour, and retain Lisbon + Madrid.”',tag='User intent',accent=True)
c.card('prepare',610,240,490,210,'Recall + task context','Load the current brief, prior decisions, evidence freshness and protected choices from shared memory.',tag='Busola + One Brain')
c.card('context',1150,240,980,210,'Headroom','Process context and valid cache; preserve traveler facts, source evidence and structured output. No Busola-forced bypass.',tag='Context layer',accent=True)
c.arrow([(560,335),(610,335)]);c.arrow([(1100,335),(1150,335)])
c.arrow([(1640,450),(1640,475),(45,475),(45,695),(105,695)])
c.rect((70,495,2130,1210),'#EDF2F8',C['border'],20);c.txt(105,525,'OMNIROUTE — THE CENTRAL SELECTION AUTHORITY',26,C['ink'],True)
c.card('classify',105,590,610,210,'Understand the task','Intake, extraction, itinerary reasoning, revision or explanation. Determine complexity and required capabilities.',tag='1 • Task profile')
c.card('eligible',795,590,610,210,'Find eligible candidates','Configured accounts + capabilities + context + compatibility + health + quota + operator cost policy.',tag='2 • Runtime eligibility')
c.card('rank',1485,590,610,210,'Rank best fit','Task/complexity fit, reliability, health, quota and measured latency. Use current evidence, not a client model list.',tag='3 • Score + order')
c.arrow([(715,695),(795,695)]);c.arrow([(1405,695),(1485,695)])
c.card('deadline',105,875,610,240,'Apply deadline evidence','Reorder using observed timely successes and misses. No random selection for fit-first. Keep eligible local fallback last.',tag='4 • Responsiveness')
c.card('dispatch',795,875,610,240,'Dispatch + validate','Call the selected account/model. Preserve the actual identity and validate its response contract before using it.',tag='5 • Execution',accent=True)
c.card('fallback',1485,875,610,240,'Recover centrally','On an eligible retryable failure, try the next candidate within budget. Exhaustion returns an honest, resumable failure.',tag='6 • Fallback')
c.arrow([(1790,800),(1790,838),(410,838),(410,875)]);c.arrow([(715,995),(795,995)]);c.arrow([(1405,995),(1485,995)]);c.arrow([(1790,1115),(1790,1158),(1100,1158),(1100,1115)],C['teal'])
c.card('result',70,1270,650,235,'Use the AI result','Busola executes tool calls, validates sources and totals, updates the shared trip and explains the recommendation.',tag='A successful subtask')
c.card('repeat',775,1270,650,235,'Route the next subtask','A different step may select a different model. Flights, source extraction and itinerary revision need not share one fixed model.',tag='Repeat through Headroom → OmniRoute')
c.card('memoryout',1480,1270,650,235,'Save + measure','Persist the accepted facts and outcome. Record timing, selected model, errors, source provenance and memory readback.',tag='One Brain + operational evidence')
c.arrow([(1100,1210),(1100,1240),(395,1240),(395,1270)]);c.arrow([(720,1388),(775,1388)]);c.arrow([(1425,1388),(1480,1388)])
c.txt(70,1560,'NO CLIENT QUALIFIER BEFORE SELECTION',24,C['teal'],True);c.lines(70,1605,'Busola authenticates to the central stack and validates returned facts. It must not gate router upgrades, hardcode provider/model eligibility, or override the operator’s central selection policy.',2050,25,C['muted'],35)
c.txt(70,1710,'Target quality feedback is explicit; the observed router currently has no direct answer-quality score.',22,C['muted']);c.save()
(OUT/'DESIGN-PHILOSOPHY.md').write_text('''# Shared Current\n\nThe visual language places durable shared memory alongside a clear sequence of accountable decisions. The blue spine communicates trust and continuity; gold marks moments of reasoning and human choice. Teal identifies context that survives an individual response.\n\nThe grid is deliberately exact. Wide gutters separate responsibilities, while arrows show the movement of evidence and intent. Labels remain brief enough that spatial relationships carry most of the meaning. Every card, connector and baseline is deliberately aligned for engineering review.\n\nThe drawing treats a human conversation as a continuous system rather than a stack of disconnected tools. Memory flows alongside the process; it does not sit at the end as a filing cabinet. The model-selection panel is a magnification of one shared layer, not a competing architecture.\n\nThis is an editable target design. Clear caveats separate desired connections from live proof, so visual polish never turns an intended capability into a false deployment claim.\n''')
# Self-contained HTML embeds both editable SVG canvases and clickable descriptions.
svgs=[(OUT/(n+'.svg')).read_text() for n in ['busola-desired-workflow','busola-model-selection']]
html='''<!doctype html><html lang="en"><meta charset="utf-8"><title>Busola desired workflow</title><style>body{margin:0;background:#e8edf4;color:#102745;font:16px Arial}header{position:sticky;top:0;background:#102745;color:white;padding:16px 24px;z-index:5;display:flex;gap:12px;align-items:center}header b{margin-right:auto}button{border:1px solid #ddbf70;background:#fff4d4;color:#102745;border-radius:7px;padding:10px 16px;cursor:pointer}.view{display:none;margin:22px 390px 22px 22px}.view.active{display:block}.view svg{width:100%;height:auto;background:#f4f6f9;box-shadow:0 8px 35px #10274520}.node{cursor:pointer}.node:hover rect{stroke:#ddb34f;stroke-width:4}aside{position:fixed;right:20px;top:100px;width:315px;border-radius:14px;background:white;padding:22px;box-shadow:0 8px 35px #10274520;line-height:1.55}small{color:#526b83}h2{margin:4px 0 14px;font-size:25px}.tag{font-size:12px;color:#087f85;text-transform:uppercase;letter-spacing:1px}a{color:#087f85}p{margin:12px 0}@media(max-width:900px){aside{position:static;width:auto;margin:20px}.view{margin:15px}} </style><header><b>BUSOLA · Desired operating design</b><button onclick="show(0)">Full workflow</button><button onclick="show(1)">Model-selection zoom</button><button onclick="downloadSVG()">Download editable SVG</button></header>'''
for i,svg in enumerate(svgs):html+=f'<main class="view {"active" if i==0 else ""}" id="view{i}">{svg}</main>'
html+='''<aside><div class="tag" id="tag">Target architecture</div><h2 id="title">Explore the workflow</h2><p id="body">Click any card to inspect its responsibility. Use the two views to move between the full travel agency team and the request-level model-selection flow.</p><hr><small>One Brain is the shared-memory backbone. This target drawing is not a claim that every depicted integration has passed live verification.</small><p><small>Verified: public routing repair, no build gate or forced bypass; Browserbase read 4.89s and session closed; 667 tests pass. One Brain public save receipts observed, honoring the existing memory preference. Independent exact readback verified. Direct answer-quality scoring remains unavailable.</small></p></aside><script>const details='''+json.dumps(DETAILS)+''';let current=0;function show(i){current=i;document.querySelectorAll('.view').forEach((v,j)=>v.classList.toggle('active',i===j))}document.querySelectorAll('.node').forEach(n=>{function select(){const d=details[n.dataset.node];document.querySelector('#title').textContent=d.title;document.querySelector('#body').textContent=d.body;document.querySelector('#tag').textContent=d.tag||'Responsibility'}n.addEventListener('click',select);n.addEventListener('keydown',e=>{if(e.key==='Enter')select()})});function downloadSVG(){const s=document.querySelector('#view'+current+' svg').outerHTML;const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([s],{type:'image/svg+xml'}));a.download=current?'busola-model-selection.svg':'busola-desired-workflow.svg';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}</script></html>'''
(OUT/'busola-workflow-interactive.html').write_text(html)
(OUT/'README.md').write_text('''# Busola desired design — November 14, 2026\n\nOpen `busola-workflow-interactive.html` for a self-contained, clickable two-view workflow. PNGs are review-ready exports; SVGs are editable originals. All artifacts describe the intended design. The live runtime must be verified separately.\n\n- Full workflow: `busola-desired-workflow.png` / `.svg`\n- Model-selection zoom: `busola-model-selection.png` / `.svg`\n- Generator: `draw_workflow.py`\n\nThe user explicitly asked for One Brain shared memory and all Busola tooling, including actual Browserbase wiring. Browserbase app reading is now live-verified in 4.89 seconds and its session closed. Routing repair is deployed publicly without a build-stamp runtime gate or forced Headroom bypass. The integrated suite reports 667 passing tests. Public One Brain save receipts have been observed and the existing opt-in memory preference is honored; independent exact readback is verified. Headroom’s built-in memory setting and the explicit Busola One Brain adapter are separate mechanisms. Direct answer-quality scoring remains unavailable. These verified status notes do not assert every wider target capability is deployed.\n''')
print('Created',*[p.name for p in OUT.iterdir()],sep='\n')
