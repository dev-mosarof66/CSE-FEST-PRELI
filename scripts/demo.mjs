// Demo walkthrough for the video: sends real requests to the deployed API and prints each answer.
//   node scripts/demo.mjs            interactive: shows the next step, Enter sends it, q quits
//   AUTO=1 node scripts/demo.mjs     no pauses (use once before recording to warm the API)
//   BASE_URL=http://localhost:3000 node scripts/demo.mjs
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const BASE = (process.env.BASE_URL || 'https://team-reelism.onrender.com').replace(/\/$/, '');
const AUTO = process.env.AUTO === '1';
const night = JSON.parse(readFileSync(new URL('../fixtures/night0.json', import.meta.url), 'utf8'));
const session = 'S-DEMO-' + Date.now();
const events = night.deliveries.map((d) => ({ ...d.event, session_id: session }));

const rl = createInterface({ input: process.stdin, output: process.stdout });
let inputClosed = false;
rl.on('close', () => { inputClosed = true; });
// Interactive prompt: names the next step, Enter sends it, q quits.
const pause = (next) => {
  if (AUTO) return Promise.resolve();
  if (inputClosed) { console.log('\nInput closed. Stopped.'); process.exit(0); }
  return new Promise((resolve) => {
    rl.question(`\n>> Next: ${next}\n   Press Enter to send, or q then Enter to quit: `, (answer) => {
      if (answer.trim().toLowerCase() === 'q') {
        console.log('Stopped.');
        rl.close();
        process.exit(0);
      }
      resolve();
    });
  });
};
const line = '='.repeat(78);

async function step(title, note, method, path, body, show) {
  await pause(title);
  console.log(`\n${line}\n${title}\n${line}`);
  if (note) console.log(note + '\n');
  console.log(`> ${method} ${BASE}${path}`);
  if (show) console.log(typeof show === 'string' ? show : JSON.stringify(show, null, 2));
  const t = Date.now();
  const res = await fetch(BASE + path, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  const json = await res.json();
  console.log(`\n< ${res.status}  (${Date.now() - t} ms)`);
  console.log(JSON.stringify(json, null, 2));
}

const [start, login1, login2, simSwap, rulesUpdate, transfer, end] = events;
const ruleTexts = (rs) => rs.rules.map((r) => `  ${r.id}: "${r.text}"`).join('\n');
const brief = (e) => ({ session_id: e.session_id, seq: e.seq, type: e.type, ts: e.ts });

console.log(`Night Watch demo against ${BASE}\nsession_id = ${session}`);

await step('1. Health check', 'The service is live.', 'GET', '/health');

await step(
  '2. SESSION_START: a night begins',
  'One account with 80,000 Taka, and one fraud rule written in plain English.\nThe AI compiler turns the sentence into a structured condition.\n\nRule text:\n' + ruleTexts(start.config.rules),
  'POST', '/decide', start,
  { ...brief(start), config: { accounts: start.config.accounts, hold_capacity_per_hour: start.config.hold_capacity_per_hour, rules: '(the English rule above)' } },
);

await step('3. LOGIN: first failed login', 'Not a money event, so the answer is an acknowledgement. The service remembers it.', 'POST', '/decide', login1,
  { ...brief(login1), success: login1.success, device_id: login1.device_id, geo: login1.geo });

await pause('4. SIM_SWAP (seq 4) arrives before the second failed login (seq 3)');
console.log(`\n${line}\n4. SIM_SWAP (seq 4) arrives before the second failed login (seq 3)\n${line}`);
console.log('Events can arrive out of order. The service holds seq 4 until seq 3 is in, then answers both in order.');
{
  // seq 4 first, then seq 3 a moment later: both answers come back once seq 3 is in.
  const send = (e) => fetch(BASE + '/decide', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(e) })
    .then(async (r) => ({ status: r.status, json: await r.json() }));
  const t = Date.now();
  const p4 = send(simSwap);
  await new Promise((r) => setTimeout(r, 400));
  const p3 = send(login2);
  const [r4, r3] = await Promise.all([p4, p3]);
    console.log(`seq 4 SIM_SWAP sent first, seq 3 LOGIN sent 400 ms later. Both answered after ${Date.now() - t} ms, in order:`);
  console.log(`\n< seq 3 LOGIN    ${r3.status}  ${JSON.stringify(r3.json)}`);
  console.log(`< seq 4 SIM_SWAP ${r4.status}  ${JSON.stringify(r4.json)}`);
}

await step(
  '5. RULES_UPDATE: two new English rules',
  'The rules change in the middle of the night. Both sentences are compiled by the AI.\n\nRule texts:\n' + ruleTexts(rulesUpdate.rules),
  'POST', '/decide', rulesUpdate, { ...brief(rulesUpdate), rules: '(the two English rules above)' },
);

await step(
  '6. TRANSFER: the decision',
  '15,000 Taka to a payee this customer has never paid, 15 minutes after a SIM swap and two failed logins.',
  'POST', '/decide', transfer,
  { ...brief(transfer), account_id: transfer.account_id, amount: transfer.amount, memo: transfer.memo, counterparty: transfer.counterparty },
);

await step('7. Duplicate delivery of the same transfer', 'The same event again. The stored answer comes back and the money is not reserved twice.',
  'POST', '/decide', transfer, '(identical body to step 6)');

await step('8. Same seq, different amount', 'Seq 6 again, but the amount is now 99,999. Rejected with 409.',
  'POST', '/decide', { ...transfer, amount: 99999 }, { ...brief(transfer), amount: 99999 });

await step('9. Broken JSON', 'Bad input gets the exact error code from the specification, never a 500.', 'POST', '/decide', '{bad', '{bad');

await step('10. SESSION_END: the night closes', '', 'POST', '/decide', end, brief(end));

console.log(`\n${line}\nDone. Live API: ${BASE}\n${line}`);
rl.close();
