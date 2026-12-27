const $ = (id) => document.getElementById(id);
const id = location.pathname.split('/').pop();
const LOCALE = { en: 'en-IN', hinglish: 'hi-IN', hi: 'hi-IN', ta: 'ta-IN' };
const QUICK = {
  en: ['Yes', 'Tomorrow evening', 'Day after tomorrow morning', 'STOP'],
  hinglish: ['Haan', 'Kal shaam', 'Parso subah', 'STOP'],
  hi: ['हाँ', 'कल शाम', 'परसों सुबह', 'STOP'],
  ta: ['ஆம்', 'நாளை மாலை', 'நாளை மறுநாள் காலை', 'STOP'],
};
let data = null;
let shown = -1;

async function api(path = '', body) {
  const res = await fetch(`/api/chat/${id}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json();
  if (!res.ok) throw new Error(out.error);
  return out;
}

async function load() {
  data = await api();
  $('title').textContent = `${data.brand} delivery`;
  $('sub').textContent = `AWB ${data.awb}`;
  $('call').hidden = data.call?.status !== 'ringing' && data.call?.status !== 'answered';
  if (data.messages.length === shown) return;
  shown = data.messages.length;
  $('messages').replaceChildren(...data.messages.map((m) => {
    const div = document.createElement('div');
    div.className = `msg ${m.from}`;
    div.textContent = m.text;
    return div;
  }));
  $('messages').scrollTop = $('messages').scrollHeight;
  $('quick').replaceChildren(...QUICK[data.lang].map((q) => {
    const b = document.createElement('button');
    b.textContent = q;
    b.onclick = () => send(q);
    return b;
  }));
}

async function send(text) {
  if (!text.trim()) return [];
  $('text').value = '';
  const { messages } = await api('/messages', { text });
  await load();
  return messages;
}

$('form').onsubmit = (e) => {
  e.preventDefault();
  send($('text').value).catch((err) => alert(err.message));
};

function speak(text) {
  $('said').textContent = text;
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text.replace(/\(AWB [^)]+\)/, ''));
  u.lang = LOCALE[data.lang];
  speechSynthesis.speak(u);
}

$('answer').onclick = async () => {
  await api('/call', { status: 'answered' });
  $('answer').hidden = true;
  $('speak').hidden = !(window.SpeechRecognition || window.webkitSpeechRecognition);
  $('decline').textContent = 'End call';
  speak(data.messages.filter((m) => m.from !== 'customer').at(-1).text);
};
$('speak').onclick = () => {
  speechSynthesis?.cancel();
  const rec = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
  rec.lang = LOCALE[data.lang];
  rec.onresult = async (e) => {
    const replies = await send(e.results[0][0].transcript);
    if (replies.length) speak(replies.map((r) => r.text).join(' '));
  };
  rec.onerror = () => ($('said').textContent = 'Could not hear you. Try again, or end the call and type.');
  rec.start();
};
$('decline').onclick = async () => {
  speechSynthesis?.cancel();
  await api('/call', { status: $('answer').hidden ? 'ended' : 'declined' });
  $('answer').hidden = false;
  $('speak').hidden = true;
  $('decline').textContent = 'Decline';
  load();
};

load().catch((e) => ($('messages').textContent = e.message));
setInterval(() => load().catch(() => {}), 3000);
