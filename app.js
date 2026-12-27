const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const app = document.getElementById('app'), nav = document.getElementById('nav');
let user = null;

// ---------- Helpers ----------
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const rp = n => 'Rp' + Number(n).toLocaleString('id-ID');
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' });
const status = i => i.status === 'paid' ? 'Paid' : today() > i.due_date ? 'Overdue' : 'Pending';
const badge = i => `<span class="badge ${status(i)}">${status(i)}</span>`;
const toast = m => { $('#toast').textContent = m; clearTimeout(toast.t); toast.t = setTimeout(() => $('#toast').textContent = '', 5000); };
const check = ({ data, error }) => { if (error) throw error; return data; };
const field = (label, name, value = '', type = 'text', extra = '') =>
  `<label>${label}<input name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;

// Loading state + pesan error untuk semua aksi database
async function busy(btn, text, fn, fail) {
  const old = btn.textContent; btn.disabled = true; btn.textContent = text;
  try { await fn(); }
  catch (e) { console.error(e); toast(fail); }
  finally { btn.disabled = false; btn.textContent = old; }
}

function waLink(phone, text) {
  let p = String(phone || '').replace(/\D/g, '');
  if (p.startsWith('0')) p = '62' + p.slice(1);
  else if (p.startsWith('8')) p = '62' + p;
  if (p.length < 9) return toast('Client WhatsApp number is required.');
  window.open(`https://wa.me/${p}?text=${encodeURIComponent(text)}`, '_blank', 'noopener');
}

// ---------- Invoice slip (detail, publik, PDF) ----------
const slip = i => `<article class="slip">
  <div class="row"><h1>${esc(i.business_name)}</h1>${badge(i)}</div>
  <div>${esc(i.business_email)} ${esc(i.business_phone)}</div>
  <p><b>Invoice #${esc(i.invoice_number)}</b><br>Issued ${esc(i.issue_date)}<br>Due ${esc(i.due_date)}</p>
  <p>Bill to<br><b>${esc(i.client_name)}</b><br>${esc(i.client_email)} ${esc(i.client_phone)}</p>
  <table><tr><th>Item</th><th>Qty</th><th>Price</th><th>Subtotal</th></tr>
  ${i.invoice_items.map(t => `<tr><td>${esc(t.description)}</td><td>${+t.quantity}</td><td>${rp(t.unit_price)}</td><td>${rp(t.subtotal)}</td></tr>`).join('')}</table>
  <p>Subtotal: ${rp(i.subtotal)}<br><span class="big">Total: ${rp(i.total)}</span></p>
  ${i.payment_instructions ? `<p><b>Payment instructions</b><br>${esc(i.payment_instructions)}</p>` : ''}
  ${i.notes ? `<p><b>Notes</b><br>${esc(i.notes)}</p>` : ''}</article>`;

// ---------- Auth ----------
function authView(signup) {
  nav.innerHTML = '<b>InvoiceFlow</b>';
  app.innerHTML = `<h1>${signup ? 'Create your account' : 'Log in'}</h1><form class="panel">
    ${signup ? field('Name', 'name', '', 'text', 'required') + field('Phone', 'phone', '', 'tel') : ''}
    ${field('Email', 'email', '', 'email', 'required')}${field('Password', 'password', '', 'password', 'required minlength="6"')}
    <button class="primary">${signup ? 'Sign up' : 'Log in'}</button> <button type="button" id="swap">${signup ? 'I have an account' : 'Sign up'}</button></form>`;
  $('#swap').onclick = () => authView(!signup);
  $('form').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), btn = e.submitter;
    btn.disabled = true;
    const { data, error } = signup
      ? await db.auth.signUp({ email: f.email, password: f.password, options: { data: { name: f.name, phone: f.phone } } })
      : await db.auth.signInWithPassword({ email: f.email, password: f.password });
    btn.disabled = false;
    if (error) return toast(error.message);
    if (!data.session) return toast('Check your email to confirm your account, then log in.');
    user = data.user; location.hash = '#/dashboard'; route();
  };
}

// ---------- Data ----------
const loadAll = async () => check(await db.from('invoices').select('*').order('created_at', { ascending: false }));
const loadOne = async id => check(await db.from('invoices').select('*, invoice_items(*)').eq('id', id).single());
const card = i => `<a class="panel row" style="color:inherit;text-decoration:none" href="#/view/${i.id}">
  <span><b>#${esc(i.invoice_number)}</b><br>${esc(i.client_name)}, due ${i.due_date}</span>
  <span><b>${rp(i.total)}</b> ${badge(i)}</span></a>`;
const empty = '<div class="panel"><p>No invoices yet.</p><a class="btn primary" href="#/new">Create your first invoice</a></div>';

async function dashboard() {
  const all = await loadAll(), by = s => all.filter(i => status(i) === s);
  const sum = a => a.reduce((n, i) => n + Number(i.total), 0);
  const stats = [['Total Paid', rp(sum(by('Paid')))], ['Total Unpaid', rp(sum(all) - sum(by('Paid')))], ['Pending', by('Pending').length], ['Overdue', by('Overdue').length]];
  app.innerHTML = `<h1>Dashboard</h1><div class="grid">${stats.map(([a, b]) => `<div class="panel">${a}<div class="big">${b}</div></div>`).join('')}</div>
    <h2>Recent Invoices</h2>${all.slice(0, 5).map(card).join('') || empty}`;
}

async function list() {
  const all = await loadAll();
  if (!all.length) return app.innerHTML = '<h1>Invoices</h1>' + empty;
  app.innerHTML = `<h1>Invoices</h1><div class="grid"><input id="q" placeholder="Search number or client" aria-label="Search">
    <select id="s" aria-label="Status"><option value="">All statuses</option><option>Pending</option><option>Overdue</option><option>Paid</option></select>
    <select id="o" aria-label="Sort"><option value="new">Newest</option><option value="due">Due date</option></select></div><div id="rows"></div>`;
  const draw = () => {
    const q = $('#q').value.toLowerCase(), s = $('#s').value;
    const rows = all.filter(i => (i.invoice_number + ' ' + i.client_name).toLowerCase().includes(q) && (!s || status(i) === s));
    if ($('#o').value === 'due') rows.sort((a, b) => a.due_date.localeCompare(b.due_date));
    $('#rows').innerHTML = rows.map(card).join('') || '<p>No matching invoices.</p>';
  };
  app.oninput = draw; draw();
}

// ---------- Create / edit ----------
const itemRow = (t = {}) => `<div class="panel item grid">
  <label>Description<input class="d" value="${esc(t.description)}"></label>
  <label>Quantity<input class="q" type="number" min="0.01" step="0.01" value="${t.quantity ?? 1}"></label>
  <label>Unit price (Rp)<input class="p" type="number" min="0" step="1" value="${t.unit_price ?? ''}"></label>
  <div><output></output><br><button type="button" class="del">Remove item</button></div></div>`;

async function form(id) {
  let i = { issue_date: today(), invoice_number: 'INV-' + Date.now().toString().slice(-8), business_name: user.user_metadata.name, business_email: user.email, business_phone: user.user_metadata.phone, invoice_items: [{}] };
  if (id) i = await loadOne(id);
  else {
    const u = check(await db.from('invoice_usage').select('used').eq('month', today().slice(0, 7)).maybeSingle());
    if (u?.used >= 5) return app.innerHTML = '<div class="panel"><p>You have reached your Free Plan limit of 5 invoices this month.</p><a class="btn primary" href="#/pricing">Upgrade Plan</a></div>';
  }
  const f = (l, n, type, extra) => field(l, n, i[n], type, extra);
  app.innerHTML = `<h1>${id ? 'Edit' : 'Create'} Invoice</h1><form novalidate>
   <div class="panel"><h2>Business</h2>${f('Business/user name', 'business_name')}${f('Business email', 'business_email', 'email')}${f('Business phone', 'business_phone', 'tel')}</div>
   <div class="panel"><h2>Client</h2>${f('Client name', 'client_name')}${f('Client email', 'client_email', 'email')}${f('Client phone / WhatsApp', 'client_phone', 'tel')}</div>
   <div class="panel"><h2>Invoice</h2>${f('Invoice number', 'invoice_number')}${f('Issue date', 'issue_date', 'date')}${f('Due date', 'due_date', 'date')}<p>Currency: IDR</p>
   <label>Payment instructions<textarea name="payment_instructions">${esc(i.payment_instructions)}</textarea></label><label>Notes<textarea name="notes">${esc(i.notes)}</textarea></label></div>
   <h2>Items</h2><div id="items">${i.invoice_items.map(itemRow).join('')}</div><button type="button" id="add">Add item</button>
   <p class="big" id="total"></p><button class="primary" id="save">${id ? 'Save Changes' : 'Create Invoice'}</button></form>`;
  const rows = () => [...document.querySelectorAll('.item')].map(el => ({ el, description: el.querySelector('.d').value.trim(), quantity: Number(el.querySelector('.q').value), unit_price: el.querySelector('.p').value }));
  const calc = () => {
    let total = 0;
    rows().forEach(r => { const s = Math.round(r.quantity * r.unit_price); total += s; r.el.querySelector('output').textContent = 'Subtotal: ' + rp(s); });
    $('#total').textContent = `Total: ${rp(total)}`;
  };
  app.oninput = calc; calc();
  $('#add').onclick = () => { $('#items').insertAdjacentHTML('beforeend', itemRow()); calc(); };
  $('#items').onclick = e => { if (e.target.matches('.del')) { e.target.closest('.item').remove(); calc(); } };
  $('form').onsubmit = e => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    const items = rows().map(({ el, ...r }) => r);
    if (!data.business_name.trim()) return toast('Business name is required.');
    if (!data.client_name.trim()) return toast('Client name is required.');
    if (!data.invoice_number.trim()) return toast('Invoice number is required.');
    if (!data.issue_date) return toast('Issue date is required.');
    if (!data.due_date) return toast('Due date is required.');
    if (!items.length || items.some(t => !t.description)) return toast('Add at least one invoice item.');
    if (items.some(t => !(t.quantity > 0))) return toast('Enter a valid quantity.');
    if (items.some(t => t.unit_price === '' || !(t.unit_price >= 0))) return toast('Enter a valid price.');
    busy($('#save'), id ? 'Saving…' : 'Creating Invoice...', async () => {
      const { data: newId, error } = await db.rpc('save_invoice', { p_id: id || null, p: data, p_items: items });
      if (error?.message.includes('FREE_LIMIT')) return toast('You have reached your Free Plan limit of 5 invoices this month.');
      if (error?.code === '23505') return toast('That invoice number is already used.');
      if (error) throw error;
      location.hash = '#/view/' + newId; toast(id ? 'Invoice updated' : 'Invoice Created');
    }, 'Unable to save invoice. Please try again.');
  };
}

// ---------- Detail ----------
async function view(id) {
  const i = await loadOne(id), url = `${location.origin}/invoice/${i.share_token}`;
  app.innerHTML = slip(i) + `<div class="actions">
    ${i.status !== 'paid' ? '<button class="primary" id="paid">Mark as Paid</button><button id="remind">WhatsApp Reminder</button>' : ''}
    <button id="share">Share Invoice</button><button id="pdf">Download PDF</button>
    <a class="btn" href="#/edit/${i.id}">Edit</a><button id="delete">Delete</button></div>
    <div class="panel noprint" id="box" hidden><input readonly value="${url}" aria-label="Public link"><div class="actions"><button id="copy">Copy Invoice Link</button><button id="wa">Share via WhatsApp</button></div></div>`;
  $('#share').onclick = () => $('#box').hidden = false;
  $('#copy').onclick = () => navigator.clipboard.writeText(url).then(() => toast('Link copied'), () => toast('Copy failed. Select the link and copy it.'));
  $('#wa').onclick = () => waLink(i.client_phone, `Halo ${i.client_name}, berikut invoice untuk ${i.invoice_items.map(t => t.description).join(', ')}. Silakan lihat detail invoice melalui link berikut:\n${url}\nTerima kasih.`);
  $('#pdf').onclick = () => window.print();
  if ($('#remind')) $('#remind').onclick = () => waLink(i.client_phone, `Halo ${i.client_name}, izin mengingatkan bahwa invoice #${i.invoice_number} sebesar ${rp(i.total)} dengan jatuh tempo ${i.due_date} masih tercatat belum dibayar. Jika sudah melakukan pembayaran, silakan abaikan pesan ini. Terima kasih.`);
  if ($('#paid')) $('#paid').onclick = e => busy(e.target, 'Updating…', async () => {
    check(await db.from('invoices').update({ status: 'paid' }).eq('id', id).select().single());
    await view(id); toast('Marked as paid');
  }, 'Unable to update invoice. Please try again.');
  $('#delete').onclick = e => confirm('Delete this invoice permanently?') && busy(e.target, 'Deleting…', async () => {
    check(await db.from('invoices').delete().eq('id', id).select().single());
    location.hash = '#/invoices'; toast('Invoice deleted');
  }, 'Unable to delete invoice. Please try again.');
}

function pricing() {
  app.innerHTML = '<h1>Pricing</h1><div class="grid">' + [['Free', 0, '5 invoices/month'], ['Starter', 29000, '50 invoices/month'], ['Pro', 79000, 'Unlimited invoices']]
    .map(([n, p, d]) => `<div class="panel"><h2>${n}</h2><div class="big">${rp(p)}/month</div><p>${d}</p>${p ? '<button disabled style="cursor:default">Not available yet</button>' : 'Your current plan'}</div>`).join('') + '</div>';
}

// ---------- Router ----------
async function route() {
  app.oninput = null;
  try {
    const token = location.pathname.match(/^\/invoice\/([\w-]+)/)?.[1];
    if (token) {
      const i = check(await db.rpc('get_public_invoice', { p_token: token }));
      app.innerHTML = i ? slip(i) + '<div class="actions"><button onclick="print()">Download PDF</button></div>' : '<p>Invoice not found.</p>';
      return;
    }
    if (!user) return authView(false);
    nav.innerHTML = '<b>InvoiceFlow</b><a class="btn" href="#/dashboard">Dashboard</a><a class="btn" href="#/invoices">Invoices</a><a class="btn" href="#/pricing">Pricing</a><a class="btn primary" href="#/new">New invoice</a><button id="out">Log out</button>';
    $('#out').onclick = async () => { const { error } = await db.auth.signOut(); if (error) return toast('Unable to log out.'); user = null; route(); };
    const [, page, id] = location.hash.split('/');
    app.innerHTML = 'Loading…';
    if (page === 'invoices') await list();
    else if (page === 'new') await form();
    else if (page === 'edit') await form(id);
    else if (page === 'view') await view(id);
    else if (page === 'pricing') pricing();
    else await dashboard();
  } catch (e) {
    console.error(e); app.innerHTML = '<div class="panel">Unable to load data. Check your connection and refresh.</div>';
  }
}
addEventListener('hashchange', route);
db.auth.getSession().then(({ data }) => { user = data.session?.user || null; route(); });
