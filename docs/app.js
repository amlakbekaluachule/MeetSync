'use strict';
/* MeetSync live demo — simulated team, real scheduling logic.
   The slot scorer mirrors packages/ai-service SchedulingService.findCommonSlots
   (business-hours scan, busy-interval exclusion, midday preference) and extends
   it per-participant across timezones with a fairness penalty. */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const HOUR = 3600_000, MIN = 60_000;

const TEAM = [
  { id:'you',  name:'You (Host)', role:'Product · New York',  tz:'America/New_York',    city:'NYC', initials:'YO', avatar:'#6D28D9', work:[9,17] },
  { id:'maya', name:'Maya Chen',  role:'Design · San Francisco', tz:'America/Los_Angeles', city:'SFO', initials:'MC', avatar:'#7d5ba6', work:[9,17] },
  { id:'liam', name:'Liam Osei',  role:'Backend · London',    tz:'Europe/London',       city:'LDN', initials:'LO', avatar:'#2e7d6b', work:[9,17] },
  { id:'sofia',name:'Sofia Rossi',role:'ML · Berlin',         tz:'Europe/Berlin',       city:'BER', initials:'SR', avatar:'#b25e09', work:[9,17] },
  { id:'arjun',name:'Arjun Nair', role:'Platform · Bangalore',tz:'Asia/Kolkata',        city:'BLR', initials:'AN', avatar:'#3f7d3a', work:[10,18] },
  { id:'zoe',  name:'Zoe Walker', role:'Mobile · Sydney',     tz:'Australia/Sydney',    city:'SYD', initials:'ZW', avatar:'#a63d63', work:[9,17] },
];
const avatarHtml = (m, cls='avatar') =>
  `<span class="${cls}" style="background:${m.avatar}" aria-hidden="true">${m.initials}</span>`;
/* Escape user-entered text before it goes into innerHTML. Meeting
   titles and room codes are typed by the user and persisted in
   localStorage; interpolating them raw made a title like
   `<img src=x onerror=...>` execute on every calendar render. */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c =>
  ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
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
  if(score>=82) return '#6D28D9'; if(score>=68) return '#C4B5FD';
  if(score>=50) return '#EDE9FE'; if(score>=34) return '#fdeeda'; return '#fdecec';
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
      ${avatarHtml(m)}
      <span class="who"><strong>${m.name}</strong><span class="role">${m.role}</span></span>
      <span class="local"><span data-local="${m.id}">--:--</span><small>${m.city}</small></span>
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
        html += `<button type="button" class="hm-cell past"  disabled aria-label="${dayLabel(date)} ${utcTime(start)} UTC unavailable"></button>`;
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
    renderHero(best);
  }
}
function inspectSlot(slot, pin=false){
  if(!slot) return;
  const { locals, text } = slotExplanation(slot);
  $('#slotDetail').innerHTML =
    `<strong>${dayLabel(slot.start)} ${dateLabel(slot.start)} · ${utcTime(slot.start)}–${utcTime(slot.end)} UTC</strong>
     · score <strong>${slot.score}</strong> · ${text}<br/>` +
    locals.map(l=>`${l.label}${l.pain>=1.6?' (outside hours)':''}`).join(' &nbsp;·&nbsp; ') +
    (pin ? ' &nbsp;<button class="btn btn-primary btn-sm" id="bookInspected" type="button">Book this slot</button>' : '');
  const btn = $('#bookInspected');
  if(btn) btn.addEventListener('click', () => bookSlot(slot));
}
function renderSuggestions(slots){
  const top = [...slots].sort((a,b)=>b.score-a.score || a.start-b.start).slice(0,5);
  $('#suggestions').innerHTML = top.map((slot,i) => {
    const { locals, text } = slotExplanation(slot);
    return `<li class="suggestion ${i===0?'top':''}">
      <div class="sug-top"><span class="sug-when">${i===0?'<span class="sug-badge">Best time</span>':''}${dayLabel(slot.start)} ${dateLabel(slot.start)} · ${utcTime(slot.start)} UTC</span>
      <span class="score-pill">${slot.score}/100</span></div>
      <p class="sug-why">${text}. Your time (${userTzLabel()}): ${fmtLocal(slot.start, userTimezone())}.</p>
      <div class="sug-locals">${locals.map(l =>
        `<span class="chip ${l.pain>=1.6?'pain':l.pain<0.4?'ok':''}">${l.label}</span>`).join('')}</div>
      <button class="btn ${i===0?'btn-primary':'btn-secondary'} btn-sm" type="button" data-book="${slot.start.getTime()}">Book + create room</button>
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
  toast(`Booked ${dayLabel(slot.start)} ${utcTime(slot.start)} UTC · room ${meeting.roomId}` +
    (prefs().reminders ? ' · reminder set' : ''));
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
  const fri = new Date(mon.getTime()+4*86400000);
  const wl = $('#weekLabel'); if(wl) wl.textContent = `${dateLabel(mon)} – ${dateLabel(fri)} · UTC`;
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
        html += `<div class="meeting" data-meeting="${esc(m.id)}" tabindex="0" role="button"
          title="Join ${esc(m.title)} (${esc(m.roomId)})" style="top:${Math.max(0,top)}px;height:${height}px">
          <strong>${esc(m.title)}</strong><span>${utcTime(s)}–${utcTime(e)} UTC · ${esc(m.roomId)}</span></div>`;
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
      const startMin = posToTime(e.clientY);
      // Initialise top/bottom at pointerdown: a plain click with no
      // pointermove used to leave them undefined, producing a NaN
      // start/end and a meeting form that booked an Invalid Date.
      drag = { startMin, el: document.createElement('div'), top: startMin, bottom: startMin + 30 };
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
const joinDemoRoom = () => {
  joinRoom('sync-demo', 'Demo room');
  document.getElementById('room').scrollIntoView({behavior:'smooth'});
};
$('#quickJoinBtn').addEventListener('click', joinDemoRoom);
$('#navJoinBtn').addEventListener('click', joinDemoRoom);
$('#heroBookBtn').addEventListener('click', () => { if(state.bestSlot) bookSlot(state.bestSlot); });

/* ---------- simulated video room ---------- */
const CHAT_LINES = [
  ['maya','Pushed the new onboarding flow — can we review the empty states?'],
  ['liam','Signaling held up at 200 concurrent rooms in the load test'],
  ['sofia','The fairness score is such a nice touch for the Berlin–Sydney overlap.'],
  ['arjun','Redis adapter is live in staging, rooms survive instance restarts now.'],
  ['zoe','Joining from Sydney — this slot is actually humane, thank you'],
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
  $('#roomTitle').textContent = title;
  $('#roomMeta').innerHTML =
    `In room <strong>${esc(code)}</strong> · simulated participants · ` +
    `<button class="btn btn-secondary btn-sm" id="copyCode" type="button">Copy room code</button>`;
  $('#copyCode').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code); toast('Room code copied: '+code); }
    catch { toast('Room code: '+code); }
  });
  renderStage(); renderParticipants();
  $('#chatLog').innerHTML='';
  addChat('system', `You joined ${code}. Participants are simulated for the demo.`);
  setTimeout(()=>addChat('maya','Hey! Glad the scheduler found us a sane hour.'), 700);
  startRoomSimulation();
  toast('Joined room '+code);
}
function leaveRoom(){
  if(!state.room){ toast('You are not in a room yet.'); return; }
  clearRoomTimers();
  state.room=null; state.recording=false; $('#recTimer').hidden=true;
  $('#roomTitle').textContent='MeetSync room';
  $('#roomMeta').textContent='You left the room. Join again any time — the simulated team will be here.';
  $('#captions').textContent='';
  renderStage(); renderParticipants();
  toast('Left the room');
}
$('#leaveBtn').addEventListener('click', leaveRoom);
function renderStage(){
  const stage=$('#stage');
  if(!state.room){
    stage.innerHTML=`<div class="stage-empty"><svg><use href="#i-video"/></svg>
      <strong>No active room</strong>Book a time, drag on the calendar, or join with a room code.</div>`;
    return;
  }
  const people = TEAM.filter(m => m.id==='you' || state.selected.has(m.id));
  let html='';
  if(state.sharing){
    html += `<div class="tile share-tile"><div class="share-slide">
      <h4>Q3 launch plan</h4><ul>
      <li>Smart scheduler ships with fairness scoring</li>
      <li>Signaling scales via Redis adapter + SFU</li>
      <li>Live demo on GitHub Pages, backend on Render</li></ul>
      <p class="muted">Shared by You · simulated screen</p></div>
      <span class="tile-name">Your screen</span></div>`;
  }
  html += people.map(m => {
    const isYou = m.id==='you';
    const camOff = isYou && state.camOff;
    return `<div class="tile" data-tile="${m.id}">
      <span class="levels" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span>
      ${avatarHtml(m)}
      ${isYou && state.hand ? '<span class="hand-badge"><svg><use href="#i-hand"/></svg></span>' : ''}
      <span class="tile-name">${isYou && state.muted ? '<svg><use href="#i-mic-off"/></svg>' : ''}${m.name} · ${m.city}${camOff ? ' · camera off' : ''}</span>
    </div>`;
  }).join('');
  stage.innerHTML=html;
}
function renderParticipants(){
  const people = state.room ? TEAM.filter(m => m.id==='you' || state.selected.has(m.id)) : [];
  $('#participantList').innerHTML = people.length
    ? people.map(m=>`<li>${avatarHtml(m)}<span class="who"><strong>${m.name}</strong><span class="where">${m.role}</span></span><span class="local-time">${fmtLocal(new Date(),m.tz)}</span></li>`).join('')
    : '<li class="hint">No one here yet</li>';
  const pc=$('#peopleCount'); if(pc) pc.textContent = people.length ? `(${people.length})` : '';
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
    ['Totally agree.','Can you drop that in the doc?','That works for '+replier.city+'.','+1, shipping it.'][Math.floor(Math.random()*4)]);
  }, 900+Math.random()*900);
});
function syncControlStates(){
  $('#micBtn').setAttribute('aria-pressed', String(state.muted));
  $('#micBtn').setAttribute('aria-label', state.muted ? 'Unmute microphone' : 'Mute microphone');
  $('#micLabel').textContent = state.muted ? 'Unmute' : 'Mute';
  $('#camLabel').textContent = state.camOff ? 'Camera on' : 'Camera';
  $('#camBtn').setAttribute('aria-pressed', String(state.camOff));
  $('#shareBtn').setAttribute('aria-pressed', String(state.sharing));
  $('#handBtn').setAttribute('aria-pressed', String(state.hand));
  $('#recBtn').setAttribute('aria-pressed', String(state.recording));
}
function needRoom(){ if(!state.room){ toast('Join a room first.'); return true; } return false; }
$('#micBtn').addEventListener('click', ()=>{ if(needRoom())return; state.muted=!state.muted; syncControlStates(); renderStage(); });
$('#camBtn').addEventListener('click', ()=>{ if(needRoom())return; state.camOff=!state.camOff; syncControlStates(); renderStage(); });
$('#shareBtn').addEventListener('click', ()=>{ if(needRoom())return; state.sharing=!state.sharing; syncControlStates(); renderStage();
  if(state.sharing) addChat('liam','Seeing your screen clearly.'); });
$('#handBtn').addEventListener('click', ()=>{ if(needRoom())return; state.hand=!state.hand; syncControlStates(); renderStage(); });
$('#reactBtn').addEventListener('click', ()=>{
  if(needRoom())return;
  for(let i=0;i<14;i++){
    const s=document.createElement('span'); s.className='reaction';
    s.innerHTML='<svg viewBox="0 0 24 24"><path d="M12 21s-7.5-4.7-10-9C.4 8.9 2.3 5 5.7 5c2 0 3.4 1.1 4.3 2.4h4C15 6.1 16.4 5 18.4 5c3.4 0 5.3 3.9 3.6 7-2.4 4.3-10 9-10 9z" transform="scale(.92)"/></svg>';
    s.style.color=['#ea4335','#f9ab00','#1e8e3e','#1a73e8'][i%4];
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
/* ---------- call-quality outlook (mirrors signaling QualityPredictor) ---------- */
/* The simulated path emits one loss/jitter sample per second. The
   outlook fits a least-squares trend to the last 12 samples and
   projects 60 s ahead — the same model as the SFU predictor — so
   "Simulate congestion" shows the warning landing while the call
   still sounds fine. */
const netSim = { congested:false, cticks:0, tick:0, loss:0.01, jitter:24, samples:[] };
const mosOf = (loss,jitter) => Math.round(Math.min(4.5, Math.max(1, 4.4 - 18*loss - 0.01*Math.max(0, jitter-25)))*100)/100;
function predictOutlookJs(samples, horizonMs=60000){
  const lastS=samples[samples.length-1];
  if(!lastS || samples.length<3)
    return { outlook:'insufficient-data', currentMos: lastS?mosOf(lastS.loss,lastS.jitter):4.5, predictedMos: lastS?mosOf(lastS.loss,lastS.jitter):4.5 };
  const used=samples.slice(-12), t0=used[0].at;
  const xs=used.map(s=>(s.at-t0)/60000);
  const fit=ys=>{ const n=xs.length, mx=xs.reduce((a,b)=>a+b,0)/n, my=ys.reduce((a,b)=>a+b,0)/n;
    let num=0, den=0; for(let i=0;i<n;i++){ num+=(xs[i]-mx)*(ys[i]-my); den+=(xs[i]-mx)**2; }
    const s=den>0?num/den:0; return t=> my + s*(t-mx); };
  const projAt=(used[used.length-1].at - t0 + horizonMs)/60000;
  const pLoss=Math.max(0, fit(used.map(s=>s.loss))(projAt));
  const pJit=Math.max(0, fit(used.map(s=>s.jitter))(projAt));
  const currentMos=mosOf(lastS.loss, lastS.jitter), predictedMos=mosOf(pLoss, pJit);
  const drop=currentMos-predictedMos;
  const outlook = predictedMos<3.5 && drop>=0.15 ? 'degrading' : (drop>=0.1 || (predictedMos<3.8 && drop>0)) ? 'watch' : 'stable';
  return { outlook, currentMos, predictedMos };
}
function tickNetSim(){
  netSim.tick++;
  if(netSim.congested) netSim.cticks++;
  const target = netSim.congested
    ? { loss: Math.min(0.09, 0.012 + netSim.cticks*0.0035), jitter: Math.min(95, 24 + netSim.cticks*3.2) }
    : { loss: 0.01, jitter: 24 };
  const ease = netSim.congested ? 0.55 : 0.18;
  netSim.loss = Math.max(0.002, netSim.loss + (target.loss-netSim.loss)*ease + (Math.random()-0.5)*0.0015);
  netSim.jitter = Math.max(12, netSim.jitter + (target.jitter-netSim.jitter)*ease + (Math.random()-0.5)*1.6);
  netSim.samples.push({ at: netSim.tick*1000, loss: netSim.loss, jitter: netSim.jitter });
  if(netSim.samples.length>30) netSim.samples.shift();
  const p=predictOutlookJs(netSim.samples);
  const [bars,label] = p.currentMos>=4 ? [4,'Excellent'] : p.currentMos>=3.6 ? [3,'Good'] : p.currentMos>=3.0 ? [2,'Fair'] : [1,'Poor'];
  $$('#netMeter .net-bars i').forEach((bar,i)=>bar.classList.toggle('on', i<bars));
  $('#netLabel').textContent=label;
  const pill=$('#qualityOutlook');
  const names={ stable:'Stable', watch:'Watch', degrading:'Degrading', 'insufficient-data':'Warming up' };
  pill.textContent=`Outlook: ${names[p.outlook]}`;
  pill.className=`outlook outlook-${p.outlook}`;
  pill.title = p.outlook==='insufficient-data'
    ? 'Collecting quality samples…'
    : `Now MOS ${p.currentMos.toFixed(2)} · projected in 60s: ${p.predictedMos.toFixed(2)} · loss ${(netSim.loss*100).toFixed(1)}%, jitter ${Math.round(netSim.jitter)} ms (trend projection, not a guarantee)`;
}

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
    $('#captions').textContent = prefs().captions ? CAPTIONS[capIdx++ % CAPTIONS.length] : ''; capIdx++;
  };
  rotateSpeaker();
  roomTimers.push(setInterval(rotateSpeaker, 3400));
  roomTimers.push(setInterval(()=>{
    if(!state.room) return;
    const [who,text]=CHAT_LINES[chatIdx++ % CHAT_LINES.length];
    if(state.selected.has(who)) addChat(who,text);
  }, 9000));
  roomTimers.push(setInterval(()=>{
    tickNetSim();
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
      return `<div class="bar-row"><span>${m.city}</span>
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
  renderTalkTime();
}

/* ---------- talk-time analytics (mirrors ai-service TalkTimeAnalytics) ---------- */
/* Sample transcript from a simulated design review. Sofia starts 2s
   before the host finishes (an interruption); Arjun holds one
   135-second turn (a monologue at the 2-minute threshold). */
const SAMPLE_TALK = [
  { name:'Maya Chen',  start:0,      end:45000 },
  { name:'Liam Osei',  start:45000,  end:75000 },
  { name:'You (Host)', start:75000,  end:90000 },
  { name:'Sofia Rossi',start:88000,  end:120000 },
  { name:'Arjun Nair', start:120000, end:255000 },
  { name:'Zoe Walker', start:255000, end:285000 },
  { name:'Maya Chen',  start:285000, end:330000 },
];
function analyzeTalkJs(segments, monologueMs=120000, graceMs=250){
  const byName=new Map();
  const statsFor=name=>{ if(!byName.has(name)) byName.set(name,{name,talkMs:0,turns:0,made:0,suffered:0,longest:0,monologues:0}); return byName.get(name); };
  const ordered=[...segments].sort((a,b)=>a.start-b.start||b.end-a.end);
  let floor=null, interruptions=0;
  for(const seg of ordered){
    const s=statsFor(seg.name), dur=Math.max(0,seg.end-seg.start);
    s.talkMs+=dur; s.turns++; s.longest=Math.max(s.longest,dur);
    if(dur>=monologueMs) s.monologues++;
    if(floor && floor.name!==seg.name && seg.start>=floor.start && seg.start<floor.end-graceMs){
      s.made++; statsFor(floor.name).suffered++; interruptions++;
    }
    if(!floor || seg.end>floor.end) floor=seg;
  }
  const speakers=[...byName.values()].sort((a,b)=>b.talkMs-a.talkMs);
  const total=speakers.reduce((a,s)=>a+s.talkMs,0)||1;
  speakers.forEach(s=>s.pct=Math.round(s.talkMs/total*1000)/10);
  let balance=0;
  if(speakers.length>1){ let h=0; for(const s of speakers){ const p=s.talkMs/total; if(p>0) h-=p*Math.log2(p); }
    balance=Math.round(h/Math.log2(speakers.length)*1000)/10; }
  const verdict = balance>=75?'balanced':balance>=45?'uneven':'dominated';
  return { speakers, balance, verdict, interruptions,
    monologues: speakers.filter(s=>s.monologues>0).map(s=>s.name) };
}
function renderTalkTime(){
  const el=$('#talkChart'); if(!el) return;
  const r=analyzeTalkJs(SAMPLE_TALK);
  el.innerHTML=r.speakers.map(s=>
    `<div class="bar-row talk-row"><span>${s.name}</span>
      <span class="bar-track"><span class="bar-fill ${s.monologues?'hot':''}" style="display:block;width:${Math.max(3,s.pct)}%"></span></span>
      <strong>${s.pct}%</strong>
      <span class="talk-meta">${s.turns} turns${s.made?` · ${s.made} interruption${s.made>1?'s':''}`:''}${s.monologues?' · monologue':''}</span></div>`).join('');
  $('#talkHealth').textContent =
    `Balance score ${r.balance}/100 (${r.verdict}) · ${r.interruptions} interruption${r.interruptions===1?'':'s'} · ` +
    (r.monologues.length?`monologue: ${r.monologues.join(', ')}`:'no monologues');
}

/* ---------- meeting cost estimator (mirrors ai-service MeetingCost) ---------- */
const COST_DEFAULT_RATES = { you:150, maya:110, liam:125, sofia:140, arjun:125, zoe:115 }; // $/h, editable
const usd = cents => { const v=Math.round(cents); const d=Math.floor(v/100), r=v%100;
  return `$${String(d).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${String(r).padStart(2, '0')}`; };
function renderCost(){
  const wrap=$('#costPeople'); if(!wrap) return;
  if(!wrap.children.length){
    wrap.innerHTML = TEAM.map(m=>
      `<div class="cost-person">
        <label class="cost-who"><input type="checkbox" id="costOn-${m.id}" checked /> ${avatarHtml(m)}<span>${m.name}</span></label>
        <label class="cost-rate">$<input type="number" id="costRate-${m.id}" min="0" max="2000" step="5" value="${COST_DEFAULT_RATES[m.id]}" aria-label="Loaded hourly rate for ${m.name}" />/h</label>
      </div>`).join('');
    wrap.addEventListener('input', renderCost);
    ['costDuration','costPerWeek','costWeeks'].forEach(id=>$('#'+id).addEventListener('input', renderCost));
  }
  const dur=+$('#costDuration').value || 0;
  const perWeek=Math.max(0, +$('#costPerWeek').value || 0);
  const weeks=Math.max(1, +$('#costWeeks').value || 1);
  const occurrences=perWeek*weeks;
  let totalCents=0; const parts=[];
  for(const m of TEAM){
    if(!$(`#costOn-${m.id}`).checked) continue;
    const rate=Math.max(0, +$(`#costRate-${m.id}`).value || 0);
    const cents=Math.round(rate*100*dur/60); // per-person rounding, then summed — matches the service
    totalCents+=cents;
    parts.push(`${m.name.split(' ')[0]} ${usd(cents)}`);
  }
  $('#costResult').innerHTML =
    `${usd(totalCents)} <span>per meeting</span>` +
    (occurrences>0 ? ` · ${usd(totalCents*occurrences)} <span>per series (${occurrences} meetings)</span>` : '');
  $('#costBreakdown').textContent = parts.length ? `Per person, per meeting: ${parts.join(' · ')}` : 'No participants selected.';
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
  renderActionItems();
  renderCost();
  renderParticipants();
}

/* ---------- action-item tracking (mirrors ai-service ActionItemTracker) ---------- */
/* Sample commitments from the sample meeting. Dates are generated
   relative to today so the aging buckets are always live; day
   differences are calendar-day differences on ISO dates, which is
   what keeps them exact across DST transitions. */
const isoDay = offset => { const d=new Date(); d.setUTCDate(d.getUTCDate()+offset); return d.toISOString().slice(0,10); };
const calDays = (fromISO, toISO) => Math.round((Date.parse(`${toISO}T00:00:00Z`)-Date.parse(`${fromISO}T00:00:00Z`))/86400000);
let actionItems = [
  { id:'ai1', task:'Send the revised forecast to Finance', owner:'Maya Chen',  due:isoDay(-4), created:isoDay(-11), done:false },
  { id:'ai2', task:'Circulate the launch notes',           owner:'Liam Osei',  due:isoDay(-1), created:isoDay(-6),  done:false },
  { id:'ai3', task:'Verify the staging deployment',       owner:'You (Host)', due:isoDay(0),  created:isoDay(-3),  done:false },
  { id:'ai4', task:'Draft the onboarding checklist',       owner:'Sofia Rossi',due:isoDay(3),  created:isoDay(-2),  done:false },
  { id:'ai5', task:'Book the customer interview panel',    owner:'Arjun Nair', due:isoDay(9),  created:isoDay(-1),  done:false },
  { id:'ai6', task:'Update the pricing page copy',         owner:'Zoe Walker', due:null,       created:isoDay(-5),  done:false },
  { id:'ai7', task:'Renew the analytics contract',         owner:'Maya Chen',  due:isoDay(-9), created:isoDay(-16), done:true },
];
function aiAnnotate(it, today){
  const age=Math.max(0, calDays(it.created, today));
  const until = it.due ? calDays(today, it.due) : null;
  const bucket = it.done ? 'done' : until===null ? 'unscheduled' : until<0 ? 'overdue' : until===0 ? 'due-today' : until<=7 ? 'due-this-week' : 'later';
  return { ...it, age, until, bucket };
}
function aiChip(a){
  if(a.done) return '<span class="ai-chip">Done</span>';
  if(a.until===null) return '<span class="ai-chip">No due date</span>';
  if(a.until<0) return `<span class="ai-chip overdue">Overdue ${-a.until}d</span>`;
  if(a.until===0) return '<span class="ai-chip today">Due today</span>';
  if(a.until<=7) return `<span class="ai-chip">Due in ${a.until}d</span>`;
  return `<span class="ai-chip">Due ${a.due}</span>`;
}
function renderActionItems(){
  const list=$('#aiList'); if(!list) return;
  const today=isoDay(0);
  const all=actionItems.map(it=>aiAnnotate(it, today));
  const open=all.filter(a=>!a.done), done=all.filter(a=>a.done);
  const overdue=open.filter(a=>a.bucket==='overdue');
  const oldest=open.reduce((m,a)=>Math.max(m,a.age),0);
  $('#aiSummary').textContent =
    `${open.length} open · ${overdue.length} overdue · oldest open item ${oldest} day${oldest===1?'':'s'} old · ${done.length} completed`;
  const filter=$('#aiFilter');
  if(!filter.options.length){
    filter.innerHTML = '<option value="all">Everyone&rsquo;s open items</option><option value="overdue">Overdue only</option>' +
      [...new Set(actionItems.map(i=>i.owner))].map(o=>`<option value="owner:${o}">${o}</option>`).join('') +
      '<option value="done">Completed</option>';
    filter.addEventListener('change', renderActionItems);
  }
  const mode=filter.value;
  let rows;
  if(mode==='done') rows=done;
  else if(mode==='overdue') rows=overdue;
  else if(mode.startsWith('owner:')) rows=open.filter(a=>a.owner===mode.slice(6));
  else rows=open;
  const groups=new Map();
  for(const a of rows){ if(!groups.has(a.owner)) groups.set(a.owner, []); groups.get(a.owner).push(a); }
  const ordered=[...groups.entries()].map(([owner,items])=>({
    owner, items: items.sort((x,y)=>(x.until??Infinity)-(y.until??Infinity) || y.age-x.age),
    overdueCount: items.filter(i=>i.bucket==='overdue').length,
  })).sort((a,b)=>b.overdueCount-a.overdueCount || b.items.length-a.items.length);
  list.innerHTML = ordered.length ? ordered.map(g=>
    `<div class="ai-group"><h4>${g.owner} <span>· ${g.items.length} ${mode==='done'?'completed':'open'}${g.overdueCount?` · ${g.overdueCount} overdue`:''}</span></h4>` +
    g.items.map(a=>
      `<label class="ai-row ${a.done?'done':''}">
        <input type="checkbox" data-ai="${a.id}" ${a.done?'checked':''} />
        <span class="ai-task">${a.task}</span>
        ${aiChip(a)}
        <span class="ai-age">open ${a.age}d</span>
      </label>`).join('') + '</div>').join('')
    : '<p class="hint">Nothing here — everything in this view is done.</p>';
}
$('#congestionBtn').addEventListener('click', ()=>{
  netSim.congested=!netSim.congested;
  if(netSim.congested) netSim.cticks=0;
  const btn=$('#congestionBtn');
  btn.setAttribute('aria-pressed', String(netSim.congested));
  btn.textContent = netSim.congested ? 'Stop congestion sim' : 'Simulate congestion';
  if(!state.room) toast('Join the demo room to watch the quality outlook react.');
});
$('#aiList').addEventListener('change', e=>{
  const box=e.target.closest('input[data-ai]'); if(!box) return;
  const it=actionItems.find(i=>i.id===box.dataset.ai);
  if(it){ it.done=box.checked; renderActionItems(); }
});
$('#durationSel').addEventListener('change', e=>{ state.duration=+e.target.value; renderAll(); });
$('#prefSel').addEventListener('change', e=>{ state.pref=e.target.value; renderAll(); });
$('#bufferChk').addEventListener('change', e=>{ state.buffer=e.target.checked; renderAll(); });
seedMeetings();
renderAll();
renderStage();
setInterval(tickClocks, 1000);
setInterval(()=>{ if(state.room) renderParticipants(); }, 30000);

/* ---------- hero product frame ---------- */
function renderHero(best){
  state.bestSlot = best;
  const members = selectedMembers();
  $('#heroBestWhen').textContent =
    `Best time: ${dayLabel(best.start)} ${dateLabel(best.start)}, ${utcTime(best.start)} UTC · your time ${fmtLocal(best.start, userTimezone())}`;
  $('#heroBestScore').textContent = best.score + ' / 100';
  $('#heroBestWhy').textContent = slotExplanation(best).text + '.';
  $('#heroTeam').innerHTML = members.map((m,i)=>{
    const pain = best.pains[i];
    const verdict = pain < 0.4 ? ['good','Working hours'] : pain < 1.6 ? ['ok','Shoulder time'] : ['bad','Outside hours'];
    return `<div class="hero-person">${avatarHtml(m)}
      <span class="who"><strong>${m.name}</strong><span class="where">${m.role}</span></span>
      <span class="local-time">${fmtLocal(best.start, m.tz)}</span>
      <span class="verdict ${verdict[0]}">${verdict[1]}</span></div>`;
  }).join('');
}

/* ---------- account system (localStorage demo) ---------- */
const ACCT_KEY='meetsync-demo-accounts', SESSION_KEY='meetsync-demo-session';
const AVATAR_COLORS=['#6D28D9','#7d5ba6','#2e7d6b','#b25e09','#3f7d3a','#a63d63','#5f6368','#1d1d1f'];
const TIMEZONES=['America/New_York','America/Chicago','America/Denver','America/Los_Angeles',
  'America/Toronto','America/Sao_Paulo','Europe/London','Europe/Berlin','Europe/Paris',
  'Africa/Lagos','Asia/Dubai','Asia/Kolkata','Asia/Singapore','Asia/Tokyo','Australia/Sydney','Pacific/Auckland','UTC'];
const defaultPrefs = () => ({ duration:30, mode:'balanced', buffer:false,
  reminders:true, emailNotif:false, captions:true });
function loadAccounts(){
  try { return JSON.parse(localStorage.getItem(ACCT_KEY) || '[]'); } catch { return []; }
}
function saveAccounts(list){ try{ localStorage.setItem(ACCT_KEY, JSON.stringify(list)); }catch{} }
function ensureDemoAccount(){
  const list = loadAccounts();
  if(!list.some(a=>a.email==='demo@meetsync.app')){
    list.push({ name:'Demo User', email:'demo@meetsync.app', password:'meetsync-demo',
      color:'#6D28D9', timezone:Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York',
      prefs:defaultPrefs() });
    saveAccounts(list);
  }
}
var currentUser = null;
function prefs(){ return currentUser ? { ...defaultPrefs(), ...currentUser.prefs } : defaultPrefs(); }
function userTimezone(){
  return currentUser?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
function userTzLabel(){ return userTimezone().replace(/_/g,' '); }
function initialsOf(name){
  return name.trim().split(/\s+/).slice(0,2).map(w=>w[0].toUpperCase()).join('') || 'U';
}
function setSession(email, remember){
  try{
    (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, email);
    (remember ? sessionStorage : localStorage).removeItem(SESSION_KEY);
  }catch{}
}
function clearSession(){
  try{ localStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(SESSION_KEY); }catch{}
}
function restoreSession(){
  let email=null;
  try{ email = localStorage.getItem(SESSION_KEY) || sessionStorage.getItem(SESSION_KEY); }catch{}
  if(email){
    const acct = loadAccounts().find(a=>a.email===email);
    if(acct) signInAs(acct, false);
  }
}
function applyPrefsToScheduler(){
  const p = prefs();
  state.duration = p.duration; state.pref = p.mode; state.buffer = p.buffer;
  $('#durationSel').value = String(p.duration);
  $('#prefSel').value = p.mode;
  $('#bufferChk').checked = p.buffer;
}
function signInAs(acct, announce=true){
  currentUser = acct;
  $('#signInBtn').hidden = true;
  $('#avatarWrap').hidden = false;
  const btn = $('#avatarBtn');
  btn.textContent = initialsOf(acct.name);
  btn.style.background = acct.color || '#6D28D9';
  $('#menuName').textContent = acct.name;
  $('#menuEmail').textContent = acct.email;
  $('#profile').hidden = false;
  // Reflect identity in the team list host row.
  TEAM[0].name = acct.name + ' (Host)';
  TEAM[0].initials = initialsOf(acct.name);
  TEAM[0].avatar = acct.color || '#6D28D9';
  TEAM[0].tz = acct.timezone || TEAM[0].tz;
  TEAM[0].role = 'Host · ' + userTzLabel().split('/').pop();
  applyPrefsToScheduler();
  renderProfile();
  renderAll();
  if(announce) toast('Welcome back, ' + acct.name.split(' ')[0]);
}
function signOut(){
  currentUser = null;
  clearSession();
  $('#signInBtn').hidden = false;
  $('#avatarWrap').hidden = true;
  $('#avatarMenu').hidden = true;
  $('#profile').hidden = true;
  TEAM[0].name='You (Host)'; TEAM[0].initials='YO'; TEAM[0].avatar='#6D28D9';
  TEAM[0].tz='America/New_York'; TEAM[0].role='Product · New York'; TEAM[0].city='NYC';
  applyPrefsToScheduler();
  renderAll();
  toast('Signed out');
}
function updateAccount(mutator){
  const list = loadAccounts();
  const idx = list.findIndex(a=>a.email===currentUser.email);
  if(idx<0) return;
  mutator(list[idx]);
  saveAccounts(list);
  currentUser = list[idx];
}

/* auth dialog */
function showAuthView(which){
  ['Signin','Signup','Forgot'].forEach(v=>{
    $('#authView'+v).hidden = v.toLowerCase() !== which;
  });
}
function openAuth(view='signin'){
  showAuthView(view);
  const d=$('#authDialog');
  if(!d.open) d.showModal();
}
$('#signInBtn').addEventListener('click', ()=>openAuth('signin'));
$('#authClose').addEventListener('click', ()=>$('#authDialog').close());
$('#gotoSignup').addEventListener('click', ()=>showAuthView('signup'));
$('#gotoSignin').addEventListener('click', ()=>showAuthView('signin'));
$('#gotoForgot').addEventListener('click', ()=>showAuthView('forgot'));
$('#backToSignin').addEventListener('click', ()=>showAuthView('signin'));
$('#fillDemo').addEventListener('click', ()=>{
  $('#siEmail').value='demo@meetsync.app'; $('#siPassword').value='meetsync-demo';
  $('#signinError').textContent='';
});
$$('.show-pass').forEach(btn=>btn.addEventListener('click', ()=>{
  const input=document.getElementById(btn.dataset.show);
  const show = input.type==='password';
  input.type = show ? 'text' : 'password';
  btn.textContent = show ? 'Hide' : 'Show';
}));
const validEmail = e => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
$('#signinForm').addEventListener('submit', e=>{
  e.preventDefault();
  const email=$('#siEmail').value.trim().toLowerCase(), pass=$('#siPassword').value;
  const err=$('#signinError');
  if(!validEmail(email)){ err.textContent='Enter a valid email address.'; return; }
  if(!pass){ err.textContent='Enter your password.'; return; }
  const acct=loadAccounts().find(a=>a.email===email);
  if(!acct || acct.password!==pass){
    err.textContent='No account matches that email and password. Try the demo account below, or create an account.';
    return;
  }
  err.textContent='';
  setSession(email, $('#siRemember').checked);
  $('#authDialog').close();
  signInAs(acct);
});
$('#signupForm').addEventListener('submit', e=>{
  e.preventDefault();
  const name=$('#suName').value.trim(), email=$('#suEmail').value.trim().toLowerCase(),
        pass=$('#suPassword').value, tz=$('#suTimezone').value;
  const err=$('#signupError');
  if(name.length<2){ err.textContent='Enter your name.'; return; }
  if(!validEmail(email)){ err.textContent='Enter a valid email address.'; return; }
  if(pass.length<8){ err.textContent='Password must be at least 8 characters.'; return; }
  const list=loadAccounts();
  if(list.some(a=>a.email===email)){ err.textContent='An account with that email already exists. Sign in instead.'; return; }
  const acct={ name, email, password:pass, color:'#6D28D9', timezone:tz, prefs:defaultPrefs() };
  list.push(acct); saveAccounts(list);
  err.textContent='';
  setSession(email, true);
  $('#authDialog').close();
  signInAs(acct, false);
  toast('Account created. Welcome, ' + name.split(' ')[0]);
  document.getElementById('profile').scrollIntoView({behavior:'smooth'});
});
$('#forgotForm').addEventListener('submit', e=>{
  e.preventDefault();
  const email=$('#fpEmail').value.trim().toLowerCase();
  const err=$('#forgotError'), ok=$('#forgotSuccess');
  ok.textContent='';
  if(!validEmail(email)){ err.textContent='Enter a valid email address.'; return; }
  const list=loadAccounts();
  const acct=list.find(a=>a.email===email);
  if(!acct){ err.textContent='No demo account uses that email.'; return; }
  err.textContent='';
  acct.password='reset-' + Math.random().toString(36).slice(2,8);
  saveAccounts(list);
  ok.textContent=`Reset link simulated. Your temporary password is ${acct.password} — sign in with it.`;
});

/* avatar menu */
$('#avatarBtn').addEventListener('click', ()=>{
  const menu=$('#avatarMenu');
  menu.hidden=!menu.hidden;
  $('#avatarBtn').setAttribute('aria-expanded', String(!menu.hidden));
});
document.addEventListener('click', e=>{
  if(!e.target.closest('#avatarWrap')) $('#avatarMenu').hidden=true;
});
$$('#avatarMenu a').forEach(a=>a.addEventListener('click', ()=>{ $('#avatarMenu').hidden=true; }));
$('#signOutBtn').addEventListener('click', signOut);
$('#signOutBtn2').addEventListener('click', signOut);

/* profile */
function fillTimezoneSelect(sel, value){
  const zones=[...new Set([value, Intl.DateTimeFormat().resolvedOptions().timeZone, ...TIMEZONES].filter(Boolean))];
  sel.innerHTML=zones.map(z=>`<option value="${z}">${z.replace(/_/g,' ')}</option>`).join('');
  sel.value=value;
}
function renderProfile(){
  if(!currentUser) return;
  $('#profileAvatar').textContent=initialsOf(currentUser.name);
  $('#profileAvatar').style.background=currentUser.color||'#6D28D9';
  $('#profileNameLabel').textContent=currentUser.name;
  $('#profileEmailLabel').textContent=currentUser.email;
  $('#pfName').value=currentUser.name;
  $('#pfEmail').value=currentUser.email;
  fillTimezoneSelect($('#pfTimezone'), currentUser.timezone);
  $('#pfColors').innerHTML=AVATAR_COLORS.map(c=>
    `<button type="button" class="swatch" role="radio" data-color="${c}" style="background:${c}"
      aria-checked="${c===currentUser.color}" aria-label="Avatar color ${c}"></button>`).join('');
  $$('#pfColors .swatch').forEach(sw=>sw.addEventListener('click', ()=>{
    $$('#pfColors .swatch').forEach(x=>x.setAttribute('aria-checked','false'));
    sw.setAttribute('aria-checked','true');
    $('#profileAvatar').style.background=sw.dataset.color;
  }));
  const p=prefs();
  $('#prefDuration').value=String(p.duration);
  $('#prefMode').value=p.mode;
  $('#prefBuffer').checked=p.buffer;
  $('#prefReminders').checked=p.reminders;
  $('#prefEmailNotif').checked=p.emailNotif;
  $('#prefCaptions').checked=p.captions;
  renderMyMeetings();
}
function renderMyMeetings(){
  const list=[...state.meetings].sort((a,b)=>new Date(a.start)-new Date(b.start));
  $('#myMeetingsList').innerHTML = list.length ? list.map(m=>{
    const s=new Date(m.start);
    return `<li><span class="who"><strong>${esc(m.title)}</strong>
      <span>${dayLabel(s)} ${dateLabel(s)} · ${utcTime(s)} UTC · ${fmtLocal(s,userTimezone())} your time · ${esc(m.roomId)}</span></span>
      <button class="btn btn-secondary btn-sm" type="button" data-join="${esc(m.roomId)}" data-title="${esc(m.title)}">Join</button>
      <button class="btn btn-text btn-sm" type="button" data-cancel="${esc(m.id)}">Cancel</button></li>`;
  }).join('') : '<li class="hint">No meetings yet. Book one from the scheduler.</li>';
  $$('#myMeetingsList [data-join]').forEach(b=>b.addEventListener('click', ()=>{
    joinRoom(b.dataset.join, b.dataset.title);
    document.getElementById('room').scrollIntoView({behavior:'smooth'});
  }));
  $$('#myMeetingsList [data-cancel]').forEach(b=>b.addEventListener('click', ()=>{
    const m = state.meetings.find(x=>x.id===b.dataset.cancel);
    if(!m) return;
    state.meetings = state.meetings.filter(x=>x.id!==m.id);
    persist();
    if(state.room && state.room.code===m.roomId) leaveRoom();
    toast(`Cancelled "${m.title}"`);
    // renderCalendar is wrapped (bottom of file) to also refresh
    // this list when signed in; calling both here would recurse.
    renderCalendar(); renderAnalytics();
  }));
}
$('#profileForm').addEventListener('submit', e=>{
  e.preventDefault();
  const name=$('#pfName').value.trim(), email=$('#pfEmail').value.trim().toLowerCase(),
        tz=$('#pfTimezone').value;
  const color=$('#pfColors .swatch[aria-checked="true"]')?.dataset.color || currentUser.color;
  const msg=$('#profileMsg');
  if(name.length<2){ msg.textContent='Enter your name.'; return; }
  if(!validEmail(email)){ msg.textContent='Enter a valid email address.'; return; }
  if(loadAccounts().some(a=>a.email===email && a.email!==currentUser.email)){
    msg.textContent='Another account already uses that email.'; return;
  }
  const oldEmail=currentUser.email;
  updateAccount(a=>{ a.name=name; a.email=email; a.timezone=tz; a.color=color; });
  if(email!==oldEmail) setSession(email, true);
  msg.textContent='';
  signInAs(currentUser, false);
  toast('Profile saved. Scheduler now uses ' + tz.replace(/_/g,' ') + '.');
});
$('#prefsForm').addEventListener('submit', e=>{
  e.preventDefault();
  updateAccount(a=>{ a.prefs={
    duration:+$('#prefDuration').value, mode:$('#prefMode').value,
    buffer:$('#prefBuffer').checked, reminders:$('#prefReminders').checked,
    emailNotif:$('#prefEmailNotif').checked, captions:$('#prefCaptions').checked,
  };});
  applyPrefsToScheduler();
  renderAll();
  toast('Preferences saved and applied to the scheduler.');
});
$('#deleteAccountBtn').addEventListener('click', ()=>{
  if(!confirm('Delete your demo account? This removes it from this browser.')) return;
  saveAccounts(loadAccounts().filter(a=>a.email!==currentUser.email));
  signOut();
  toast('Account deleted');
});

/* room side tabs */
function showSideTab(which){
  const chat = which==='chat';
  $('#tabChat').classList.toggle('active', chat);
  $('#tabPeople').classList.toggle('active', !chat);
  $('#tabChat').setAttribute('aria-selected', String(chat));
  $('#tabPeople').setAttribute('aria-selected', String(!chat));
  $('#panelChat').hidden=!chat;
  $('#panelPeople').hidden=chat;
}
$('#tabChat').addEventListener('click', ()=>showSideTab('chat'));
$('#tabPeople').addEventListener('click', ()=>showSideTab('people'));

/* keep My meetings fresh after booking/creating */
const _renderCalendar = renderCalendar;
renderCalendar = function(){ _renderCalendar(); if(currentUser) renderMyMeetings(); };

/* init account */
ensureDemoAccount();
fillTimezoneSelect($('#suTimezone'), Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York');
restoreSession();
