import assert from "node:assert/strict";
import test from "node:test";
import { candidatesFor, encryptPushPayload, validPushEndpoint, vapidAuthorization, zonedTimeToEpoch } from "../supabase/functions/send-reminders/index.ts";

const timezone = "America/Sao_Paulo";
const date = "2026-12-21";
const at = (day, time) => zonedTimeToEpoch(day, time, timezone);
const baseAgenda = (routine, events = []) => ({
  settings: { notifications: true },
  routine,
  events,
});
const routine = (id, start, end, reminder = 0) => ({
  id, title: id, days: [1], start, end, active: true, notify: true, reminder,
});
const pause = (id, dateValue, start, end) => ({
  id, title: id, date: dateValue, start, end, pauseRoutine: true, notify: false,
});

test("pausa trechos sobrepostos e retoma a rotina no fim do evento", () => {
  const agenda = baseAgenda(
    [routine("treino", "08:00", "09:00"), routine("almoco", "12:30", "13:20", 10)],
    [pause("consulta", date, "08:30", "12:45")],
  );

  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "08:00")).map((item) => item.occurrenceKey), ["routine:treino:" + at(date, "08:00")]);
  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "12:35")).map((item) => item.occurrenceKey), []);
  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "12:45")).map((item) => item.occurrenceKey), ["routine:almoco:" + at(date, "12:45")]);
});

test("une eventos sobrepostos e não notifica um item totalmente pausado", () => {
  const agenda = baseAgenda(
    [routine("leitura", "08:00", "09:00")],
    [pause("evento-a", date, "08:30", "08:45"), pause("evento-b", date, "08:40", "09:30")],
  );

  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "08:00")).map((item) => item.occurrenceKey), ["routine:leitura:" + at(date, "08:00")]);
  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "08:50")).map((item) => item.occurrenceKey), []);
});

test("considera rotina e evento que atravessam a meia-noite", () => {
  const nextDate = "2026-12-22";
  const agenda = baseAgenda(
    [routine("fechamento", "23:55", "00:25", 10)],
    [pause("evento-madrugada", nextDate, "00:00", "00:15")],
  );

  assert.deepEqual(candidatesFor(agenda, timezone, at(nextDate, "00:05")).map((item) => item.occurrenceKey), []);
  assert.deepEqual(candidatesFor(agenda, timezone, at(nextDate, "00:15")).map((item) => item.occurrenceKey), ["routine:fechamento:" + at(nextDate, "00:15")]);
});

test("envia lembrete de evento no horário de antecedência escolhido", () => {
  const agenda = baseAgenda([], [{
    id: "consulta", title: "Consulta", date, start: "10:00", end: "10:30",
    notify: true, reminder: 5, pauseRoutine: false,
  }]);

  assert.deepEqual(candidatesFor(agenda, timezone, at(date, "09:55")).map((item) => item.occurrenceKey), ["event:consulta:" + date]);
  assert.deepEqual(candidatesFor({ ...agenda, settings: { notifications: false } }, timezone, at(date, "09:55")), []);
});

test("só aceita endpoints HTTPS de provedores push conhecidos", () => {
  assert.equal(validPushEndpoint("https://fcm.googleapis.com/fcm/send/example"), true);
  assert.equal(validPushEndpoint("http://fcm.googleapis.com/fcm/send/example"), false);
  assert.equal(validPushEndpoint("https://127.0.0.1/private"), false);
});

test("cifra um payload Web Push que o aparelho inscrito consegue decifrar", async () => {
  const recipient = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const recipientPublic = new Uint8Array(await crypto.subtle.exportKey("raw", recipient.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const subscription = {
    endpoint: "https://fcm.googleapis.com/fcm/send/example",
    keys: { p256dh: Buffer.from(recipientPublic).toString("base64url"), auth: Buffer.from(auth).toString("base64url") },
  };
  const payload = new TextEncoder().encode('{"title":"Teste"}');
  const body = await encryptPushPayload(payload, subscription);
  const salt = body.slice(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(16, false);
  const keyLength = body[20];
  const senderPublic = body.slice(21, 21 + keyLength);
  assert.equal(recordSize, 4096);
  assert.equal(keyLength, 65);

  const senderKey = await crypto.subtle.importKey("raw", senderPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: senderKey }, recipient.privateKey, 256));
  const info = new TextEncoder().encode("WebPush: info\0");
  const keyInfo = Buffer.concat([info, Buffer.from(recipientPublic), Buffer.from(senderPublic)]);
  const hmac = async (keyBytes, value) => {
    const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return new Uint8Array(await crypto.subtle.sign("HMAC", key, value));
  };
  const expand = async (prk, label, length) => {
    const value = Buffer.from(label);
    const block = await hmac(prk, Buffer.concat([value, Buffer.from([1])]));
    return block.slice(0, length);
  };
  const inputKeyMaterial = await expand(await hmac(auth, shared), keyInfo, 32);
  const prk = await hmac(salt, inputKeyMaterial);
  const contentKey = await expand(prk, "Content-Encoding: aes128gcm\0", 16);
  const nonce = await expand(prk, "Content-Encoding: nonce\0", 12);
  const aesKey = await crypto.subtle.importKey("raw", contentKey, "AES-GCM", false, ["decrypt"]);
  const cleartext = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: nonce, tagLength: 128 },
    aesKey,
    body.slice(21 + keyLength),
  ));
  assert.deepEqual(cleartext.slice(0, -1), payload);
  assert.equal(cleartext.at(-1), 2);
});

test("assina o token VAPID para a origem do provedor push", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  const publicBytes = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const originalDeno = globalThis.Deno;
  const secrets = {
    VAPID_PUBLIC_KEY: Buffer.from(publicBytes).toString("base64url"),
    VAPID_PRIVATE_KEY: privateJwk.d,
    VAPID_SUBJECT: "mailto:agenda@example.com",
  };
  globalThis.Deno = { env: { get: (name) => secrets[name] } };
  try {
    const header = await vapidAuthorization("https://fcm.googleapis.com/fcm/send/example");
    const token = header.slice("vapid t=".length).split(", k=")[0];
    const [encodedHeader, encodedClaims, encodedSignature] = token.split(".");
    const publicKey = await crypto.subtle.importKey("jwk", publicJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const valid = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      Buffer.from(encodedSignature, "base64url"),
      new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`),
    );
    const claims = JSON.parse(Buffer.from(encodedClaims, "base64url").toString("utf8"));
    assert.equal(valid, true);
    assert.equal(claims.aud, "https://fcm.googleapis.com");
    assert.equal(claims.sub, "mailto:agenda@example.com");
  } finally {
    if (originalDeno === undefined) delete globalThis.Deno;
    else globalThis.Deno = originalDeno;
  }
});
