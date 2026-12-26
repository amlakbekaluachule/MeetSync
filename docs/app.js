'use strict';
/* MeetSync live demo — simulated team, real scheduling logic.
   The slot scorer mirrors packages/ai-service SchedulingService.findCommonSlots
   (business-hours scan, busy-interval exclusion, midday preference) and extends
   it per-participant across timezones with a fairness penalty. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const HOUR = 3600_000, MIN = 60_000;

const TEAM = [
  { id:'you',  name:'You (Host)', role:'Product · New York',  tz:'America/New_York',    city:'NYC', face:'🧑🏽‍💻', c1:'#0369a1', c2:'#4f46e5', avatar:'#0284c7', work:[9,17] },
  { id:'maya', name:'Maya Chen',  role:'Design · San Francisco', tz:'America/Los_Angeles', city:'SFO', face:'👩🏻‍🎨', c1:'#7c3aed', c2:'#db2777', avatar:'#7c3aed', work:[9,17] },
  { id:'liam', name:'Liam Osei',  role:'Backend · London',    tz:'Europe/London',       city:'LDN', face:'👨🏿‍💻', c1:'#0f766e', c2:'#0369a1', avatar:'#0f766e', work:[9,17] },
  { id:'sofia',name:'Sofia Rossi',role:'ML · Berlin',         tz:'Europe/Berlin',       city:'BER', face:'👩🏽‍🔬', c1:'#b45309', c2:'#be123c', avatar:'#b45309', work:[9,17] },
  { id:'arjun',name:'Arjun Nair', role:'Platform · Bangalore',tz:'Asia/Kolkata',        city:'BLR', face:'👨🏽‍🚀', c1:'#15803d', c2:'#0e7490', avatar:'#15803d', work:[10,18] },
  { id:'zoe',  name:'Zoe Walker', role:'Mobile · Sydney',     tz:'Australia/Sydney',    city:'SYD', face:'👩🏼‍💻', c1:'#be185d', c2:'#7c2d12', avatar:'#be185d', work:[9,17] },
];
const state = {
  selected: new Set(TEAM.map(m => m.id)),
  duration: 30, pref: 'balanced', buffer: false,
  weekOffset: 0, meetings: [], room: null, selectedSlot: null,
  muted:false, camOff:false, sharing:false, hand:false, recording:false, recStart:0,
};
try {
  const saved = JSON.parse(localStorage.getItem('meetsync-demo') || '{}');
  if (Array.isArray(saved.meetings)) state.meetings = saved.meetings;
  if (Array.isArray(saved.selected)) state.selected = new Set(saved.selected.filter(id => TEAM.some(m => m.id === id)));
} catch { /* fresh demo */ }
const persist = () => { try { localStorage.setItem('meetsync-demo', JSON.stringify({ meetings: state.meetings, selected:[...state.selected] })); } catch {} };
const member = id => TEAM.find(m => m.id === id);
const selectedMembers = () => TEAM.filter(m => state.selected.has(m.id));

/* ---------- time helpers ---------- */
const fmtLocal = (date, tz, opts={}) => new Intl.DateTimeFormat('en-US',
  { timeZone: tz, hour:'numeric', minute:'2-digit', ...opts }).format(date);
const hourInTz = (date, tz) => {
  const parts = new Intl.DateTimeFormat('en-US',{timeZone:tz,hour:'numeric',minute:'numeric',hourCycle:'h23'}).formatToParts(date);
  const h = +parts.find(p=>p.type==='hour').value % 24;
  const m = +parts.find(p=>p.type==='minute').value;
  return h + m/60;
};
const dayLabel = d => d.toLocaleDateString('en-US',{weekday:'short',timeZone:'UTC'});
const dateLabel = d => d.toLocaleDateString('en-US',{month:'short',day:'numeric',timeZone:'UTC'});
const utcTime = d => d.toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
function startOfWeekUTC(offsetWeeks=0){
  const now = new Date(); const d = new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),now.getUTCDate()));
  const dow = (d.getUTCDay()+6)%7; d.setUTCDate(d.getUTCDate()-dow+offsetWeeks*7); return d;
}
/* Deterministic busy blocks: seeded per member+day so the demo is stable. */
function seededRand(seed){ let s=seed>>>0; return () => { s=(s*1664525+1013904223)>>>0; return s/4294967296; }; }
function busyBlocks(memberId, dayStartUtc){
  const idx = TEAM.findIndex(m=>m.id===memberId);
  const seed = idx*100000 + Math.floor(dayStartUtc.getTime()/86400000)%100000;
  const rnd = seededRand(seed); const blocks=[]; const count = 1+Math.floor(rnd()*3);
  for(let i=0;i<count;i++){
    const startH = 6+Math.floor(rnd()*14); const len = [30,60,60,90][Math.floor(rnd()*4)];
    blocks.push({ start: dayStartUtc.getTime()+startH*HOUR, end: dayStartUtc.getTime()+startH*HOUR+len*MIN });
  }
  return blocks;
}

/* ---------- slot scoring (mirrors + extends the AI service) ---------- */
function painFor(memberObj, start, end){
  const h1 = hourInTz(start, memberObj.tz), h2 = hourInTz(end, memberObj.tz);
  const [w1,w2] = memberObj.work;
  // Minutes outside working hours, wrapping past midnight.
  const outside = Math.max(0, w1-h1) + Math.max(0, (h2<h1? h2+24 : h2)-w2);
  const edge = (h1>=w1 && h1<w1+1) || (h2>w2-1 && h2<=w2) ? 0.35 : 0; // shoulder hours
  return outside*2 + edge;
}
function scoreSlot(start, durationMin){
  const end = new Date(start.getTime()+durationMin*MIN);
  const members = selectedMembers(); if(!members.length) return null;
  const pad = state.buffer ? 15*MIN : 0;
  let busyHit = 0; const pains = [];
  for(const m of members){
    const dayStart = new Date(Date.UTC(start.getUTCFullYear(),start.getUTCMonth(),start.getUTCDate()));
    const hit = busyBlocks(m.id, dayStart).some(b => start.getTime()-pad < b.end && end.getTime()+pad > b.start);
    if(hit) busyHit++;
    pains.push(painFor(m, start, end));
  }
  const avgPain = pains.reduce((a,b)=>a+b,0)/pains.length;
  const maxPain = Math.max(...pains);
  const variance = pains.reduce((a,p)=>a+(p-avgPain)**2,0)/pains.length;
  let score = 100 - avgPain*16 - maxPain*7 - Math.sqrt(variance)*5 - busyHit*38;
  const hostHour = hourInTz(start, TEAM[0].tz);
  if(state.pref==='morning') score += hostHour>=9&&hostHour<12 ? 6 : hostHour>=12 ? -5 : 0;
  if(state.pref==='afternoon') score += hostHour>=13&&hostHour<17 ? 6 : hostHour<12 ? -5 : 0;
  if(state.pref==='host') score += hostHour>=10&&hostHour<=15 ? 9 : -8;
  if(state.pref==='balanced') score -= Math.sqrt(variance)*4; // fairness matters most
  return { start, end, score: Math.max(0, Math.min(100, Math.round(score))),
           pains, busyHit, fairness: Math.max(0, Math.round(100 - Math.sqrt(variance)*26 - maxPain*9)) };
}
function allSlots(){
  const slots=[]; const today = startOfWeekUTC(0); const now = Date.now();
  // Anchor the 7-day scan at today (UTC) so suggestions are always future.
  const anchor = new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate()));
  for(let day=0; day<7; day++){
    const date = new Date(anchor.getTime()+day*86400000);
    if([0,6].includes(date.getUTCDay())) continue;
    for(let half=0; half<48; half++){
      const start = new Date(date.getTime()+half*30*MIN);
      if(start.getTime() <= now) continue;
      const s = scoreSlot(start, state.duration); if(s) slots.push(s);
    }
  }
  return { slots, anchor, today };
}
function heatColor(score){
  if(score>=82) return '#34d399'; if(score>=68) return '#0e7490';
  if(score>=50) return '#155e75'; if(score>=34) return '#713f5c'; return '#7f1d3a';
}
function slotExplanation(slot){
  const members = selectedMembers();
  const locals = members.map((m,i)=>({ m, pain: slot.pains[i],
    label: `${m.city} ${fmtLocal(slot.start,m.tz)}` }));
  const comfy = locals.filter(l=>l.pain<0.4), hurting = locals.filter(l=>l.pain>=1.6);
  const bits=[];
  if(comfy.length) bits.push(`${comfy.length}/${members.length} inside working hours`);
  if(hurting.length) bits.push(`${hurting.map(l=>l.m.city).join(', ')} outside hours`);
  if(slot.busyHit) bits.push(`${slot.busyHit} busy conflict${slot.busyHit>1?'s':''}`);
  else bits.push('no busy conflicts');
  bits.push(`fairness ${slot.fairness}/100`);
  return { locals, text: bits.join(' · ') };
}

/* ---------- toast ---------- */
let toastTimer;
function toast(msg){
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(()=>el.classList.remove('show'), 3400);
}

/* ---------- team + heatmap + suggestions ---------- */
function renderTeam(){
  $('#teamGrid').innerHTML = TEAM.map(m => {
    const on = state.selected.has(m.id);
    const busyToday = busyBlocks(m.id, new Date(Date.UTC(new Date().getUTCFullYear(),new Date().getUTCMonth(),new Date().getUTCDate())));
    return `<button type="button" class="member ${on?'':'off'}" data-member="${m.id}" aria-pressed="${on}"
      title="${on?'Remove from':'Add to'} scheduling">
      <span class="avatar" style="background:linear-gradient(140deg,${m.c1},${m.c2})">${m.face}</span>
      <strong>${m.name}</strong><span class="role">${m.role}</span>
      <span class="local" data-local="${m.id}">--:--</span> <span class="tz">${m.city} · ${m.tz.replace('_',' ')}</span>
      <span class="busy">Busy today: ${busyToday.map(b=>utcTime(new Date(b.start))+' UTC').join(' · ') || '—'}</span>
    </button>`;
  }).join('');
  $$('#teamGrid .member').forEach(el => el.addEventListener('click', () => {
    const id = el.dataset.member;
    if(state.selected.has(id) && state.selected.size===1){ toast('Keep at least one participant selected.'); return; }
    state.selected.has(id) ? state.selected.delete(id) : state.selected.add(id);
    persist(); renderAll();
  }));
  tickClocks();
}
function tickClocks(){
  const now = new Date();
  $('#clock').textContent = now.toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});
  TEAM.forEach(m => { const el = $(`[data-local="${m.id}"]`); if(el) el.textContent = fmtLocal(now, m.tz); });
}
function renderHeatmap(slots, anchor){
  const byKey = new Map(slots.map(s => [s.start.getTime(), s]));
  const best = slots.reduce((a,s)=>!a||s.score>a.score?s:a, null);
  let html = '<div class="hm-row hm-head"><div>UTC →</div>' +
    Array.from({length:24},(_,h)=>`<div>${h%3===0?String(h).padStart(2,'0'):''}</div>`).join('') + '</div>';
  for(let day=0; day<7; day++){
    const date = new Date(anchor.getTime()+day*86400000);
    html += `<div class="hm-row"><div class="hm-day">${dayLabel(date)}<span>${dateLabel(date)}</span></div>`;
    for(let h=0; h<24; h++){
      const start = new Date(date.getTime()+h*HOUR);
      const slot = byKey.get(start.getTime());
      const past = start.getTime() <= Date.now();
      const weekend = [0,6].includes(date.getUTCDay());
      if(!slot || weekend){
        html += `<button type="button" class="hm-cell past" style="background:#123043" disabled aria-label="${dayLabel(date)} ${utcTime(start)} UTC unavailable"></button>`;
      } else {
        const sel = state.selectedSlot && state.selectedSlot.start.getTime()===start.getTime();
        html += `<button type="button" class="hm-cell ${sel?'selected':''}" data-slot="${start.getTime()}"
          style="background:${heatColor(slot.score)}" title="${dayLabel(date)} ${utcTime(start)} UTC · score ${slot.score}"
          aria-label="${dayLabel(date)} ${utcTime(start)} UTC score ${slot.score}"></button>`;
      }
      void past;
    }
    html += '</div>';
  }
  $('#heatmap').innerHTML = html;
  $$('#heatmap .hm-cell[data-slot]').forEach(el => {
    const show = () => inspectSlot(byKey.get(+el.dataset.slot));
    el.addEventListener('mouseenter', show);
    el.addEventListener('focus', show);
    el.addEventListener('click', () => { state.selectedSlot = byKey.get(+el.dataset.slot); renderHeatmap(slots, anchor); inspectSlot(state.selectedSlot, true); });
  });
  if(best){
    $('#statBest').textContent = best.score;
    $('#statFair').textContent = best.fairness;
    $('#orbitCaption').textContent =
      `Best slot: ${dayLabel(best.start)} ${utcTime(best.start)} UTC · score ${best.score} · fairness ${best.fairness}/100`;
  }
}
function inspectSlot(slot, pin=false){
  if(!slot) return;
  const { locals, text } = slotExplanation(slot);
  $('#slotDetail').innerHTML =
    `<strong>${dayLabel(slot.start)} ${dateLabel(slot.start)} · ${utcTime(slot.start)}–${utcTime(slot.end)} UTC</strong>
     · score <strong>${slot.score}</strong> · ${text}<br/>` +
    locals.map(l=>`${l.label}${l.pain>=1.6?' ⚠':''}`).join(' &nbsp;·&nbsp; ') +
    (pin ? ' &nbsp;<button class="btn btn-primary" id="bookInspected" type="button">Book this slot</button>' : '');
  const btn = $('#bookInspected');
  if(btn) btn.addEventListener('click', () => bookSlot(slot));
}
function renderSuggestions(slots){
  const top = [...slots].sort((a,b)=>b.score-a.score || a.start-b.start).slice(0,5);
  $('#suggestions').innerHTML = top.map((slot,i) => {
    const { locals, text } = slotExplanation(slot);
    return `<li class="suggestion ${i===0?'top':''}">
      <div class="sug-top"><span class="sug-when">${i===0?'🏆 ':''}${dayLabel(slot.start)} ${dateLabel(slot.start)} · ${utcTime(slot.start)} UTC</span>
      <span class="score-pill">${slot.score}/100</span></div>
      <p class="sug-why">${text}. Your time: ${fmtLocal(slot.start, Intl.DateTimeFormat().resolvedOptions().timeZone)}.</p>
      <div class="sug-locals">${locals.map(l =>
        `<span class="chip ${l.pain>=1.6?'pain':l.pain<0.4?'ok':''}">${l.label}</span>`).join('')}</div>
      <button class="btn ${i===0?'btn-primary':'btn-glass'}" type="button" data-book="${slot.start.getTime()}">Book + create room</button>
    </li>`;
  }).join('') || '<li class="suggestion">No slots — select at least one teammate.</li>';
  const byKey = new Map(slots.map(s=>[s.start.getTime(),s]));
  $$('#suggestions [data-book]').forEach(el =>
    el.addEventListener('click', () => bookSlot(byKey.get(+el.dataset.book))));
  return top[0] || null;
}
function roomCode(){
  const chars='abcdefghjkmnpqrstuvwxyz23456789'; let code='';
  for(let i=0;i<5;i++) code += chars[Math.floor(Math.random()*chars.length)];
  return `sync-${code}`;
}
function bookSlot(slot, title){
  if(!slot) return;
  const meeting = {
    id: 'm'+Date.now().toString(36), title: title || 'Team sync',
    start: slot.start.toISOString(), end: slot.end.toISOString(),
    roomId: roomCode(), participants: [...state.selected],
  };
  state.meetings.push(meeting); persist();
  toast(`Booked ${dayLabel(slot.start)} ${utcTime(slot.start)} UTC · room ${meeting.roomId}`);
  renderCalendar(); renderAnalytics();
  joinRoom(meeting.roomId, meeting.title);
  document.getElementById('room').scrollIntoView({behavior:'smooth'});
}

/* ---------- calendar ---------- */
const CAL_START_HOUR = 6, CAL_END_HOUR = 22, PX_PER_HOUR = 52;
function seedMeetings(){
  if(state.meetings.length) return;
  const mon = startOfWeekUTC(0);
  const mk = (d,h,dur,title,parts) => ({ id:'seed'+d+h, title,
    start:new Date(mon.getTime()+d*86400000+h*HOUR).toISOString(),
    end:new Date(mon.getTime()+d*86400000+h*HOUR+dur*MIN).toISOString(),
    roomId:roomCode(), participants:parts });
  state.meetings = [
    mk(0,15,30,'Sprint planning',['you','maya','liam','sofia']),
    mk(1,14,60,'Design review',['you','maya','zoe']),
    mk(2,16,45,'ML sync',['you','sofia','arjun']),
    mk(3,15,30,'Platform standup',['you','liam','arjun']),
    mk(4,17,60,'Demo + retro',['you','maya','liam','sofia','arjun','zoe']),
  ];
  persist();
}
function renderCalendar(){
  const mon = startOfWeekUTC(state.weekOffset);
  const days = Array.from({length:5},(_,i)=>new Date(mon.getTime()+i*86400000));
  const todayKey = new Date().toISOString().slice(0,10);
  let html = '<div class="cal-head"><div>UTC</div>' + days.map(d =>
    `<div>${dayLabel(d)}<span>${dateLabel(d)}</span></div>`).join('') + '</div><div class="cal-body">';
  html += '<div class="cal-times">' +
    Array.from({length:CAL_END_HOUR-CAL_START_HOUR},(_,i)=>
      `<div>${String(CAL_START_HOUR+i).padStart(2,'0')}:00</div>`).join('') + '</div>';
  days.forEach((day,di) => {
    html += `<div class="cal-col ${day.toISOString().slice(0,10)===todayKey?'today':''}"
      data-day="${di}" style="height:${(CAL_END_HOUR-CAL_START_HOUR)*PX_PER_HOUR}px">`;
    state.meetings
      .filter(m => { const s=new Date(m.start);
        return s.getUTCFullYear()===day.getUTCFullYear() && s.getUTCMonth()===day.getUTCMonth() && s.getUTCDate()===day.getUTCDate(); })
      .forEach(m => {
        const s=new Date(m.start), e=new Date(m.end);
        const top = ((s.getUTCHours()+s.getUTCMinutes()/60)-CAL_START_HOUR)*PX_PER_HOUR;
        const height = Math.max(30,(e-s)/HOUR*PX_PER_HOUR-4);
        if(top < -height || top > (CAL_END_HOUR-CAL_START_HOUR)*PX_PER_HOUR) return;
        html += `<div class="meeting" data-meeting="${m.id}" tabindex="0" role="button"
          title="Join ${m.title} (${m.roomId})" style="top:${Math.max(0,top)}px;height:${height}px">
          <strong>${m.title}</strong><span>${utcTime(s)}–${utcTime(e)} UTC · ${m.roomId}</span></div>`;
      });
    html += '</div>';
  });
  html += '</div>';
  $('#calendarGrid').innerHTML = html;
  $$('#calendarGrid .meeting').forEach(el => {
    const open = () => { const m = state.meetings.find(x=>x.id===el.dataset.meeting);
      if(m) joinRoom(m.roomId, m.title); };
    el.addEventListener('click', open);
    el.addEventListener('keydown', e => { if(e.key==='Enter'||e.key===' '){ e.preventDefault(); open(); } });
  });
  // Drag-to-create
  $$('#calendarGrid .cal-col').forEach(col => {
    let drag = null;
    const posToTime = (clientY) => {
      const rect = col.getBoundingClientRect();
      const mins = Math.round(((clientY-rect.top)/PX_PER_HOUR*60)/15)*15;
      return Math.max(0, Math.min((CAL_END_HOUR-CAL_START_HOUR)*60, mins));
    };
    col.addEventListener('pointerdown', e => {
      if(e.target.closest('.meeting')) return;
      col.setPointerCapture(e.pointerId);
      drag = { startMin: posToTime(e.clientY), el: document.createElement('div') };
      drag.el.className='meeting draft'; col.appendChild(drag.el);
    });
    col.addEventListener('pointermove', e => {
      if(!drag) return;
      const cur = posToTime(e.clientY);
      const top = Math.min(drag.startMin,cur), bottom = Math.max(drag.startMin,cur);
      drag.el.style.top = (top/60*PX_PER_HOUR)+'px';
      drag.el.style.height = Math.max(26,(bottom-top)/60*PX_PER_HOUR)+'px';
      drag.el.innerHTML = `<strong>New meeting</strong><span>${String(CAL_START_HOUR+Math.floor(top/60)).padStart(2,'0')}:${String(top%60).padStart(2,'0')} UTC</span>`;
      drag.top=top; drag.bottom=Math.max(bottom, top+30);
    });
    col.addEventListener('pointerup', () => {
      if(!drag) return;
      const { top, bottom, el } = drag; drag=null; el.remove();
      const day = days[+col.dataset.day];
      const start = new Date(day.getTime()+(CAL_START_HOUR*60+top)*MIN);
      const end = new Date(day.getTime()+(CAL_START_HOUR*60+bottom)*MIN);
      const form = $('#meetingForm'); form.hidden=false;
      $('#meetingFormWhen').textContent = `${dayLabel(start)} ${dateLabel(start)} · ${utcTime(start)}–${utcTime(end)} UTC`;
      form.dataset.start=start.toISOString(); form.dataset.end=end.toISOString();
      $('#meetingTitle').focus();
    });
  });
}
$('#meetingForm').addEventListener('submit', e => {
  e.preventDefault();
  const form=e.target;
  const slot={ start:new Date(form.dataset.start), end:new Date(form.dataset.end) };
  form.hidden=true;
  bookSlot(slot, $('#meetingTitle').value.trim() || 'Team sync');
  $('#meetingTitle').value='';
});
$('#meetingCancel').addEventListener('click', ()=>{ $('#meetingForm').hidden=true; });
$('#prevWeekBtn').addEventListener('click', ()=>{ state.weekOffset--; renderCalendar(); renderAnalytics(); });
$('#nextWeekBtn').addEventListener('click', ()=>{ state.weekOffset++; renderCalendar(); renderAnalytics(); });
$('#todayBtn').addEventListener('click', ()=>{ state.weekOffset=0; renderCalendar(); renderAnalytics(); });
$('#joinCodeBtn').addEventListener('click', () => {
  const code = $('#roomCodeInput').value.trim().toLowerCase();
  if(!code){ $('#joinMsg').textContent='Enter a room code first.'; return; }
  $('#joinMsg').textContent='';
  joinRoom(code, 'Meeting '+code);
});
$('#newRoomBtn').addEventListener('click', () => joinRoom(roomCode(), 'Instant meeting'));
$('#quickJoinBtn').addEventListener('click', () => {
  joinRoom('sync-demo', 'Demo room');
  document.getElementById('room').scrollIntoView({behavior:'smooth'});
});

/* ---------- simulated video room ---------- */
const CHAT_LINES = [
  ['maya','Pushed the new onboarding flow — can we review the empty states?'],
  ['liam','Signaling held up at 200 concurrent rooms in the load test 🚀'],
  ['sofia','The fairness score is such a nice touch for the Berlin–Sydney overlap.'],
  ['arjun','Redis adapter is live in staging, rooms survive instance restarts now.'],
  ['zoe','Joining from Sydney — this slot is actually humane, thank you 🙏'],
  ['maya','Dropping the Figma link in the doc after this.'],
  ['liam','+1 to shipping the heatmap as the default view.'],
];
const CAPTIONS = [
  '“…so the scheduler scores every half-hour across all six timezones…”',
  '“…fairness penalty means Sydney stops taking the 2 a.m. slot…”',
  '“…signaling scales out with the Redis adapter, media via SFU…”',
  '“…and the whole demo runs with zero backend when offline…”',
];
let roomTimers = [];
function clearRoomTimers(){ roomTimers.forEach(clearInterval); roomTimers=[]; }
function joinRoom(code, title){
  state.room = { code, title, joinedAt: Date.now() };
  state.muted=state.camOff=state.sharing=state.hand=false;
  syncControlStates();
  $('#roomMeta').innerHTML =
    `In room <strong>${code}</strong> · ${title} · simulated participants · ` +
    `<button class="btn btn-ghost" id="copyCode" type="button" style="padding:4px 10px">Copy code</button>`;
  $('#copyCode').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code); toast('Room code copied: '+code); }
    catch { toast('Room code: '+code); }
  });
  renderStage(); renderParticipants();
  $('#chatLog').innerHTML='';
  addChat('system', `You joined ${code}. Participants are simulated for the demo.`);
  setTimeout(()=>addChat('maya','Hey! 👋 Glad the scheduler found us a sane hour.'), 700);
  startRoomSimulation();
  toast('Joined room '+code);
}
function leaveRoom(){
  if(!state.room){ toast('You are not in a room yet.'); return; }
  clearRoomTimers();
  state.room=null; state.recording=false; $('#recTimer').hidden=true;
  $('#roomMeta').textContent='You left the room. Join again any time — the simulated team will be here.';
  $('#captions').textContent='';
  renderStage(); renderParticipants();
  toast('Left the room');
}
$('#leaveBtn').addEventListener('click', leaveRoom);
function renderStage(){
  const stage=$('#stage');
  if(!state.room){
    stage.innerHTML=`<div class="stage-empty"><div><div style="font-size:54px">🎥</div>
      <strong>No active room</strong><br/>Book a suggestion, drag on the calendar, or join with a room code.</div></div>`;
    return;
  }
  const people = TEAM.filter(m => m.id==='you' || state.selected.has(m.id));
  let html='';
  if(state.sharing){
    html += `<div class="tile share-tile"><div class="share-slide">
      <h4>📊 Q3 launch plan</h4><ul>
      <li>Smart scheduler ships with fairness scoring</li>
      <li>Signaling scales via Redis adapter + SFU</li>
      <li>Live demo on GitHub Pages, backend on Render</li></ul>
      <p class="muted">Shared by You · simulated screen</p></div>
      <span class="tile-name">Your screen</span></div>`;
  }
  html += people.map(m => {
    const isYou = m.id==='you';
    const camOff = isYou && state.camOff;
    return `<div class="tile ${camOff?'cam-off':''}" data-tile="${m.id}"
      style="--c1:${m.c1};--c2:${m.c2}">
      <span class="levels" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      <span class="face">${camOff?'🙈':m.face}</span>
      ${isYou && state.hand ? '<span class="hand">✋</span>' : ''}
      <span class="tile-name">${m.name} · ${m.city}</span>
      <span class="tile-icons">
        ${isYou && state.muted ? '<span title="Muted">🔇</span>' : '<span title="Mic on">🎙️</span>'}
        ${camOff ? '<span title="Camera off">📷🚫</span>' : ''}
      </span></div>`;
  }).join('');
  stage.innerHTML=html;
}
function renderParticipants(){
  const people = state.room ? TEAM.filter(m => m.id==='you' || state.selected.has(m.id)) : [];
  $('#participantList').innerHTML = people.length
    ? people.map(m=>`<li><span>${m.face} ${m.name}</span><span class="muted">${m.city} · ${fmtLocal(new Date(),m.tz)}</span></li>`).join('')
    : '<li class="muted">No one here yet</li>';
}
function addChat(who, text){
  const log=$('#chatLog'); if(!log) return;
  const div=document.createElement('div');
  div.className='msg'+(who==='you'?' me':'');
  const name = who==='system' ? 'MeetSync' : who==='you' ? 'You' : member(who)?.name || who;
  div.innerHTML=`<small></small><span></span>`;
  div.querySelector('small').textContent=name;
  div.querySelector('span').textContent=text;
  log.appendChild(div); log.scrollTop=log.scrollHeight;
}
$('#chatForm').addEventListener('submit', e => {
  e.preventDefault();
  const input=$('#chatInput'); const text=input.value.trim(); if(!text) return;
  if(!state.room){ toast('Join a room first, then chat.'); return; }
  addChat('you', text); input.value='';
  const replier = TEAM[1+Math.floor(Math.random()*(TEAM.length-1))];
  setTimeout(()=>{ if(state.room) addChat(replier.id,
    ['Totally agree 👍','Can you drop that in the doc?','That works for '+replier.city+'.','+1, shipping it.'][Math.floor(Math.random()*4)]);
  }, 900+Math.random()*900);
});
function syncControlStates(){
  $('#micBtn').setAttribute('aria-pressed', String(state.muted));
  $('#micBtn').firstChild.textContent = state.muted ? '🔇' : '🎙️';
  $('#camBtn').setAttribute('aria-pressed', String(state.camOff));
  $('#shareBtn').setAttribute('aria-pressed', String(state.sharing));
  $('#handBtn').setAttribute('aria-pressed', String(state.hand));
  $('#recBtn').setAttribute('aria-pressed', String(state.recording));
}
function needRoom(){ if(!state.room){ toast('Join a room first.'); return true; } return false; }
$('#micBtn').addEventListener('click', ()=>{ if(needRoom())return; state.muted=!state.muted; syncControlStates(); renderStage(); });
$('#camBtn').addEventListener('click', ()=>{ if(needRoom())return; state.camOff=!state.camOff; syncControlStates(); renderStage(); });
$('#shareBtn').addEventListener('click', ()=>{ if(needRoom())return; state.sharing=!state.sharing; syncControlStates(); renderStage();
  if(state.sharing) addChat('liam','Seeing your screen clearly 👍'); });
$('#handBtn').addEventListener('click', ()=>{ if(needRoom())return; state.hand=!state.hand; syncControlStates(); renderStage(); });
$('#reactBtn').addEventListener('click', ()=>{
  if(needRoom())return;
  for(let i=0;i<14;i++){
    const s=document.createElement('span'); s.className='reaction';
    s.textContent=['🎉','👏','❤️','🚀','⭐'][i%5];
    s.style.left=(8+Math.random()*84)+'vw'; s.style.bottom='90px';
    s.style.animationDelay=(Math.random()*0.5)+'s';
    document.body.appendChild(s); setTimeout(()=>s.remove(),3000);
  }
});
$('#recBtn').addEventListener('click', ()=>{
  if(needRoom())return;
  state.recording=!state.recording; state.recStart=Date.now();
  $('#recTimer').hidden=!state.recording; syncControlStates();
  toast(state.recording?'Recording started (simulated)':'Recording stopped (simulated)');
});
function startRoomSimulation(){
  clearRoomTimers();
  let speakerIdx=0, chatIdx=0, capIdx=0;
  const rotateSpeaker=()=>{
    if(!state.room) return;
    const tiles=$$('#stage .tile[data-tile]');
    tiles.forEach(t=>t.classList.remove('speaking'));
    const candidates=tiles.filter(t=>t.dataset.tile!=='you' || !state.muted);
    const tile=candidates[speakerIdx++ % Math.max(1,candidates.length)];
    if(tile){ tile.classList.add('speaking');
      $$('.levels i',tile).forEach(bar=>bar.style.height=(4+Math.random()*15)+'px'); }
    $('#captions').textContent='💬 '+CAPTIONS[capIdx++ % CAPTIONS.length];
  };
  rotateSpeaker();
  roomTimers.push(setInterval(rotateSpeaker, 3400));
  roomTimers.push(setInterval(()=>{
    if(!state.room) return;
    const [who,text]=CHAT_LINES[chatIdx++ % CHAT_LINES.length];
    if(state.selected.has(who)) addChat(who,text);
  }, 9000));
  roomTimers.push(setInterval(()=>{
    const quality=[['▂▄▆█','excellent','#34d399'],['▂▄▆_','good','#a3e635'],['▂▄__','fair','#fbbf24']];
    const [bars,label,color]=quality[Math.random()<0.7?0:Math.random()<0.7?1:2];
    const meter=$('#netMeter'); meter.firstChild.textContent=bars+' ';
    $('#netLabel').textContent=label; meter.style.color=color;
    if(state.recording){
      const s=Math.floor((Date.now()-state.recStart)/1000);
      $('#recTime').textContent=String(Math.floor(s/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0');
    }
  },1000));
}

/* ---------- analytics ---------- */
function renderAnalytics(best){
  const members=selectedMembers();
  if(best){
    $('#painChart').innerHTML = members.map((m,i)=>{
      const pain=best.pains[i]; const pct=Math.min(100, pain*34);
      return `<div class="bar-row"><span>${m.face} ${m.city}</span>
        <span class="bar-track"><span class="bar-fill ${pain>=1.6?'hot':''}" style="display:block;width:${Math.max(4,pct)}%"></span></span>
        <strong>${pain.toFixed(1)}</strong></div>`;
    }).join('');
  }
  const mon=startOfWeekUTC(state.weekOffset);
  const counts=[0,0,0,0,0]; let minutes=0;
  state.meetings.forEach(m=>{
    const s=new Date(m.start); const diff=Math.floor((Date.UTC(s.getUTCFullYear(),s.getUTCMonth(),s.getUTCDate())-mon.getTime())/86400000);
    if(diff>=0&&diff<5){ counts[diff]++; minutes+=(new Date(m.end)-s)/MIN; }
  });
  const max=Math.max(1,...counts);
  $('#weekChart').innerHTML=counts.map((c,i)=>
    `<div class="week-col"><strong>${c||''}</strong><div class="week-bar" style="height:${Math.max(4,c/max*105)}px"></div><span>${['Mon','Tue','Wed','Thu','Fri'][i]}</span></div>`).join('');
  const focus=Math.max(0, 40*60-minutes);
  $('#weekSummary').textContent =
    `${counts.reduce((a,b)=>a+b,0)} meetings · ${(minutes/60).toFixed(1)}h in meetings · ~${(focus/60).toFixed(1)}h focus time protected this week.`;
}

/* ---------- backend config (optional real backend) ---------- */
const cfg = { api:'', signal:'' };
try { Object.assign(cfg, JSON.parse(localStorage.getItem('meetsync-demo-backend')||'{}')); } catch {}
$('#configBtn').addEventListener('click', ()=>{
  $('#cfgApi').value=cfg.api||''; $('#cfgSignal').value=cfg.signal||'';
  $('#cfgStatus').textContent = cfg.api||cfg.signal
    ? 'Saved backend URLs will be health-checked; demo falls back locally if unreachable.'
    : 'Running fully locally with simulated participants.';
  $('#configDialog').showModal();
});
$('#cfgSave').addEventListener('click', async e => {
  e.preventDefault();
  cfg.api=$('#cfgApi').value.trim().replace(/\/$/,'');
  cfg.signal=$('#cfgSignal').value.trim().replace(/\/$/,'');
  try{ localStorage.setItem('meetsync-demo-backend', JSON.stringify(cfg)); }catch{}
  const status=$('#cfgStatus');
  if(!cfg.api && !cfg.signal){ status.textContent='Cleared — running fully locally.'; return; }
  status.textContent='Testing backend health…';
  const probe=async url=>{
    if(!url) return 'not set';
    try{
      const ctl=new AbortController(); const t=setTimeout(()=>ctl.abort(),3500);
      const res=await fetch(url+'/health',{signal:ctl.signal}); clearTimeout(t);
      return res.ok ? 'healthy ✔' : 'HTTP '+res.status;
    }catch{ return 'unreachable — local fallback active'; }
  };
  const [api,signal]=await Promise.all([probe(cfg.api),probe(cfg.signal)]);
  status.textContent=`API: ${api} · Signaling: ${signal}`;
  toast('Backend config saved');
});

/* ---------- wiring + init ---------- */
function renderAll(){
  renderTeam();
  const { slots, anchor } = allSlots();
  renderHeatmap(slots, anchor);
  const best = renderSuggestions(slots);
  renderCalendar();
  renderAnalytics(best);
  renderParticipants();
}
$('#durationSel').addEventListener('change', e=>{ state.duration=+e.target.value; renderAll(); });
$('#prefSel').addEventListener('change', e=>{ state.pref=e.target.value; renderAll(); });
$('#bufferChk').addEventListener('change', e=>{ state.buffer=e.target.checked; renderAll(); });
seedMeetings();
renderAll();
renderStage();
setInterval(tickClocks, 1000);
setInterval(()=>{ if(state.room) renderParticipants(); }, 30000);
