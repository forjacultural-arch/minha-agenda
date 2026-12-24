const encoder = new TextEncoder();
const ALLOWED_PUSH_HOSTS = [
  "fcm.googleapis.com",
  "updates.push.services.mozilla.com",
  "web.push.apple.com",
  "notify.windows.com",
  "push.samsung.com",
];

type AgendaEvent = {
  id: string;
  title: string;
  date: string;
  start: string;
  end: string;
  notify?: boolean;
  reminder?: number;
  pauseRoutine?: boolean;
};

type RoutineItem = {
  id: string;
  title: string;
  days: number[];
  start: string;
  end: string;
  effectiveDate?: string;
  active?: boolean;
  notify?: boolean;
  reminder?: number;
};

type Agenda = {
  settings?: { notifications?: boolean };
  events?: AgendaEvent[];
  routine?: RoutineItem[];
};

type PushSubscriptionRow = {
  user_id: string;
  endpoint: string;
  subscription: {
    endpoint?: string;
    keys?: { p256dh?: string; auth?: string };
  };
  timezone: string;
};

type ScheduleCandidate = {
  occurrenceKey: string;
  title: string;
  start: number;
  reminder: number;
};

type Interval = { start: number; end: number };
type TimedEvent = Omit<AgendaEvent, "start" | "end"> & Interval;

function b64urlDecode(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64 + "=".repeat((4 - base64.length % 4) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
}

function b64urlEncode(value: Uint8Array): string {
  let binary = "";
  for (const byte of value) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function concatenate(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

async function hmac(keyBytes: Uint8Array, value: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, value));
}

async function hkdfExpand(prk: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const blocks: Uint8Array[] = [];
  let previous = new Uint8Array();
  let size = 0;
  for (let counter = 1; size < length; counter++) {
    previous = await hmac(prk, concatenate(previous, info, Uint8Array.of(counter)));
    blocks.push(previous);
    size += previous.length;
  }
  return concatenate(...blocks).slice(0, length);
}

async function hkdfExtract(salt: Uint8Array, input: Uint8Array): Promise<Uint8Array> {
  return hmac(salt, input);
}

async function encryptPushPayload(payload: Uint8Array, subscription: PushSubscriptionRow["subscription"]): Promise<Uint8Array> {
  const keys = subscription.keys;
  if (!keys?.p256dh || !keys.auth) throw new Error("Inscrição push sem chaves válidas.");
  const userPublicKey = b64urlDecode(keys.p256dh);
  const authSecret = b64urlDecode(keys.auth);
  if (userPublicKey.length !== 65 || authSecret.length !== 16) throw new Error("Tamanho inválido das chaves da inscrição push.");

  const ephemeral = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublicKey = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", userPublicKey, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, ephemeral.privateKey, 256));

  const keyInfo = concatenate(encoder.encode("WebPush: info\0"), userPublicKey, asPublicKey);
  const inputKeyMaterial = await hkdfExpand(await hkdfExtract(authSecret, sharedSecret), keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdfExtract(salt, inputKeyMaterial);
  const contentKey = await hkdfExpand(prk, encoder.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdfExpand(prk, encoder.encode("Content-Encoding: nonce\0"), 12);
  const plaintext = concatenate(payload, Uint8Array.of(2));
  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["encrypt"]);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, tagLength: 128 }, aesKey, plaintext));

  const header = new Uint8Array(16 + 4 + 1 + asPublicKey.length);
  header.set(salt);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicKey.length;
  header.set(asPublicKey, 21);
  return concatenate(header, ciphertext);
}

function validPushEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    return ALLOWED_PUSH_HOSTS.some((host) => url.hostname === host || url.hostname.endsWith(`.${host}`));
  } catch {
    return false;
  }
}

async function vapidAuthorization(endpoint: string): Promise<string> {
  const publicKeyBytes = b64urlDecode(requiredEnv("VAPID_PUBLIC_KEY"));
  if (publicKeyBytes.length !== 65 || publicKeyBytes[0] !== 4) throw new Error("VAPID_PUBLIC_KEY deve ser uma chave P-256 pública em base64url.");
  const x = b64urlEncode(publicKeyBytes.slice(1, 33));
  const y = b64urlEncode(publicKeyBytes.slice(33, 65));
  const d = requiredEnv("VAPID_PRIVATE_KEY");
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    { kty: "EC", crv: "P-256", x, y, d, ext: true, key_ops: ["sign"] },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  const header = b64urlEncode(encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 60 * 60,
    sub: requiredEnv("VAPID_SUBJECT"),
  })));
  const unsigned = `${header}.${claims}`;
  const signature = new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    privateKey,
    encoder.encode(unsigned),
  ));
  return `vapid t=${unsigned}.${b64urlEncode(signature)}, k=${requiredEnv("VAPID_PUBLIC_KEY")}`;
}

async function sendPush(row: PushSubscriptionRow, payload: Uint8Array): Promise<Response> {
  if (!validPushEndpoint(row.endpoint)) throw new Error("Host de inscrição push não permitido.");
  const body = await encryptPushPayload(payload, row.subscription);
  return fetch(row.endpoint, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: await vapidAuthorization(row.endpoint),
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      "TTL": "86400",
      "Urgency": "normal",
    },
    body,
  });
}

function dateOffset(date: string, offset: number): string {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day + offset));
  return `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`;
}

function dateAt(timestamp: number, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function dateParts(date: string): [number, number, number] {
  return date.split("-").map(Number) as [number, number, number];
}

function weekdayFor(date: string): number {
  const [year, month, day] = dateParts(date);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay() || 7;
}

function localTimeParts(timestamp: number, timezone: string): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(timestamp);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return { date: `${values.year}-${values.month}-${values.day}`, hour: Number(values.hour), minute: Number(values.minute) };
}

function zonedTimeToEpoch(date: string, time: string, timezone: string): number {
  const [year, month, day] = dateParts(date);
  const [hour, minute] = time.split(":").map(Number);
  const target = Date.UTC(year, month - 1, day, hour, minute);
  let estimate = target;
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = localTimeParts(estimate, timezone);
    const [localYear, localMonth, localDay] = dateParts(parts.date);
    const actual = Date.UTC(localYear, localMonth - 1, localDay, parts.hour, parts.minute);
    const adjustment = target - actual;
    estimate += adjustment;
    if (adjustment === 0) break;
  }
  return estimate;
}

function timeValue(value: string): number {
  const [hour, minute] = value.split(":").map(Number);
  return hour * 60 + minute;
}

function intervalFor(date: string, startTime: string, endTime: string, timezone: string): Interval {
  const start = zonedTimeToEpoch(date, startTime, timezone);
  const endDate = timeValue(endTime) <= timeValue(startTime) ? dateOffset(date, 1) : date;
  return { start, end: zonedTimeToEpoch(endDate, endTime, timezone) };
}

function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && a.end > b.start;
}

function reminderMinutes(value: number | undefined): number {
  return [0, 5, 10, 15, 30].includes(Number(value)) ? Number(value) : 0;
}

function activeParts(occurrence: Interval, events: TimedEvent[]): Array<Interval & { paused?: boolean }> {
  const pauses = events.filter((event) => event.pauseRoutine === true && overlaps(occurrence, event))
    .map((event) => ({ start: Math.max(occurrence.start, event.start), end: Math.min(occurrence.end, event.end) }))
    .sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const pause of pauses) {
    const last = merged.at(-1);
    if (last && pause.start <= last.end) last.end = Math.max(last.end, pause.end);
    else merged.push({ ...pause });
  }
  const parts: Array<Interval & { paused?: boolean }> = [];
  let cursor = occurrence.start;
  for (const pause of merged) {
    if (cursor < pause.start) parts.push({ start: cursor, end: pause.start });
    parts.push({ ...pause, paused: true });
    cursor = Math.max(cursor, pause.end);
  }
  if (cursor < occurrence.end) parts.push({ start: cursor, end: occurrence.end });
  return parts;
}

function timezoneHasTriggerInPause(trigger: number, occurrence: Interval, events: TimedEvent[]): boolean {
  return events.some((event) => event.pauseRoutine === true &&
    overlaps(occurrence, event) && event.start <= trigger && trigger < event.end);
}

function due(trigger: number, now: number): boolean {
  return trigger <= now && now - trigger < 3 * 60 * 1000;
}

function timeLabel(timestamp: number, timezone: string): string {
  return new Intl.DateTimeFormat("pt-BR", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(timestamp);
}

function candidatesFor(agenda: Agenda, timezone: string, now: number): ScheduleCandidate[] {
  if (!agenda.settings?.notifications) return [];
  const candidates: ScheduleCandidate[] = [];
  const events: TimedEvent[] = (agenda.events || []).map((event) => ({
    id: event.id,
    title: event.title,
    date: event.date,
    notify: event.notify,
    reminder: event.reminder,
    pauseRoutine: event.pauseRoutine,
    ...intervalFor(event.date, event.start, event.end, timezone),
  }));

  for (const event of events) {
    if (!event.notify) continue;
    const reminder = reminderMinutes(event.reminder);
    const trigger = event.start - reminder * 60000;
    if (due(trigger, now)) candidates.push({
      occurrenceKey: `event:${event.id}:${event.date}`,
      title: String(event.title || "Evento").slice(0, 90),
      start: event.start,
      reminder,
    });
  }

  const localToday = dateAt(now, timezone);
  const seen = new Set<string>();
  for (const offset of [-1, 0, 1]) {
    const occurrenceDate = dateOffset(localToday, offset);
    for (const item of agenda.routine || []) {
      if (!item.active || !item.notify || !Array.isArray(item.days) ||
        !item.days.includes(weekdayFor(occurrenceDate)) ||
        (item.effectiveDate && occurrenceDate < item.effectiveDate)) continue;
      const occurrence = intervalFor(occurrenceDate, item.start, item.end, timezone);
      const parts = activeParts(occurrence, events);
      for (const part of parts) {
        if (part.paused) continue;
        const key = `${item.id}:${part.start}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const reminder = reminderMinutes(item.reminder);
        let trigger = part.start - reminder * 60000;
        if (timezoneHasTriggerInPause(trigger, occurrence, events)) trigger = part.start;
        if (due(trigger, now)) candidates.push({
          occurrenceKey: `routine:${item.id}:${part.start}`,
          title: String(item.title || "Rotina").slice(0, 90),
          start: part.start,
          reminder,
        });
      }
    }
  }
  return candidates;
}

function requiredEnv(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Secret de ambiente ausente: ${name}.`);
  return value;
}

function constantTimeEqual(left: string, right: string): boolean {
  const a = encoder.encode(left);
  const b = encoder.encode(right);
  let difference = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index++) difference |= (a[index] || 0) ^ (b[index] || 0);
  return difference === 0;
}

function restHeaders(serviceKey: string, extra: Record<string, string> = {}): HeadersInit {
  return { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json", ...extra };
}

async function restRequest(path: string, init: RequestInit = {}): Promise<Response> {
  const base = requiredEnv("SUPABASE_URL").replace(/\/+$/, "");
  return fetch(`${base}/rest/v1/${path}`, {
    ...init,
    headers: restHeaders(requiredEnv("SUPABASE_SERVICE_ROLE_KEY"), init.headers as Record<string, string> || {}),
  });
}

async function deliveryKey(userId: string, endpoint: string, occurrenceKey: string): Promise<string> {
  const input = encoder.encode(`${userId}\0${endpoint}\0${occurrenceKey}`);
  return b64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", input)));
}

async function claimDelivery(userId: string, endpoint: string, occurrenceKey: string): Promise<string | null> {
  const key = await deliveryKey(userId, endpoint, occurrenceKey);
  const response = await restRequest("push_deliveries?on_conflict=delivery_key", {
    method: "POST",
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({ delivery_key: key, user_id: userId }),
  });
  if (!response.ok) throw new Error(`Não foi possível registrar o lembrete (${response.status}).`);
  const rows = await response.json();
  return Array.isArray(rows) && rows.length ? key : null;
}

async function releaseDelivery(key: string): Promise<void> {
  const response = await restRequest(`push_deliveries?delivery_key=eq.${encodeURIComponent(key)}`, { method: "DELETE" });
  if (!response.ok) throw new Error(`Não foi possível liberar o lembrete para nova tentativa (${response.status}).`);
}

async function removeSubscription(endpoint: string): Promise<void> {
  const response = await restRequest(`push_subscriptions?endpoint=eq.${encodeURIComponent(endpoint)}`, { method: "DELETE" });
  if (!response.ok) throw new Error(`Não foi possível remover uma inscrição push inválida (${response.status}).`);
}

async function listAgendaRows(): Promise<Array<{ user_id: string; data: Agenda }>> {
  const response = await restRequest("agenda_data?select=user_id,data");
  if (!response.ok) throw new Error(`Não foi possível consultar agendas (${response.status}).`);
  return await response.json();
}

async function listSubscriptions(): Promise<PushSubscriptionRow[]> {
  const response = await restRequest("push_subscriptions?select=user_id,endpoint,subscription,timezone");
  if (!response.ok) throw new Error(`Não foi possível consultar inscrições push (${response.status}).`);
  return await response.json();
}

async function handleRequest(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  if (!constantTimeEqual(request.headers.get("x-cron-secret") || "", requiredEnv("CRON_SECRET"))) {
    return new Response("Unauthorized", { status: 401 });
  }

  const [agendas, subscriptions] = await Promise.all([listAgendaRows(), listSubscriptions()]);
  const agendaByUser = new Map(agendas.map((row) => [row.user_id, row.data]));
  const counts = { subscriptions: subscriptions.length, sent: 0, skipped: 0, failed: 0 };
  const now = Date.now();

  for (const subscription of subscriptions) {
    if (!validPushEndpoint(subscription.endpoint) || subscription.subscription.endpoint !== subscription.endpoint) {
      counts.skipped++;
      console.error("Inscrição push inválida ignorada.");
      continue;
    }
    const agenda = agendaByUser.get(subscription.user_id);
    if (!agenda?.settings?.notifications) { counts.skipped++; continue; }

    let candidates: ScheduleCandidate[];
    try {
      candidates = candidatesFor(agenda, subscription.timezone || "UTC", now);
    } catch (error) {
      counts.failed++;
      console.error("Falha ao calcular os lembretes de uma inscrição.", error);
      continue;
    }

    for (const candidate of candidates) {
      let delivery: string | null;
      try {
        delivery = await claimDelivery(subscription.user_id, subscription.endpoint, candidate.occurrenceKey);
      } catch (error) {
        counts.failed++;
        console.error("Falha ao deduplicar um lembrete.", error);
        continue;
      }
      if (!delivery) { counts.skipped++; continue; }

      const payload = encoder.encode(JSON.stringify({
        title: candidate.title,
        body: `Começa às ${timeLabel(candidate.start, subscription.timezone || "UTC")}`,
        tag: `agenda-${delivery.slice(0, 32)}`,
      }));
      try {
        const response = await sendPush(subscription, payload);
        if (response.status === 404 || response.status === 410) {
          await removeSubscription(subscription.endpoint);
          counts.skipped++;
        } else if (!response.ok) {
          await releaseDelivery(delivery);
          counts.failed++;
          console.error(`Provedor push respondeu ${response.status}.`);
        } else counts.sent++;
      } catch (error) {
        await releaseDelivery(delivery);
        counts.failed++;
        console.error("Falha ao enviar uma notificação push.", error);
      }
    }
  }

  return new Response(JSON.stringify(counts), { headers: { "Content-Type": "application/json" } });
}

if (typeof Deno !== "undefined") Deno.serve((request) => handleRequest(request));

export { candidatesFor, encryptPushPayload, validPushEndpoint, vapidAuthorization, zonedTimeToEpoch };
