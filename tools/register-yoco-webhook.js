// Tells Yoco where to send payment confirmations, and manages existing webhooks.
//
// Register:  node tools/register-yoco-webhook.js <secret key> <yocoWebhook URL>
// List:      node tools/register-yoco-webhook.js <secret key> list
// Remove:    node tools/register-yoco-webhook.js <secret key> delete <webhook id>
const [key, cmd, arg] = process.argv.slice(2);
const API = "https://payments.yoco.com/api/webhooks";
const headers = () => ({ "Content-Type": "application/json", Authorization: `Bearer ${String(key).trim()}` });

async function call(method, url, body) {
  const r = await fetch(url, { method, headers: headers(), body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let out; try { out = text ? JSON.parse(text) : {}; } catch (_) { out = { raw: text }; }
  if (!r.ok) { console.log("Yoco said:", r.status, JSON.stringify(out)); process.exit(1); }
  return out;
}

(async () => {
  if (!key || !cmd) {
    console.log("Register:  node tools/register-yoco-webhook.js <secret key> <yocoWebhook URL>");
    console.log("List:      node tools/register-yoco-webhook.js <secret key> list");
    console.log("Remove:    node tools/register-yoco-webhook.js <secret key> delete <webhook id>");
    process.exit(1);
  }
  if (cmd === "list") {
    const out = await call("GET", API);
    const list = Array.isArray(out) ? out : out.subscriptions || out.webhooks || out.data || [];
    if (!list.length) { console.log("No webhooks registered for this key."); console.log(JSON.stringify(out)); return; }
    console.log("\nWebhooks registered for this key:\n");
    list.forEach((w) => console.log(`  id:   ${w.id}\n  name: ${w.name || "-"}\n  url:  ${w.url || w.notificationUrl || "-"}\n`));
    console.log("To remove one:  node tools/register-yoco-webhook.js <secret key> delete <id>");
    return;
  }
  if (cmd === "delete") {
    if (!arg) { console.log("Add the webhook id to remove (see 'list')."); process.exit(1); }
    await call("DELETE", `${API}/${encodeURIComponent(arg)}`);
    console.log(`Removed webhook ${arg}. Now register the LuminaX one again.`);
    return;
  }
  if (!/^https:\/\//.test(cmd)) { console.log("The second part must be 'list', 'delete' or the yocoWebhook URL."); process.exit(1); }
  const out = await call("POST", API, { name: "luminax-" + Date.now(), url: cmd });
  console.log("\nWebhook registered.\nCopy this secret now – Yoco only shows it once:\n\n  " + out.secret + "\n");
  console.log("Then run:  firebase functions:secrets:set YOCO_WEBHOOK_SECRET   (paste the secret)");
  console.log("and:       firebase deploy --only functions:yoco");
})().catch((e) => { console.log("Couldn't reach Yoco:", e.message); process.exit(1); });
