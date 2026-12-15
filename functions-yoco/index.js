// LuminaX – Yoco card payments (website only; the Play app uses Google Play Billing).
// Premium is sold as prepaid time: paying adds 1 month or 1 year on top of any time left.
const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret } = require("firebase-functions/params");
const admin = require("firebase-admin");
const crypto = require("crypto");

admin.initializeApp();
const db = admin.firestore();

const YOCO_SECRET_KEY = defineSecret("YOCO_SECRET_KEY");
const YOCO_WEBHOOK_SECRET = defineSecret("YOCO_WEBHOOK_SECRET");

// Prices in cents (ZAR). Keep in step with PRICE in public/index.html.
const PLANS = {
  monthly: { amount: 7999, months: 1, label: "LuminaX Premium – 1 month" },
  yearly: { amount: 59999, months: 12, label: "LuminaX Premium – 1 year" },
};
// Pages Yoco may send people back to after paying.
const ALLOWED_ORIGINS = ["https://lumina-cycle.web.app", "https://lumina-cycle.firebaseapp.com", "https://petal-f7d76.web.app", "https://petal-f7d76.firebaseapp.com"];

const billingRef = (uid) => db.doc(`data/users/${uid}/billing`);

function backUrl(returnUrl, flag) {
  let u;
  try { u = new URL(returnUrl); } catch (_) { u = new URL(ALLOWED_ORIGINS[0] + "/"); }
  if (!ALLOWED_ORIGINS.includes(u.origin)) u = new URL(ALLOWED_ORIGINS[0] + "/");
  u.hash = "";
  u.searchParams.delete("paid"); u.searchParams.delete("cancelled");
  if (flag) u.searchParams.set(flag, "1");
  return u.toString();
}

// Step 1: the app asks for a payment page.
exports.yocoCheckout = onCall({ region: "us-central1", secrets: [YOCO_SECRET_KEY] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const planKey = req.data && req.data.plan === "yearly" ? "yearly" : "monthly";
  const plan = PLANS[planKey];
  const uid = req.auth.uid;
  const r = await fetch("https://payments.yoco.com/api/checkouts", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${YOCO_SECRET_KEY.value().trim()}`,
      "Idempotency-Key": crypto.randomUUID(),
    },
    body: JSON.stringify({
      amount: plan.amount,
      currency: "ZAR",
      successUrl: backUrl(req.data && req.data.returnUrl, "paid"),
      cancelUrl: backUrl(req.data && req.data.returnUrl, "cancelled"),
      failureUrl: backUrl(req.data && req.data.returnUrl, "cancelled"),
      metadata: { uid, plan: planKey, product: plan.label },
    }),
  });
  const out = await r.json().catch(() => ({}));
  if (!r.ok || !out.id || !out.redirectUrl) {
    console.error("Yoco checkout failed", r.status, out);
    throw new HttpsError("unavailable", "Couldn't open the payment page. Try again in a minute.");
  }
  await db.doc(`yocoCheckouts/${out.id}`).set({
    uid, plan: planKey, amount: plan.amount, status: "pending",
    created: admin.firestore.FieldValue.serverTimestamp(),
  });
  return { url: out.redirectUrl, id: out.id };
});

// Checks Yoco's signature (Standard Webhooks: HMAC-SHA256 over "id.timestamp.body").
function validSignature(req, secret) {
  const id = req.get("webhook-id"), ts = req.get("webhook-timestamp"), sigs = req.get("webhook-signature") || "";
  if (!id || !ts || !req.rawBody) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // older than 5 minutes
  const key = Buffer.from(secret.trim().replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.${req.rawBody.toString("utf8")}`).digest();
  return sigs.split(" ").some((part) => {
    const given = Buffer.from((part.split(",")[1] || ""), "base64");
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

function addMonths(date, months) {
  const d = new Date(date.getTime());
  const day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() + months);
  if (d.getUTCDate() < day) d.setUTCDate(0); // e.g. 31 Jan + 1 month = 28/29 Feb
  return d;
}

// Adds the paid time to the account once per checkout (safe to call again).
async function applyPayment(checkoutId, paymentId, amount) {
  const coRef = db.doc(`yocoCheckouts/${checkoutId}`);
  return db.runTransaction(async (tx) => {
    const co = await tx.get(coRef);
    if (!co.exists) throw new Error("unknown checkout " + checkoutId);
    const c = co.data();
    if (c.status === "paid") return { already: true, uid: c.uid };
    if (typeof amount === "number" && amount !== c.amount) throw new Error(`amount mismatch ${amount} vs ${c.amount}`);
    const bRef = billingRef(c.uid);
    const b = await tx.get(bRef);
    const cur = b.exists && b.data().paidUntil ? new Date(b.data().paidUntil) : null;
    const start = cur && cur.getTime() > Date.now() ? cur : new Date();
    const paidUntil = addMonths(start, PLANS[c.plan].months).toISOString();
    tx.set(bRef, {
      provider: "yoco", plan: c.plan, paidUntil, status: "active",
      lastPayment: { checkoutId, paymentId: paymentId || null, amount: c.amount, at: new Date().toISOString() },
    }, { merge: true });
    tx.update(coRef, { status: "paid", paymentId: paymentId || null, paidAt: admin.firestore.FieldValue.serverTimestamp() });
    return { applied: true, uid: c.uid, paidUntil };
  });
}

// Step 2: after paying (and every time the app opens with an unfinished payment) the app
// asks us to check its recent checkouts with Yoco directly. No webhook needed.
exports.yocoConfirm = onCall({ region: "us-central1", secrets: [YOCO_SECRET_KEY] }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Sign in first.");
  const uid = req.auth.uid;
  const snap = await db.collection("yocoCheckouts").where("uid", "==", uid).where("status", "==", "pending").get();
  const weekAgo = Date.now() - 7 * 864e5;
  let applied = 0, pending = 0;
  for (const d of snap.docs) {
    const created = d.data().created && d.data().created.toMillis ? d.data().created.toMillis() : Date.now();
    const r = await fetch(`https://payments.yoco.com/api/checkouts/${encodeURIComponent(d.id)}`, {
      headers: { Authorization: `Bearer ${YOCO_SECRET_KEY.value().trim()}` },
    });
    const co = await r.json().catch(() => ({}));
    if (r.ok && co.status === "completed") {
      try { const res = await applyPayment(d.id, co.paymentId, typeof co.amount === "number" ? co.amount : undefined); if (res.applied) applied++; }
      catch (e) { console.error("yocoConfirm", d.id, e.message); }
    } else if (created < weekAgo) {
      await d.ref.update({ status: "abandoned" }); // never paid – stop checking it
    } else {
      pending++;
      if (!r.ok) console.warn("Yoco checkout lookup", d.id, r.status, co);
    }
  }
  const b = await billingRef(uid).get();
  return { applied, pending, paidUntil: b.exists ? b.data().paidUntil || null : null };
});

// Optional: Yoco can also push confirmations here if a webhook is registered for this key.
exports.yocoWebhook = onRequest({ region: "us-central1", secrets: [YOCO_WEBHOOK_SECRET] }, async (req, res) => {
  if (req.method !== "POST") { res.status(405).send("POST only"); return; }
  if (!/^whsec_/.test(YOCO_WEBHOOK_SECRET.value().trim()) || !validSignature(req, YOCO_WEBHOOK_SECRET.value())) { console.warn("Bad signature"); res.status(403).send("Bad signature"); return; }
  const ev = req.body || {};
  if (ev.type !== "payment.succeeded") { res.status(200).send("ignored"); return; }
  const p = ev.payload || {};
  const checkoutId = (p.metadata && p.metadata.checkoutId) || "";
  if (!checkoutId) { res.status(200).send("no checkout"); return; }
  try {
    await applyPayment(checkoutId, p.id, typeof p.amount === "number" ? p.amount : undefined);
    res.status(200).send("ok");
  } catch (e) {
    console.error("Yoco webhook", e);
    // Unknown checkout or wrong amount: nothing to retry – check Functions → Logs.
    if (/unknown checkout|amount mismatch/.test(String(e && e.message))) { res.status(200).send("not applied"); return; }
    res.status(500).send("error"); // a temporary problem – Yoco will retry
  }
});
