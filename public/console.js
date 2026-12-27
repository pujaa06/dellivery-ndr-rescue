// Ops console. All text from customers is inserted with textContent, never as HTML.
const $ = (id) => document.getElementById(id);
const REASON = {
  CUSTOMER_NOT_REACHABLE: 'Not reachable', ADDRESS_ISSUE: 'Address issue', CUSTOMER_REFUSED: 'Refused',
  FUTURE_DELIVERY_REQUESTED: 'Asked for later', COD_NOT_READY: 'Cash not ready',
};
const STATUS = {
  open: 'Open', resolved: 'Resolved', handoff: 'Needs desk', takeover: 'Desk handling',
  pending_write: 'Write pending', closed: 'Closed', opted_out: 'Opted out',
};
let selected = null;
let tab = 'chat';
let password = sessionStorage.getItem('opsPassword') || '';

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}
const time = (iso) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' });

function toast(text) {
  $('toast').textContent = text;
  $('toast').hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => ($('toast').hidden = true), 4000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch('/api/ops/' + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-ops-password': password },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    password = prompt('Console password') || '';
    sessionStorage.setItem('opsPassword', password);
  }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

async function loadKpis() {
  const m = await api('metrics');
  const cards = [
    ['Contacted', m.contacted, `${m.replied} replied`],
    ['Resolved', m.resolved, `${m.handoffs} need the desk`],
    ['Rescued', `${m.rescuedPct}%`, `${m.rescued} of ${m.contacted} contacted`],
    ['Rescued of replied', `${m.rescuedOfRepliedPct}%`, 'target above 70%'],
    ['Median time to resolve', m.medianResolveMinutes === null ? '-' : `${Math.round(m.medianResolveMinutes)} min`, 'target under 120 min'],
    ['Cost per rescue', m.costPerRescueInr === null ? '-' : `₹${m.costPerRescueInr}`, 'target under ₹10'],
    ['Opted out', m.optOuts, 'never messaged again'],
  ];
  $('kpis').replaceChildren(...cards.map(([label, value, note]) =>
    el('div', { className: 'kpi' }, el('span', { textContent: label }), el('strong', { textContent: value }), el('small', { textContent: note }))));
  const s = m.sync || {};
  $('sync').textContent = s.error ? `TMS sync failed: ${s.error}` : s.at ? `TMS synced ${time(s.at)} · ${s.openInTms} open NDRs · outreach capped at ${s.limit}` : 'Waiting for first TMS sync';
  return m;
}

async function loadList() {
  const params = new URLSearchParams();
  for (const k of ['q', 'status', 'reason', 'lang', 'brand']) if ($(k).value) params.set(k, $(k).value);
  const data = await api('conversations?' + params);
  if ($('brand').options.length !== data.brands.length + 1) {
    const current = $('brand').value;
    $('brand').replaceChildren(el('option', { value: '', textContent: 'All brands' }), ...data.brands.map((b) => el('option', { value: b, textContent: b })));
    $('brand').value = current;
  }
  $('empty').hidden = data.conversations.length > 0;
  $('rows').replaceChildren(...data.conversations.map((c) => {
    const row = el('tr', { className: c.id === selected ? 'sel' : '', tabIndex: 0 },
      el('td', { className: 'mono', textContent: c.awb }),
      el('td', { textContent: c.brand }),
      el('td', { textContent: REASON[c.reason] || c.reason }),
      el('td', { textContent: c.city }),
      el('td', { textContent: c.lang }),
      el('td', {}, el('span', { className: `status ${c.status}`, textContent: STATUS[c.status] })),
      el('td', { className: 'last', textContent: c.last }),
      el('td', { textContent: time(c.updatedAt) }));
    row.onclick = row.onkeydown = (e) => {
      if (e.type === 'keydown' && e.key !== 'Enter') return;
      selected = c.id;
      refresh();
    };
    return row;
  }));
}

async function act(action, body) {
  try {
    await api(`conversations/${selected}/${action}`, 'POST', body || {});
    await refresh();
  } catch (e) {
    toast(e.message);
  }
}

async function loadDetail() {
  if (!selected) return;
  const c = await api('conversations/' + selected);
  const typed = $('reply')?.value || '';
  const hadFocus = document.activeElement?.id === 'reply';
  const button = (label, fn, disabled) => el('button', { textContent: label, onclick: fn, disabled: !!disabled });
  const out = c.status === 'opted_out';
  const head = el('div', { className: 'dhead' },
    el('b', { className: 'mono', textContent: c.awb }), ' ',
    el('span', { className: `status ${c.status}`, textContent: STATUS[c.status] }),
    el('div', { className: 'muted', textContent: `${c.name} · ${c.phone} · ${c.brand} · ${c.city} · COD ₹${c.amount} · ${c.remark}` }),
    el('div', { className: 'actions' },
      c.status === 'takeover' ? button('Return to agent', () => act('release')) : button('Take over', () => act('takeover'), out),
      button('Send reminder', () => act('remind'), c.status !== 'open'),
      button('Place voice call', () => act('call'), out),
      button('Open customer chat', () => window.open('/chat/' + c.id, '_blank'))));
  const tabs = el('div', { className: 'tabs' }, ...[['chat', 'Conversation'], ['timeline', 'Timeline'], ['receipt', 'Decision receipt']].map(([id, label]) =>
    el('button', { className: tab === id ? 'on' : '', textContent: label, onclick: () => { tab = id; loadDetail(); } })));
  const body = el('div', { className: 'dbody' });
  if (tab === 'chat') {
    body.append(...c.messages.map((x) => el('div', { className: `msg ${x.from}` }, x.text, el('small', { textContent: `${x.from} · ${time(x.at)}` }))));
  } else if (tab === 'receipt') {
    const r = await api(`conversations/${selected}/receipt`);
    const copy = () => navigator.clipboard.writeText(r.text).then(() => toast('Receipt copied.'), () => toast('Copy failed. Select the text instead.'));
    body.append(
      ...r.checks.map((k) => el('div', { className: `check ${k.passed ? 'pass' : 'fail'}`, textContent: `${k.passed ? 'Pass' : 'Fail'} · ${k.label}` })),
      el('p', {}, button('Copy incident report', copy)),
      el('pre', { className: 'mono report', textContent: r.text }));
  } else {
    body.append(el('ul', { className: 'timeline' }, ...c.timeline.map((t) =>
      el('li', {}, el('span', { className: 'muted mono', textContent: time(t.at) }), el('span', {}, el('b', { textContent: t.type }), ' ' + t.detail)))));
  }
  const input = el('input', { id: 'reply', value: typed, disabled: c.status !== 'takeover', placeholder: c.status === 'takeover' ? 'Reply to customer' : 'Take over to reply' });
  const form = el('form', { className: 'compose' }, input, el('button', { className: 'primary', textContent: 'Send', disabled: c.status !== 'takeover' }));
  form.onsubmit = async (e) => {
    e.preventDefault();
    const text = input.value;
    input.value = '';
    await act('message', { text });
  };
  const scroller = $('detail').querySelector('.dbody');
  const keep = scroller && scroller.scrollTop;
  const sameShipment = $('detail').dataset.key === selected + tab;
  $('detail').dataset.key = selected + tab;
  $('detail').replaceChildren(head, tabs, body, form);
  body.scrollTop = sameShipment ? keep : tab === 'receipt' ? 0 : body.scrollHeight;
  if (hadFocus) input.focus();
}

async function loadReports() {
  const m = await api('metrics');
  const block = (title, data, names = {}) => {
    const max = Math.max(1, ...Object.values(data));
    return el('section', {}, el('h3', { textContent: title }), ...Object.entries(data).map(([k, v]) => {
      const bar = el('i');
      bar.style.width = `${(v / max) * 100}%`;
      return el('div', { className: 'bar' }, el('span', { textContent: names[k] || k }), el('span', {}, bar), el('b', { textContent: v }));
    }));
  };
  $('reports').replaceChildren(
    block('Shipments by failure reason', m.byReason, REASON),
    block('Shipments by status', m.byStatus, STATUS),
    block('Outcomes', m.byOutcome, { none: 'No outcome yet', reattempt: 'Re-attempt booked', address_update: 'Address updated', prepaid: 'Switched to prepaid', rto: 'Return confirmed', opt_out: 'Opted out', closed_abuse: 'Closed politely' }),
    el('p', { className: 'muted', textContent: `Estimated spend ₹${m.totalCostInr}: model tokens plus an assumed messaging charge per contacted shipment.` }));
}

async function loadBrands() {
  $('brandJson').value = JSON.stringify(await api('brands'), null, 2);
}

const view = () => document.querySelector('#nav .on').dataset.view;
async function refresh() {
  try {
    if (view() === 'live') await Promise.all([loadKpis(), loadList(), loadDetail()]);
    if (view() === 'reports') await loadReports();
  } catch (e) {
    toast(e.message);
  }
}

for (const b of document.querySelectorAll('#nav button')) {
  b.onclick = () => {
    document.querySelector('#nav .on').classList.remove('on');
    b.classList.add('on');
    for (const id of ['live', 'reports', 'brands']) $(id).hidden = id !== b.dataset.view;
    if (b.dataset.view === 'brands') loadBrands().catch((e) => toast(e.message));
    refresh();
  };
}
for (const k of ['q', 'status', 'reason', 'lang', 'brand']) $(k).oninput = refresh;

async function busy(button, fn) {
  button.disabled = true;
  try { await fn(); } catch (e) { toast(e.message); }
  button.disabled = false;
}
$('demo').onclick = () => busy($('demo'), async () => {
  const { id, awb } = await api('demo', 'POST', { reason_code: $('demoReason').value, language: $('demoLang').value });
  selected = id;
  toast(`Created ${awb}. Use "Open customer chat" to reply as the customer.`);
  await refresh();
});
$('syncNow').onclick = () => busy($('syncNow'), async () => {
  toast('Sync started. It runs in the background because of the TMS rate limit.');
  await api('sync', 'POST');
  await refresh();
});
$('saveBrands').onclick = () => busy($('saveBrands'), async () => {
  await api('brands', 'PUT', JSON.parse($('brandJson').value));
  toast('Brand settings saved.');
});

refresh();
setInterval(refresh, 4000);
