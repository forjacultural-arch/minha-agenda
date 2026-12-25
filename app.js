const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const main = $("#main-content");
const dialog = $("#editor-dialog");
const APP_BASE = new URL(".", import.meta.url);
const assetUrl = (path) => new URL(path, APP_BASE).href;
const DEFAULT_SUPABASE_CONFIG = {
  url: "https://sdcymjdyhfntgljlwgcs.supabase.co",
  anonKey: "sb_publishable_r_2c6W-D_6o1vmkCRi4Hqw_DXfW29Zo",
  vapidPublicKey: "",
};
const DAYS = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"];
const SHORT_DAYS = ["dom", "seg", "ter", "qua", "qui", "sex", "sáb"];
const COLORS = [
  { name: "Aço", value: "#879992" },
  { name: "Azinhavre", value: "#769b91" },
  { name: "Latão", value: "#b59d72" },
  { name: "Ardósia", value: "#87899a" },
  { name: "Azul mineral", value: "#8292a1" },
  { name: "Terracota", value: "#aa8174" },
];
const REMINDER_OPTIONS = [
  { label: "No horário", value: 0 },
  { label: "5 min antes", value: 5 },
  { label: "10 min antes", value: 10 },
  { label: "15 min antes", value: 15 },
  { label: "30 min antes", value: 30 },
];
const DEFAULT_ROUTINE = [
  ["Acordar e café", [1, 2, 3, 4, 5], "06:00", "06:30", 0],
  ["Treino", [1, 3, 5], "08:00", "09:00", 1],
  ["Meditação e alongamento", [2, 4], "08:00", "09:00", 2],
  ["Banho", [1, 2, 3, 4, 5, 6, 7], "09:00", "09:30", 3],
  ["Faculdade", [1, 4], "10:00", "12:00", 4],
  ["Tecnólogo", [2, 5], "10:00", "12:00", 4],
  ["Almoço", [1, 2, 3, 4, 5, 6, 7], "12:30", "13:20", 2],
  ["Fechamento do dia", [2, 3, 4, 5, 6], "00:25", "00:40", 3],
].map(([title, days, start, end, color]) => ({
  id: crypto.randomUUID(), title, days, start, end, color, effectiveDate: "", active: true,
  notify: false, reminder: 0,
}));

const todayIso = () => dateIso(new Date());
const dateIso = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
const fromIso = (iso) => { const [y, m, d] = iso.split("-").map(Number); return new Date(y, m - 1, d, 12); };
const addDays = (date, amount) => { const next = new Date(date); next.setDate(next.getDate() + amount); return next; };
const dateOffset = (iso, amount) => dateIso(addDays(fromIso(iso), amount));
const mondayIndex = (date) => (date.getDay() + 6) % 7;
const weekStart = (iso) => dateIso(addDays(fromIso(iso), -mondayIndex(fromIso(iso))));
const dayIndex = (date) => date.getDay() || 7;
const minutes = (time) => { const [hours, mins] = time.split(":").map(Number); return hours * 60 + mins; };
const duration = (start, end) => (minutes(end) - minutes(start) + 1440) % 1440 || 1440;
const formatTime = (value) => `${String(Math.floor(value / 60) % 24).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
const offsetMins = (iso, minute) => {
  const date = fromIso(iso);
  date.setHours(0, 0, 0, 0);
  date.setMinutes(minute);
  return date.getTime();
};

function initialData() {
  return {
    version: 1, routine: structuredClone(DEFAULT_ROUTINE), events: [],
    settings: { theme: "system", notifications: false, pushEnabled: false },
  };
}

let state = {
  view: "day",
  date: todayIso(),
  data: null,
  session: null,
  config: null,
  account: null,
  pushSubscription: null,
  serviceWorkerRegistration: null,
  syncTimer: null,
};

function stateKey() { return `minha-agenda:data:${state.account || "local"}`; }
function configKey() { return "minha-agenda:supabase-config"; }
function sessionKey() { return "minha-agenda:supabase-session"; }
function loadLocal() {
  try {
    const saved = JSON.parse(localStorage.getItem(stateKey()));
    if (saved && Array.isArray(saved.routine) && Array.isArray(saved.events)) {
      return { ...initialData(), ...saved, settings: { ...initialData().settings, ...saved.settings } };
    }
  } catch (error) { console.error("Não foi possível ler a agenda local.", error); }
  return initialData();
}

function toast(message) {
  const node = $("#toast");
  node.textContent = message;
  node.classList.add("visible");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => node.classList.remove("visible"), 3200);
}

function persist({ sync = true } = {}) {
  state.data.updatedAt = new Date().toISOString();
  localStorage.setItem(stateKey(), JSON.stringify(state.data));
  if (sync && state.session && state.config && navigator.onLine) {
    clearTimeout(state.syncTimer);
    state.syncTimer = setTimeout(() => syncData(), 350);
  }
}

function localDateLabel(iso, options = { weekday: "long", day: "numeric", month: "long" }) {
  return fromIso(iso).toLocaleDateString("pt-BR", options);
}

function eventInterval(event) {
  const start = offsetMins(event.date, minutes(event.start));
  let end = offsetMins(event.date, minutes(event.end));
  if (end <= start) end += 86400000;
  return { start, end };
}

function occurrenceForDay(item, startDate) {
  const beginMinute = minutes(item.start);
  const start = offsetMins(startDate, beginMinute);
  return { item, start, end: start + duration(item.start, item.end) * 60000, startDate };
}

function routineOccurrences(iso) {
  const dayStart = offsetMins(iso, 0);
  const dayEnd = dayStart + 86400000;
  const occurrences = [];
  for (const date of [dateOffset(iso, -1), iso]) {
    const weekday = dayIndex(fromIso(date));
    for (const item of state.data.routine) {
      if (!item.active || !item.days.includes(weekday)) continue;
      if (item.effectiveDate && date < item.effectiveDate) continue;
      const occurrence = occurrenceForDay(item, date);
      if (occurrence.start < dayEnd && occurrence.end > dayStart) occurrences.push(occurrence);
    }
  }
  return occurrences;
}

function eventsForDay(iso) {
  const start = offsetMins(iso, 0);
  const end = start + 86400000;
  return state.data.events.map((event) => ({ event, ...eventInterval(event) }))
    .filter((event) => event.start < end && event.end > start);
}

function eventOverlaps(start, end, events) {
  return events.filter((event) => event.event.pauseRoutine && event.start < end && event.end > start);
}

function activeParts(occurrence, events) {
  const pauses = eventOverlaps(occurrence.start, occurrence.end, events)
    .map((event) => ({ start: Math.max(occurrence.start, event.start), end: Math.min(occurrence.end, event.end), event }))
    .sort((a, b) => a.start - b.start);
  const merged = [];
  for (const pause of pauses) {
    const last = merged.at(-1);
    if (last && pause.start <= last.end) {
      last.end = Math.max(last.end, pause.end);
      if (!last.events.some((event) => event.event.id === pause.event.event.id)) last.events.push(pause.event);
    } else merged.push({ start: pause.start, end: pause.end, events: [pause.event] });
  }
  const parts = [];
  let cursor = occurrence.start;
  for (const pause of merged) {
    if (cursor < pause.start) parts.push({ start: cursor, end: pause.start, paused: false });
    parts.push({ start: pause.start, end: pause.end, paused: true, events: pause.events });
    cursor = pause.end;
  }
  if (cursor < occurrence.end) parts.push({ start: cursor, end: occurrence.end, paused: false });
  return parts;
}

function clipToDay(start, end, iso) {
  const dayStart = offsetMins(iso, 0);
  const dayEnd = dayStart + 86400000;
  return [Math.max(start, dayStart), Math.min(end, dayEnd)];
}

function trackMarkup(iso, compact = false) {
  const start = offsetMins(iso, 0);
  const events = eventsForDay(iso);
  const occurrences = routineOccurrences(iso);
  const allSegments = [];
  for (const occurrence of occurrences) {
    for (const part of activeParts(occurrence, events)) {
      const [a, b] = clipToDay(part.start, part.end, iso);
      if (a < b) allSegments.push({ a, b, color: COLORS[occurrence.item.color]?.value || COLORS[0].value, paused: part.paused });
    }
  }
  const eventSegments = events.map((event) => ({ ...event, ...{ clipped: clipToDay(event.start, event.end, iso) } }))
    .filter((event) => event.clipped[0] < event.clipped[1]);
  const seg = ({ a, b, color, paused }) => `<span class="track-segment ${paused ? "paused" : "routine"}" style="--left:${((a - start) / 86400000) * 100}%;--width:${((b - a) / 86400000) * 100}%;--segment-color:${color}" title="${paused ? "Rotina pausada" : "Rotina"}"></span>`;
  const eventsHtml = eventSegments.map((event) => `<span class="track-segment event" style="--left:${((event.clipped[0] - start) / 86400000) * 100}%;--width:${((event.clipped[1] - event.clipped[0]) / 86400000) * 100}%" title="${esc(event.event.title)}"></span>`).join("");
  const routineHtml = allSegments.map(seg).join("");
  const now = Date.now();
  const nowHtml = !compact && now >= start && now < start + 86400000
    ? `<span class="now-line" style="--left:${((now - start) / 86400000) * 100}%"></span>` : "";
  if (compact) return `<div class="mini-track">${eventsHtml}${routineHtml}</div>`;
  return `<div class="day-track" aria-label="Agenda de 24 horas">${routineHtml}${eventsHtml}${nowHtml}${[0, 6, 12, 18, 24].map((hour) => `<span class="track-hour" style="left:${hour / 24 * 100}%">${String(hour).padStart(2, "0")}h</span>`).join("")}</div>`;
}

function pausedList(iso) {
  const events = eventsForDay(iso);
  const rows = [];
  const dayStart = offsetMins(iso, 0);
  const dayEnd = dayStart + 86400000;
  for (const occurrence of routineOccurrences(iso)) {
    for (const event of events) {
      if (!event.event.pauseRoutine || event.start >= occurrence.end || event.end <= occurrence.start) continue;
      const start = Math.max(dayStart, occurrence.start, event.start);
      const end = Math.min(dayEnd, occurrence.end, event.end);
      if (start >= end) continue;
      rows.push(`<div class="paused-row"><span>${esc(occurrence.item.title)}</span><span>${formatTime(new Date(start).getHours() * 60 + new Date(start).getMinutes())}–${formatTime(new Date(end).getHours() * 60 + new Date(end).getMinutes())} · ${esc(event.event.title)}</span></div>`);
    }
  }
  return rows.length ? rows.join("") : `<p class="empty-state">Nenhum item da rotina foi pausado.</p>`;
}

function renderDay() {
  const date = fromIso(state.date);
  const events = eventsForDay(state.date);
  const items = [];
  for (const occurrence of routineOccurrences(state.date)) {
    for (const part of activeParts(occurrence, events)) {
      if (part.paused) continue;
      const [a, b] = clipToDay(part.start, part.end, state.date);
      if (a < b) items.push({ type: "routine", start: a, end: b, title: occurrence.item.title, color: COLORS[occurrence.item.color]?.value || COLORS[0].value });
    }
  }
  const dayStart = offsetMins(state.date, 0);
  for (const event of events) {
    const [a, b] = clipToDay(event.start, event.end, state.date);
    if (a < b) items.push({ type: "event", start: a, end: b, title: event.event.title, color: "var(--ember)", note: event.event.note });
  }
  items.sort((a, b) => a.start - b.start || (a.type === "event" ? -1 : 1));
  const timeAt = (timestamp) => formatTime(Math.floor((timestamp - dayStart) / 60000));
  main.innerHTML = `
    <section class="view-header">
      <div class="date-head"><span class="date-number">${date.getDate()}</span><div class="date-context"><div class="date-weekday">${esc(DAYS[date.getDay()])}</div><div class="date-month">${esc(date.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }))}</div></div></div>
      <div class="date-controls"><button class="quiet-button" data-action="today">Hoje</button><button class="arrow-button" data-action="prev-day" aria-label="Dia anterior">‹</button><button class="arrow-button" data-action="next-day" aria-label="Próximo dia">›</button></div>
    </section>
    ${trackMarkup(state.date)}
    <div class="track-legend"><span class="legend"><i class="legend-dot"></i>Rotina</span><span class="legend"><i class="legend-dot dashed"></i>Pausada</span><span class="legend"><i class="legend-dot heat"></i>Evento</span></div>
    <section style="margin-top:39px"><div class="section-heading"><h2>Linha do tempo</h2><span class="mono">${items.length} ${items.length === 1 ? "item" : "itens"}</span></div>
      ${items.length ? `<div class="timeline">${items.map((item) => `<div class="timeline-row"><span class="timeline-time">${timeAt(item.start)}</span><div class="timeline-item ${item.type === "event" ? "event-item" : ""}" style="--item-color:${item.color}"><strong>${esc(item.title)}</strong><span class="item-note">${timeAt(item.start)}–${timeAt(item.end)}${item.note ? ` · ${esc(item.note)}` : ""}</span></div></div>`).join("")}</div>` : `<div class="empty-day">Um espaço em branco também faz parte do dia.</div>`}
    </section>
    <section class="paused-section"><div class="section-heading"><h2>Rotina pausada neste dia</h2></div><div class="paused-list">${pausedList(state.date)}</div></section>`;
}

function renderWeek() {
  const start = weekStart(state.date);
  const dates = Array.from({ length: 7 }, (_, index) => dateOffset(start, index));
  const cards = dates.map((iso) => {
    const items = routineOccurrences(iso).flatMap((occurrence) => activeParts(occurrence, eventsForDay(iso))
      .filter((part) => !part.paused)
      .map((part) => ({ start: part.start, title: occurrence.item.title, color: COLORS[occurrence.item.color]?.value || COLORS[0].value })));
    const pausedCount = routineOccurrences(iso).reduce((count, occurrence) =>
      count + activeParts(occurrence, eventsForDay(iso)).filter((part) => part.paused).length, 0);
    const eventItems = eventsForDay(iso).map(({ event, start: eventStart }) => ({ start: eventStart, title: event.title, color: "var(--ember)" }));
    const ordered = [...items, ...eventItems].sort((a, b) => a.start - b.start);
    const isToday = iso === todayIso();
    return `<button class="week-card ${isToday ? "today" : ""}" data-action="open-date" data-date="${iso}">
      <span class="day-label">${SHORT_DAYS[fromIso(iso).getDay()]}</span><span class="week-date">${fromIso(iso).getDate()}</span>
      ${trackMarkup(iso, true)}
      <div>${ordered.slice(0, 5).map((item) => `<div class="week-item" style="--item-color:${item.color}">${esc(item.title)}</div>`).join("")}${ordered.length > 5 ? `<div class="week-item">+ ${ordered.length - 5} itens</div>` : ""}${ordered.length === 0 ? `<div class="week-item">Livre</div>` : ""}</div>
      <div class="paused-count">${pausedCount} ${pausedCount === 1 ? "pausado" : "pausados"}</div>
    </button>`;
  }).join("");
  const end = dates.at(-1);
  main.innerHTML = `<section class="view-header week-view-header"><div><span class="eyebrow">Sua semana</span><h1>${esc(fromIso(start).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }))} — ${esc(fromIso(end).toLocaleDateString("pt-BR", { day: "numeric", month: "short" }))}</h1></div><div class="date-controls"><button class="arrow-button" data-action="prev-week" aria-label="Semana anterior">‹</button><button class="arrow-button" data-action="next-week" aria-label="Próxima semana">›</button></div></section>
  <div class="week-grid">${cards}</div><div class="track-legend" style="margin-top:17px"><span class="legend"><i class="legend-dot"></i>Rotina</span><span class="legend"><i class="legend-dot heat"></i>Evento</span></div>`;
}

function renderRoutine() {
  const sorted = [...state.data.routine].sort((a, b) => minutes(a.start) - minutes(b.start));
  main.innerHTML = `<section class="view-header"><div><span class="eyebrow">O que se repete</span><h1>Rotina</h1></div><button class="primary-button" data-action="new-routine">+ Novo item</button></section>
    <div class="list">${sorted.length ? sorted.map((item) => `<div class="list-row" style="--item-color:${COLORS[item.color]?.value || COLORS[0].value}"><i class="color-chip"></i><div><div class="row-title">${esc(item.title)}${item.active ? "" : ' <span class="offline-indicator">· DESATIVADO</span>'}</div><div class="row-subtitle">${item.days.map((day) => SHORT_DAYS[day % 7]).join(" · ")}${item.effectiveDate ? ` · a partir de ${localDateLabel(item.effectiveDate, { day: "numeric", month: "short", year: "numeric" })}` : ""}</div></div><div class="row-time">${item.start}–${item.end}<div class="row-actions"><button class="small-button" data-action="edit-routine" data-id="${item.id}">Editar</button><button class="small-button" data-action="delete-routine" data-id="${item.id}">Apagar</button></div></div></div>`).join("") : `<div class="empty-state">Sua rotina está vazia. Adicione o primeiro item.</div>`}</div>`;
}

function renderEvents() {
  const now = Date.now();
  const upcoming = state.data.events.filter((event) => eventInterval(event).end >= now).sort((a, b) => eventInterval(a).start - eventInterval(b).start);
  const past = state.data.events.filter((event) => eventInterval(event).end < now).sort((a, b) => eventInterval(b).start - eventInterval(a).start);
  const eventRow = (event) => `<div class="list-row"><i class="color-chip" style="--item-color:var(--ember)"></i><div><div class="row-title">${esc(event.title)}</div><div class="row-subtitle">${esc(localDateLabel(event.date))}${event.pauseRoutine ? " · pausa a rotina" : ""}${event.note ? ` · ${esc(event.note)}` : ""}</div></div><div class="row-time">${event.start}–${event.end}<div class="row-actions"><button class="small-button" data-action="edit-event" data-id="${event.id}">Editar</button><button class="small-button" data-action="delete-event" data-id="${event.id}">Apagar</button></div></div></div>`;
  main.innerHTML = `<section class="view-header"><div><span class="eyebrow">O que vem por aí</span><h1>Eventos</h1></div><span class="mono">${upcoming.length} próximos</span></section>
    <div class="list">${upcoming.length ? upcoming.map(eventRow).join("") : `<div class="empty-state">Nenhum evento próximo. Deixe o dia respirar ou planeje o próximo.</div>`}</div>
    <button class="past-toggle" data-action="toggle-past">${state.showPast ? "⌄" : "›"} Eventos passados (${past.length})</button>
    ${state.showPast ? `<div class="list">${past.length ? past.map(eventRow).join("") : `<div class="empty-state">Ainda não há eventos passados.</div>`}</div>` : ""}`;
}

function renderSettings() {
  const accountLabel = state.session?.user?.email || "Agenda neste aparelho";
  main.innerHTML = `<section class="view-header"><div><span class="eyebrow">Sua agenda, do seu jeito</span><h1>Configurações</h1></div></section>
    <section class="settings-section"><h3>Conta e sincronização</h3><p class="account-pill">${esc(accountLabel)} · ${state.session ? (navigator.onLine ? "sincronização conectada" : "offline — alterações serão sincronizadas depois") : "modo local neste aparelho"}</p>
      ${state.session ? `<button class="secondary-button" data-action="sign-out">Sair da conta</button>` : `<button class="secondary-button" data-action="open-account">Entrar ou criar conta</button>`}
      <p>Configure seu projeto Supabase para criar uma conta e sincronizar sua agenda com segurança entre aparelhos.</p><button class="quiet-button" data-action="open-config">Configurar conexão</button>
    </section>
    <section class="settings-section"><h3>Aparência</h3><div class="setting-row"><div><strong>Tema</strong><small>Escuro, claro ou seguindo o aparelho</small></div><div class="field"><select id="theme-setting"><option value="system">Do aparelho</option><option value="dark">Escuro</option><option value="light">Claro</option></select></div></div></section>
    <section class="settings-section"><h3>Notificações</h3><p>Ative os lembretes e escolha, em cada item da rotina e evento, se quer ser avisado e com quanta antecedência. Push com o app fechado requer a conexão Supabase e o backend implantado.</p>
      <div class="setting-row"><div><strong>Ativar lembretes neste aparelho</strong><small>O navegador pode pedir permissão para notificações.</small></div><label class="switch"><input id="notifications-setting" type="checkbox"><span></span></label></div>
      <div class="setting-row"><div><strong>Push com o app fechado</strong><small>${state.pushSubscription ? "Este aparelho está inscrito para receber push." : "Requer login, HTTPS, chave VAPID e função agendada implantada."}</small></div><button class="secondary-button" data-action="${state.pushSubscription ? "disable-push" : "enable-push"}">${state.pushSubscription ? "Desativar neste aparelho" : "Ativar neste aparelho"}</button></div>
      <div class="callout">No iPhone, notificações web só funcionam depois de instalar o app na tela inicial (iOS 16.4 ou mais recente).</div>
      <div class="callout">Se push não estiver disponível neste aparelho, os lembretes aparecem dentro do app enquanto ele estiver aberto.</div>
    </section>
    <section class="settings-section"><h3>Seus dados</h3><p>Exporte uma cópia em JSON ou importe um backup salvo anteriormente.</p><button class="secondary-button" data-action="export">Baixar backup JSON</button> <label class="secondary-button" for="import-file">Importar JSON</label><input id="import-file" type="file" accept="application/json" hidden></section>
    <section class="settings-section"><h3>Instalação</h3><p>Adicione Minha agenda à tela inicial pelo menu de compartilhamento do navegador para usar como app.</p><button class="secondary-button" data-action="install">Instalar app</button></section>`;
  $("#theme-setting").value = state.data.settings.theme || "system";
  $("#notifications-setting").checked = Boolean(state.data.settings.notifications);
}

function render() {
  $$(".tab").forEach((tab) => tab.classList.toggle("active", tab.dataset.view === state.view));
  $("#add-button").hidden = !["day", "week", "events"].includes(state.view);
  if (state.view === "day") renderDay();
  else if (state.view === "week") renderWeek();
  else if (state.view === "routine") renderRoutine();
  else if (state.view === "events") renderEvents();
  else renderSettings();
}

function selectedDays(days = []) {
  return SHORT_DAYS.map((day, index) => {
    const value = index === 0 ? 7 : index;
    return `<label class="day-choice"><input type="checkbox" name="days" value="${value}" ${days.includes(value) ? "checked" : ""}><span>${day}</span></label>`;
  }).join("");
}

function colorPicker(selected = 0) {
  return `<div class="color-options">${COLORS.map((color, index) => `<label class="color-option" title="${color.name}"><input type="radio" name="color" value="${index}" ${index === selected ? "checked" : ""}><span style="background:${color.value}"></span></label>`).join("")}</div>`;
}

function reminderSelect(value = 0) {
  return `<select name="reminder">${REMINDER_OPTIONS.map((option) => `<option value="${option.value}" ${Number(value) === option.value ? "selected" : ""}>${option.label}</option>`).join("")}</select>`;
}

function openDialog(title, body, onSubmit, submitLabel = "Salvar") {
  dialog.innerHTML = `<form id="editor-form"><div class="dialog-header"><h2>${title}</h2><button type="button" class="icon-button" data-dialog-close aria-label="Fechar">×</button></div><div class="dialog-body">${body}<div class="dialog-actions"><button type="button" class="secondary-button" data-dialog-close>Cancelar</button><button class="primary-button" type="submit">${submitLabel}</button></div></div></form>`;
  dialog.showModal();
  $$("[data-dialog-close]", dialog).forEach((button) => button.addEventListener("click", () => dialog.close()));
  $("#editor-form", dialog).addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (onSubmit(form, event.currentTarget) !== false) dialog.close();
  });
}

function editRoutine(item = null) {
  const current = item || { title: "", days: [], start: "09:00", end: "09:30", color: 0, effectiveDate: "", active: true, notify: false, reminder: 0 };
  const body = `<div class="form-grid">
    <label class="field full"><span>Nome</span><input name="title" required maxlength="90" value="${esc(current.title)}" placeholder="Ex.: Leitura"></label>
    <div class="field full"><span>Dias da semana</span><div class="days-picker">${selectedDays(current.days)}</div></div>
    <label class="field"><span>Início</span><input type="time" name="start" value="${current.start}" required></label><label class="field"><span>Fim</span><input type="time" name="end" value="${current.end}" required></label>
    <div class="field full"><span>Cor</span>${colorPicker(current.color)}</div>
    <label class="field"><span>Vale a partir de</span><input type="date" name="effectiveDate" value="${current.effectiveDate || ""}"></label>
    <label class="field"><span>Lembrete</span>${reminderSelect(current.reminder)}</label>
    <label class="field"><span>Ativo</span><select name="active"><option value="true" ${current.active ? "selected" : ""}>Sim</option><option value="false" ${!current.active ? "selected" : ""}>Não</option></select></label>
    <label class="field"><span>Avisar</span><select name="notify"><option value="false" ${!current.notify ? "selected" : ""}>Não</option><option value="true" ${current.notify ? "selected" : ""}>Sim</option></select></label>
  </div><p class="callout">Se o horário final for menor que o inicial, o item continua depois da meia-noite.</p>`;
  openDialog(item ? "Editar rotina" : "Novo item", body, (form) => {
    const days = form.getAll("days").map(Number);
    if (!days.length) { toast("Escolha pelo menos um dia da semana."); return false; }
    const value = {
      ...current, id: item?.id || crypto.randomUUID(), title: form.get("title").trim(), days,
      start: form.get("start"), end: form.get("end"), color: Number(form.get("color")),
      effectiveDate: form.get("effectiveDate"), active: form.get("active") === "true",
      notify: form.get("notify") === "true", reminder: Number(form.get("reminder")),
    };
    if (item) state.data.routine = state.data.routine.map((entry) => entry.id === item.id ? value : entry);
    else state.data.routine.push(value);
    persist(); render(); return true;
  });
}

function eventPreview(event) {
  const form = event.form || event.currentTarget?.form || event.target?.closest("form");
  const date = $("#event-date", form)?.value;
  const startTime = $("#event-start", form)?.value;
  const endTime = $("#event-end", form)?.value;
  const pausing = $("#event-pause", form)?.value === "true";
  const preview = $("#event-preview", form);
  if (!preview || !date || !startTime || !endTime || !pausing) {
    if (preview) preview.innerHTML = "Este evento não pausa a rotina.";
    return;
  }
  const start = offsetMins(date, minutes(startTime));
  let end = offsetMins(date, minutes(endTime));
  if (end <= start) end += 86400000;
  const checkedEvents = state.data.events.filter((entry) => entry.id !== form.dataset.editId)
    .map((entry) => ({ event: entry, ...eventInterval(entry) }))
    .filter((entry) => entry.event.pauseRoutine && entry.start < end && entry.end > start);
  checkedEvents.push({ event: { id: "preview", title: $("#event-title", form)?.value || "Este evento" }, start, end });
  const affected = [];
  const seenOccurrences = new Set();
  for (const offset of [-1, 0, 1]) {
    const iso = dateOffset(date, offset);
    for (const occurrence of routineOccurrences(iso)) {
      const overlap = Math.max(0, Math.min(occurrence.end, end) - Math.max(occurrence.start, start));
      const occurrenceKey = `${occurrence.item.id}:${occurrence.start}`;
      if (overlap > 0 && !seenOccurrences.has(occurrenceKey)) {
        seenOccurrences.add(occurrenceKey);
        const overlapStart = Math.max(occurrence.start, start);
        const pauseNames = [...new Set(checkedEvents.filter((entry) => entry.start < occurrence.end && entry.end > occurrence.start).map((entry) => entry.event.title))];
        affected.push(`<strong>${esc(occurrence.item.title)}</strong> · ${localDateLabel(dateIso(new Date(overlapStart)), { weekday: "short", day: "numeric", month: "short" })} · ${Math.round(overlap / 60000)} min${pauseNames.length ? ` (${pauseNames.map(esc).join(", ")})` : ""}`);
      }
    }
  }
  preview.innerHTML = affected.length ? `Trechos da rotina que serão pausados:<br>${affected.join("<br>")}` : "Nenhum item da rotina será pausado neste horário.";
}

function editEvent(event = null) {
  const current = event || { title: "", date: state.date, start: "09:00", end: "10:00", note: "", pauseRoutine: true, notify: false, reminder: 0 };
  const body = `<div class="form-grid">
    <label class="field full"><span>Nome do evento</span><input id="event-title" name="title" required maxlength="90" value="${esc(current.title)}" placeholder="Ex.: Consulta"></label>
    <label class="field full"><span>Data</span><input id="event-date" name="date" type="date" required value="${current.date}"></label>
    <label class="field"><span>Início</span><input id="event-start" name="start" type="time" required value="${current.start}"></label><label class="field"><span>Fim</span><input id="event-end" name="end" type="time" required value="${current.end}"></label>
    <label class="field full"><span>Observação (opcional)</span><input name="note" maxlength="180" value="${esc(current.note || "")}"></label>
    <label class="field"><span>Pausar a rotina</span><select id="event-pause" name="pauseRoutine"><option value="true" ${current.pauseRoutine ? "selected" : ""}>Sim</option><option value="false" ${!current.pauseRoutine ? "selected" : ""}>Não</option></select></label>
    <label class="field"><span>Lembrete</span>${reminderSelect(current.reminder)}</label>
    <label class="field"><span>Avisar</span><select name="notify"><option value="false" ${!current.notify ? "selected" : ""}>Não</option><option value="true" ${current.notify ? "selected" : ""}>Sim</option></select></label>
    <div class="field full"><span>Prévia da pausa</span><div class="preview" id="event-preview"></div></div>
  </div><p class="callout">Se o fim for menor que o início, o evento termina no dia seguinte.</p>`;
  openDialog(event ? "Editar evento" : "Novo evento", body, (form) => {
    const value = {
      ...current, id: event?.id || crypto.randomUUID(), title: form.get("title").trim(),
      date: form.get("date"), start: form.get("start"), end: form.get("end"),
      note: form.get("note").trim(), pauseRoutine: form.get("pauseRoutine") === "true",
      notify: form.get("notify") === "true", reminder: Number(form.get("reminder")),
    };
    if (event) state.data.events = state.data.events.map((entry) => entry.id === event.id ? value : entry);
    else state.data.events.push(value);
    persist(); render(); return true;
  });
  dialog.querySelector("form").dataset.editId = event?.id || "";
  const updatePreview = (inputEvent) => {
    if (["event-date", "event-start", "event-end", "event-pause", "event-title"].includes(inputEvent.target.id)) eventPreview(inputEvent);
  };
  dialog.oninput = updatePreview;
  dialog.onchange = updatePreview;
  eventPreview({ form: $("#editor-form", dialog) });
}

function editConnection() {
  const config = state.config || { url: "", anonKey: "", vapidPublicKey: "" };
  openDialog("Conectar Supabase", `<p class="callout">A conexão usa a chave pública anon do Supabase. Nunca informe aqui a chave service_role.</p><div class="form-grid">
    <label class="field full"><span>URL do projeto</span><input type="url" name="url" required placeholder="https://seu-projeto.supabase.co" value="${esc(config.url)}"></label>
    <label class="field full"><span>Chave pública anon</span><input name="anonKey" required value="${esc(config.anonKey)}"></label>
    <label class="field full"><span>Chave pública VAPID (opcional)</span><input name="vapidPublicKey" autocomplete="off" value="${esc(config.vapidPublicKey || "")}"><small>Use a chave pública gerada para a função de push; nunca coloque a chave privada aqui.</small></label>
  </div>`, (form) => {
    const url = form.get("url").trim().replace(/\/+$/, "");
    const anonKey = form.get("anonKey").trim();
    if (!/^https:\/\/[a-z\d-]+\.supabase\.co$/i.test(url)) { toast("Informe a URL válida do projeto Supabase."); return false; }
    state.config = { url, anonKey, vapidPublicKey: form.get("vapidPublicKey").trim() };
    localStorage.setItem(configKey(), JSON.stringify(state.config));
    toast("Conexão salva. Entre ou crie sua conta.");
    render();
    return true;
  });
}

async function supabaseRequest(path, { method = "GET", body, token = state.session?.access_token, headers = {} } = {}) {
  if (!state.config) throw new Error("Configure primeiro a conexão Supabase.");
  const response = await fetch(`${state.config.url}${path}`, {
    method, headers: {
      apikey: state.config.anonKey,
      Authorization: `Bearer ${token || state.config.anonKey}`,
      "Content-Type": "application/json",
      ...headers,
    }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new Error(result?.msg || result?.message || result?.error_description || result?.error || "Falha ao falar com Supabase.");
  return result;
}

async function syncData() {
  if (!state.session || !state.config || !navigator.onLine) return;
  try {
    const rows = await supabaseRequest("/rest/v1/agenda_data?select=data&limit=1");
    if (rows?.length) {
      const remote = rows[0].data;
      const local = JSON.parse(localStorage.getItem(stateKey()) || "null");
      if (local && (local.updatedAt || "") > (remote.updatedAt || "")) {
        await supabaseRequest("/rest/v1/agenda_data?on_conflict=user_id", {
          method: "POST", body: { user_id: state.session.user.id, data: local },
          headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        });
        state.data = local;
      } else {
        state.data = { ...initialData(), ...remote, settings: { ...initialData().settings, ...remote.settings } };
        persist({ sync: false });
      }
    } else {
      await supabaseRequest("/rest/v1/agenda_data?on_conflict=user_id", {
        method: "POST", body: { user_id: state.session.user.id, data: state.data },
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
      });
    }
    render();
  } catch (error) {
    console.error("Falha ao sincronizar a agenda.", error);
    toast(`Sincronização pendente: ${error.message}`);
  }
}

async function signIn(mode, form) {
  if (!state.config) { toast("Configure primeiro a conexão Supabase."); return; }
  const email = form.get("email").trim();
  const password = form.get("password");
  try {
    if (mode === "reset") {
      await supabaseRequest("/auth/v1/recover", { method: "POST", body: { email }, token: state.config.anonKey });
      toast("Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha.");
      return;
    }
    const signup = mode === "signup";
    const session = await supabaseRequest(`/auth/v1/${signup ? "signup" : "token?grant_type=password"}`, {
      method: "POST", body: { email, password }, token: state.config.anonKey,
    });
    if (!session.access_token) {
      toast("Conta criada. Verifique seu e-mail para confirmar o cadastro.");
      return;
    }
    await acceptSession(session);
    dialog.close();
    toast("Conta conectada.");
  } catch (error) { toast(error.message); }
}

async function acceptSession(session) {
  if (!session.expires_at && session.expires_in) session.expires_at = Math.floor(Date.now() / 1000) + session.expires_in;
  state.session = session;
  state.account = session.user.id;
  localStorage.setItem(sessionKey(), JSON.stringify(session));
  state.data = loadLocal();
  await syncData();
  render();
}

function openNewPasswordDialog() {
  openDialog("Criar nova senha", `<p class="callout">Escolha uma senha com pelo menos 6 caracteres para sua conta.</p><div class="form-grid"><label class="field full"><span>Nova senha</span><input name="password" type="password" minlength="6" required autocomplete="new-password"></label></div>`, (form) => {
    supabaseRequest("/auth/v1/user", { method: "PUT", body: { password: form.get("password") } })
      .then(() => { dialog.close(); toast("Senha atualizada."); })
      .catch((error) => toast(error.message));
    return false;
  });
}

function openAccount() {
  if (!state.config) { editConnection(); return; }
  const body = `<p class="callout">Entre para sincronizar sua agenda com segurança entre aparelhos. Sua agenda local permanece neste aparelho.</p><div class="form-grid">
    <label class="field full"><span>E-mail</span><input name="email" type="email" required autocomplete="email"></label>
    <label class="field full"><span>Senha</span><input name="password" type="password" minlength="6" required autocomplete="current-password"></label>
  </div><div class="dialog-actions" style="justify-content:space-between"><button type="button" class="quiet-button" id="recover-button">Esqueci minha senha</button><button type="button" class="secondary-button" id="google-button">Entrar com Google</button></div>`;
  openDialog("Entrar ou criar conta", body, (form) => {
    const mode = $("#editor-form", dialog).dataset.mode || "login";
    signIn(mode, form);
    return false;
  }, "Entrar");
  const form = $("#editor-form", dialog);
  form.dataset.mode = "login";
  const submit = $("button[type=submit]", form);
  const switchButton = document.createElement("button");
  switchButton.type = "button"; switchButton.className = "secondary-button"; switchButton.textContent = "Criar conta";
  submit.before(switchButton);
  switchButton.addEventListener("click", () => {
    form.dataset.mode = form.dataset.mode === "signup" ? "login" : "signup";
    switchButton.textContent = form.dataset.mode === "signup" ? "Já tenho conta" : "Criar conta";
    submit.textContent = form.dataset.mode === "signup" ? "Criar conta" : "Entrar";
  });
  $("#recover-button", form).addEventListener("click", async () => {
    const email = $("input[name=email]", form).value.trim();
    if (!email) { toast("Informe seu e-mail primeiro."); return; }
    try {
      await supabaseRequest("/auth/v1/recover", { method: "POST", body: { email }, token: state.config.anonKey });
      toast("Se o e-mail estiver cadastrado, você receberá um link para redefinir a senha.");
    } catch (error) { toast(error.message); }
  });
  $("#google-button", form).addEventListener("click", () => {
    const redirect = encodeURIComponent(APP_BASE.href);
    location.href = `${state.config.url}/auth/v1/authorize?provider=google&redirect_to=${redirect}`;
  });
}

function handleAuthRedirect() {
  if (!location.hash.includes("access_token=")) return;
  const hash = new URLSearchParams(location.hash.slice(1));
  const accessToken = hash.get("access_token");
  if (!accessToken) return;
  const recovery = hash.get("type") === "recovery";
  const session = {
    access_token: accessToken, refresh_token: hash.get("refresh_token"),
    token_type: hash.get("token_type"), expires_in: Number(hash.get("expires_in") || 3600),
  };
  supabaseRequest("/auth/v1/user", { token: accessToken })
    .then((user) => acceptSession({ ...session, user }))
    .then(() => recovery ? openNewPasswordDialog() : toast("Conta conectada."))
    .catch((error) => toast(error.message));
  history.replaceState(null, "", location.pathname + location.search);
}

async function refreshSession() {
  if (!state.session?.refresh_token || !state.config) return;
  try {
    const session = await supabaseRequest("/auth/v1/token?grant_type=refresh_token", {
      method: "POST", body: { refresh_token: state.session.refresh_token }, token: state.config.anonKey,
    });
    state.session = session;
    localStorage.setItem(sessionKey(), JSON.stringify(session));
  } catch (error) {
    console.error("Não foi possível renovar a sessão.", error);
  }
}

async function signOut() {
  let subscription = state.pushSubscription;
  let remotePushCleanupPending = false;
  if (!subscription && state.session && "serviceWorker" in navigator && "PushManager" in window) {
    const registration = state.serviceWorkerRegistration || await navigator.serviceWorker.getRegistration();
    subscription = await registration?.pushManager.getSubscription();
  }
  if (state.session && subscription) {
    const endpoint = subscription.endpoint;
    try {
      await subscription.unsubscribe();
      state.pushSubscription = null;
    } catch (error) {
      console.error("Não foi possível remover push antes de sair.", error);
      toast(`Não foi possível remover push deste aparelho: ${error.message}`);
      return;
    }
    try {
      await supabaseRequest(`/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE" });
    } catch (error) {
      console.error("O aparelho foi removido do push localmente, mas a linha remota ainda precisa ser limpa.", error);
      remotePushCleanupPending = true;
    }
  }
  if (state.session) {
    supabaseRequest("/auth/v1/logout", { method: "POST" }).catch((error) => console.error("Falha ao encerrar sessão no servidor.", error));
  }
  localStorage.removeItem(sessionKey());
  state.session = null; state.account = null; state.data = loadLocal();
  render();
  toast(remotePushCleanupPending
    ? "Você saiu. Push foi desligado localmente; a inscrição remota será limpa pelo servidor após expirar."
    : "Você saiu da conta. Os dados locais continuam neste aparelho.");
}

function exportBackup() {
  const blob = new Blob([JSON.stringify({ app: "Minha agenda", version: 1, exportedAt: new Date().toISOString(), data: state.data }, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = `minha-agenda-${todayIso()}.json`; link.click();
  URL.revokeObjectURL(url);
}

function importBackup(file) {
  const reader = new FileReader();
  reader.onerror = () => toast("Não foi possível ler o arquivo.");
  reader.onload = () => {
    try {
      const value = JSON.parse(reader.result);
      const data = value.data || value;
      if (!Array.isArray(data.routine) || !Array.isArray(data.events)) throw new Error("Formato inválido.");
      state.data = { ...initialData(), ...data, settings: { ...initialData().settings, ...data.settings } };
      persist(); render(); toast("Backup restaurado.");
    } catch (error) { toast(`Backup inválido: ${error.message}`); }
  };
  reader.readAsText(file);
}

async function requestNotifications() {
  if (!("Notification" in window)) {
    state.data.settings.notifications = true; persist(); render();
    toast("Notificações do navegador indisponíveis. Lembretes dentro do app estão ativados.");
    return;
  }
  const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
  state.data.settings.notifications = true;
  persist(); render();
  toast(permission === "granted" ? "Notificações ativadas neste aparelho." : "Permissão negada. Lembretes dentro do app continuam ativados.");
}

function base64UrlToUint8Array(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}

function appIsInstalled() {
  return window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
}

async function enablePush() {
  if (!state.session || !state.config) { toast("Entre em uma conta e configure o Supabase para ativar push."); return; }
  if (!state.config.vapidPublicKey) { toast("Cadastre a chave pública VAPID em Configurar conexão."); return; }
  if (!window.isSecureContext || !("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    state.data.settings.notifications = true;
    persist();
    render();
    toast("Push não está disponível neste navegador. Os lembretes funcionam com o app aberto.");
    return;
  }
  if (/iPhone|iPad|iPod/i.test(navigator.userAgent) && !appIsInstalled()) {
    state.data.settings.notifications = true;
    persist();
    render();
    toast("No iPhone, instale o app na tela inicial antes de ativar notificações push (iOS 16.4 ou mais).");
    return;
  }
  try {
    const permission = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (permission !== "granted") {
      state.data.settings.notifications = true;
      persist();
      render();
      toast("Permissão de notificação não concedida. Os lembretes aparecem dentro do app aberto.");
      return;
    }
    const registration = state.serviceWorkerRegistration || await navigator.serviceWorker.ready;
    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64UrlToUint8Array(state.config.vapidPublicKey),
      });
    }
    await supabaseRequest("/rest/v1/push_subscriptions?on_conflict=endpoint", {
      method: "POST",
      body: {
        user_id: state.session.user.id,
        endpoint: subscription.endpoint,
        subscription: subscription.toJSON(),
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      },
      headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    });
    state.pushSubscription = subscription;
    state.data.settings.notifications = true;
    state.data.settings.pushEnabled = true;
    persist();
    render();
    toast("Push ativado neste aparelho. Ative também os lembretes dos itens que deseja acompanhar.");
  } catch (error) {
    console.error("Não foi possível ativar push neste aparelho.", error);
    toast(`Não foi possível ativar push: ${error.message}`);
  }
}

async function disablePush() {
  if (!state.pushSubscription || !state.session) return;
  const endpoint = state.pushSubscription.endpoint;
  try {
    await state.pushSubscription.unsubscribe();
    state.pushSubscription = null;
    state.data.settings.pushEnabled = false;
    persist();
    render();
  } catch (error) {
    console.error("Não foi possível desativar push neste aparelho.", error);
    toast(`Não foi possível desativar push: ${error.message}`);
    return;
  }
  try {
    await supabaseRequest(`/rest/v1/push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE" });
    toast("Push desativado neste aparelho. Lembretes dentro do app continuam disponíveis.");
  } catch (error) {
    console.error("Push foi desligado localmente, mas a linha remota ainda precisa ser limpa.", error);
    toast("Push desligado neste aparelho; a inscrição remota será limpa pelo servidor após expirar.");
  }
}

function maybeNotify() {
  if (!state.data?.settings.notifications) return;
  const now = Date.now();
  const today = todayIso();
  const candidates = [];
  const seen = new Set();
  const events = state.data.events.map((event) => ({ event, ...eventInterval(event) }));
  for (const offset of [-1, 0, 1]) {
    const iso = dateOffset(today, offset);
    for (const event of events) {
      if (event.event.notify) {
        const id = `event:${event.event.id}:${event.event.date}`;
        if (!seen.has(id)) candidates.push({ id, title: event.event.title, start: event.start, reminder: Number(event.event.reminder) || 0 });
        seen.add(id);
      }
    }
    for (const occurrence of routineOccurrences(iso)) {
      const pauses = eventOverlaps(occurrence.start, occurrence.end, events);
      for (const part of activeParts(occurrence, events)) {
        if (part.paused || !occurrence.item.notify) continue;
        const id = `routine:${occurrence.item.id}:${part.start}`;
        if (seen.has(id)) continue;
        seen.add(id);
        const reminder = [0, 5, 10, 15, 30].includes(Number(occurrence.item.reminder)) ? Number(occurrence.item.reminder) : 0;
        let trigger = part.start - reminder * 60000;
        if (pauses.some((pause) => pause.start <= trigger && trigger < pause.end)) trigger = part.start;
        candidates.push({ id, title: occurrence.item.title, start: part.start, reminder, trigger });
      }
    }
  }
  const firedKey = `minha-agenda:reminders:${state.account || "local"}`;
  const fired = new Set(JSON.parse(localStorage.getItem(firedKey) || "[]"));
  for (const candidate of candidates) {
    const trigger = candidate.trigger ?? candidate.start - candidate.reminder * 60000;
    if (now < trigger || now > trigger + 60000 || fired.has(candidate.id)) continue;
    fired.add(candidate.id);
    if (!state.pushSubscription && "Notification" in window && Notification.permission === "granted") new Notification(candidate.title, { body: `Começa às ${formatTime(new Date(candidate.start).getHours() * 60 + new Date(candidate.start).getMinutes())}`, icon: assetUrl("icons/icon-192.svg"), tag: candidate.id });
    else {
      const node = document.createElement("div");
      node.className = "callout";
      node.textContent = `Lembrete: ${candidate.title}`;
      $("#reminder-layer").append(node);
      setTimeout(() => node.remove(), 12000);
    }
    localStorage.setItem(firedKey, JSON.stringify([...fired].slice(-200)));
  }
}

let installPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => { event.preventDefault(); installPrompt = event; });

document.addEventListener("click", async (event) => {
  const tab = event.target.closest("[data-view]");
  if (tab) { state.view = tab.dataset.view; render(); return; }
  const actionNode = event.target.closest("[data-action]");
  if (!actionNode) return;
  const { action, id } = actionNode.dataset;
  if (action === "today") state.date = todayIso();
  else if (action === "prev-day") state.date = dateOffset(state.date, -1);
  else if (action === "next-day") state.date = dateOffset(state.date, 1);
  else if (action === "prev-week") state.date = dateOffset(state.date, -7);
  else if (action === "next-week") state.date = dateOffset(state.date, 7);
  else if (action === "open-date") { state.date = actionNode.dataset.date; state.view = "day"; }
  else if (action === "new-routine") { editRoutine(); return; }
  else if (action === "edit-routine") { editRoutine(state.data.routine.find((item) => item.id === id)); return; }
  else if (action === "delete-routine") {
    const item = state.data.routine.find((entry) => entry.id === id);
    if (item && confirm(`Apagar “${item.title}” da sua rotina?`)) { state.data.routine = state.data.routine.filter((entry) => entry.id !== id); persist(); }
  } else if (action === "edit-event") { editEvent(state.data.events.find((item) => item.id === id)); return; }
  else if (action === "delete-event") {
    const item = state.data.events.find((entry) => entry.id === id);
    if (item && confirm(`Apagar o evento “${item.title}”?`)) { state.data.events = state.data.events.filter((entry) => entry.id !== id); persist(); }
  } else if (action === "toggle-past") { state.showPast = !state.showPast; }
  else if (action === "open-account") { openAccount(); return; }
  else if (action === "open-config") { editConnection(); return; }
  else if (action === "enable-push") { await enablePush(); return; }
  else if (action === "disable-push") { await disablePush(); return; }
  else if (action === "sign-out") { await signOut(); return; }
  else if (action === "export") { exportBackup(); return; }
  else if (action === "install") {
    if (installPrompt) { await installPrompt.prompt(); installPrompt = null; }
    else toast("Use o menu do navegador para adicionar este app à tela inicial.");
    return;
  }
  render();
});

$("#add-button").addEventListener("click", () => editEvent());
$("#settings-button").addEventListener("click", () => { state.view = "settings"; render(); });
main.addEventListener("change", async (event) => {
  if (event.target.id === "theme-setting") {
    state.data.settings.theme = event.target.value;
    document.documentElement.dataset.theme = event.target.value === "system" ? "" : event.target.value;
    persist();
  } else if (event.target.id === "notifications-setting" && event.target.checked) await requestNotifications();
  else if (event.target.id === "notifications-setting" && !event.target.checked) {
    state.data.settings.notifications = false; persist();
  } else if (event.target.id === "import-file" && event.target.files[0]) importBackup(event.target.files[0]);
});
window.addEventListener("online", () => {
  if (state.session) syncData();
  toast("Conexão restaurada. Sincronizando alterações.");
});
window.addEventListener("offline", () => toast("Você está offline. Suas alterações ficam salvas neste aparelho."));

function boot() {
  try { state.config = JSON.parse(localStorage.getItem(configKey()) || "null") || DEFAULT_SUPABASE_CONFIG; } catch { state.config = DEFAULT_SUPABASE_CONFIG; }
  try { state.session = JSON.parse(localStorage.getItem(sessionKey()) || "null"); } catch { state.session = null; }
  state.account = state.session?.user?.id || null;
  state.data = loadLocal();
  document.documentElement.dataset.theme = state.data.settings.theme === "system" ? "" : state.data.settings.theme;
  render();
  if (state.session) {
    const expiresAt = state.session.expires_at || 0;
    if (expiresAt && expiresAt * 1000 < Date.now() + 60000) refreshSession().then(syncData);
    else syncData();
  }
  handleAuthRedirect();
  setInterval(maybeNotify, 30000);
  maybeNotify();
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register(assetUrl("sw.js"))
      .then(async (registration) => {
        state.serviceWorkerRegistration = registration;
        if ("PushManager" in window) state.pushSubscription = await registration.pushManager.getSubscription();
        if (state.view === "settings") renderSettings();
      })
      .catch((error) => console.error("Não foi possível registrar o service worker.", error));
  }
}

boot();
