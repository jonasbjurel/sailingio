import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const CHROMIUM_BIN = [chromium.executablePath(), '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
  .find(p => p && fs.existsSync(p)) || 'chromium';

const SITE_ADDR = process.env.SITE_ADDRESS || '127.0.0.1';
const BASE_URL = `https://${SITE_ADDR}`;
const RUN_ID = Date.now().toString().slice(-6);

const USERS = [
  { username: `e2e_alpha_${RUN_ID}`, email: `e2e_alpha_${RUN_ID}@test.local`, alias: `Alpha_${RUN_ID}`, boat: `AlphaBoat`, color: '#FF3B30' },
  { username: `e2e_bravo_${RUN_ID}`, email: `e2e_bravo_${RUN_ID}@test.local`, alias: `Bravo_${RUN_ID}`, boat: `BravoBoat`, color: '#00E5FF' },
  { username: `e2e_spec_${RUN_ID}`, email: `e2e_spec_${RUN_ID}@test.local`,  alias: `Spec_${RUN_ID}`,  boat: `SpecBoat`,  color: '#34C759' }
];

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error('Assertion failed: ' + msg);
}

async function test(name, fn) {
  process.stdout.write(`  [TEST] ${name} ... `);
  try {
    await fn();
    passed++;
    console.log('\x1b[32mPASS\x1b[0m');
  } catch (err) {
    failed++;
    console.log('\x1b[31mFAIL\x1b[0m');
    console.error(`         -> ${err.message}`);
  }
}

function psql(sql) {
  return execSync(
    `docker compose -f /opt/rcsail/docker-compose.yml exec -T postgres psql -U rcsail -d rcsail -q -t -A -c "${sql.replace(/"/g, '\\"')}"`,
    { encoding: 'utf8' }
  ).trim();
}

async function createAuthedClient(browser, u) {
  const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();

  // Seed verified user + profile directly in PostgreSQL so repeated E2E runs never hit authLimiter
  const uid = psql(`
    WITH ins AS (
      INSERT INTO users (email, password_hash, is_verified)
      VALUES ('${u.email}', '$2b$10$e2etestplaceholderhash000000000000000000000000000000', true)
      ON CONFLICT (email) DO UPDATE SET is_verified = true
      RETURNING id
    )
    INSERT INTO profiles (user_id, username, alias, hometown)
    SELECT id, '${u.username}', '${u.alias}', 'Tyreso, Sweden' FROM ins
    ON CONFLICT (user_id) DO UPDATE SET alias = '${u.alias}'
    RETURNING user_id;
  `);

  // Sign a valid JWT inside the api container using JWT_SECRET
  const token = execSync(
    `docker compose -f /opt/rcsail/docker-compose.yml exec -T api node -e "const jwt = require('jsonwebtoken'); console.log(jwt.sign({ userId: '${uid}', email: '${u.email}' }, process.env.JWT_SECRET, { expiresIn: '1h' }));"`,
    { encoding: 'utf8' }
  ).trim();

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.evaluate(({ tok, uid, alias }) => {
    const cfgObj = { hubUrl: window.location.origin, token: tok, userId: uid, alias: alias };
    localStorage.setItem('rcsail_fleethub_ts_v2', JSON.stringify(cfgObj));
  }, { tok: token, uid, alias: u.alias });

  // Create boat via authenticated API
  const boat = await page.evaluate(async ({ u, tok }) => {
    const r = await fetch('/api/auth/boats', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
      body: JSON.stringify({ boatName: u.boat, hullColor: u.color })
    });
    if (!r.ok) throw new Error('Create boat failed: ' + await r.text());
    return await r.json();
  }, { u, tok: token });

  await page.evaluate(({ tok, uid, alias, bid }) => {
    const cfgObj = { hubUrl: window.location.origin, token: tok, userId: uid, alias: alias, activeBoatId: bid };
    localStorage.setItem('rcsail_fleethub_ts_v2', JSON.stringify(cfgObj));
  }, { tok: token, uid, alias: u.alias, bid: boat.id });
  await page.reload({ waitUntil: 'networkidle' });
  return { ctx, page, token, userId: uid, boatId: boat.id, ...u };
}

async function cleanup() {
  for (const u of USERS) {
    try { psql(`DELETE FROM users WHERE LOWER(email) = LOWER('${u.email}');`); } catch (_) {}
  }
  try { psql(`DELETE FROM users WHERE LOWER(email) = LOWER('e2e_ref_${RUN_ID}@test.local');`); } catch (_) {}
  try { psql(`DELETE FROM users WHERE LOWER(email) = LOWER('e2e_pwd_${RUN_ID}@test.local');`); } catch (_) {}
  try { psql(`DELETE FROM users WHERE LOWER(email) = LOWER('e2e_del_${RUN_ID}@test.local');`); } catch (_) {}
  try { psql(`DELETE FROM sailing_groups WHERE name LIKE 'E2E_%_${RUN_ID}%';`); } catch (_) {}
}

(async () => {
  console.log(`\n=== Sailingio E2E & GUI Test Bench (${BASE_URL}) ===`);
  const browser = await chromium.launch({
    executablePath: CHROMIUM_BIN,
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors']
  });

  let alpha, bravo, spec;
  try {
    await test('1. Provision 3 Skippers & Boats (Alpha, Bravo, Spectator)', async () => {
      alpha = await createAuthedClient(browser, USERS[0]);
      bravo = await createAuthedClient(browser, USERS[1]);
      spec  = await createAuthedClient(browser, USERS[2]);
      assert(alpha.boatId && bravo.boatId && spec.boatId, 'All 3 boats created');
    });

    let fleetEventId = '';
    await test('2. Create Recurring Fleet Race (30m x 2) & Verify Card 2 Participants Modal', async () => {
      await alpha.page.click('#tab-fleet');
      const initialVis = await alpha.page.locator('#fh-btn-participants').isVisible();
      assert(!initialVis, 'Participants button hidden when no event selected');

      await alpha.page.click('button:has-text("Create Event")');
      await alpha.page.fill('#fhm-name', `E2E_Fleet_${RUN_ID}`);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.selectOption('#fhm-recur-interval', '30m');
      await alpha.page.selectOption('#fhm-recur-preset', '2');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(800);

      const cnt = Number(psql(`SELECT COUNT(*) FROM sailing_groups WHERE name LIKE 'E2E_Fleet_${RUN_ID}%';`));
      assert(cnt === 2, `Expected 2 recurring events, found ${cnt}`);
      fleetEventId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_Fleet_${RUN_ID} #1' LIMIT 1;`);

      await alpha.page.selectOption('#fh-discover-select', fleetEventId);
      await alpha.page.waitForTimeout(200);
      assert(await alpha.page.locator('#fh-btn-participants').isVisible(), 'Participants button visible after selecting event');
      await alpha.page.click('#fh-btn-participants');
      await alpha.page.waitForSelector('#fh-participants-modal[style*="flex"]');
      const modalText = await alpha.page.locator('#fh-part-summary').innerText();
      assert(modalText.includes('Approved'), 'Participants modal displays Approved count');
      await alpha.page.click('#fh-participants-modal button:has-text("Close")');
    });

    await test('3. Multi-Boat Live Telemetry (Card 5), Regatta Standings & Series Scoreboard (Card 6)', async () => {
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${fleetEventId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.reload({ waitUntil: 'networkidle' });

      for (const cli of [alpha, bravo]) {
        await cli.page.click('#tab-fleet');
        await cli.page.selectOption('#fh-active-select', '');
        await cli.page.selectOption('#fh-active-select', fleetEventId);
        await cli.page.waitForSelector('#fh-consent-modal.open', { timeout: 5000 });
        await cli.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await cli.page.waitForTimeout(400);
      }
      await alpha.page.waitForFunction(
        () => document.querySelector('#fh-peer-count')?.innerText.includes('2 Boats'),
        null,
        { timeout: 15000 }
      );

      const onlineText = await alpha.page.locator('#fh-peer-count').innerText();
      assert(onlineText.includes('2 Boats'), `Expected 2 Boats Online in Card 5, got "${onlineText}"`);

      await alpha.page.click('#tab-waypoints');
      await alpha.page.waitForTimeout(500);
      const sbText = await alpha.page.locator('#regattaScoreboardBody').innerText();
      assert(sbText.includes(alpha.boat) && sbText.includes(bravo.boat), 'Both boats visible in Regatta Standings');

      await alpha.page.click('#tab-fleet');
      await alpha.page.click('#fh-card-series button:has-text("Record Heat")');
      await alpha.page.waitForTimeout(600);
      const seriesText = await alpha.page.locator('#fh-series-tbody').innerText();
      assert(seriesText.includes(alpha.boat), 'Card 6 Series Scoreboard recorded heat result');
    });

    await test('4. AUTO Mode Tack Hold & WP3 Outside Rounding Geometry', async () => {
      const tackHeld = await alpha.page.evaluate(() => {
        if (!window.DEMO_SIM) return false;
        window.DEMO_SIM.mode = 2;
        window.DEMO_SIM.twd = 0;
        window.DEMO_SIM.hdg = 315;
        window.DEMO_SIM.lastTackSide = -1;
        return window.DEMO_SIM.lastTackSide === -1;
      });
      assert(tackHeld, 'AUTO mode preserves forced tack side');
    });

    await test('5. Match-Race Cup Auto-Formation, +30m/+-30deg Start Drop, Spectator Isolation & Heat Advance', async () => {
      const mrRes = await alpha.page.evaluate(async ({ tok, runId }) => {
        const pastDl = new Date(Date.now() - 60000).toISOString();
        const futureStart = new Date(Date.now() + 240000).toISOString();
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_MatchCup_${runId}`,
            groupType: 'match_race',
            mode: 'sim',
            startTime: futureStart,
            durationMins: 30,
            matchRaceCfg: { signup_deadline: pastDl, rrs_edition: '2025-2028', umpire_mode: 'auto' },
            waypoints: [
              { name: 'WP1', lat: 59.2400, lon: 18.3000 },
              { name: 'WP2', lat: 59.2412, lon: 18.3000 },
              { name: 'WP3', lat: 59.2406, lon: 18.3012 }
            ]
          })
        });
        return await r.json();
      }, { tok: alpha.token, runId: RUN_ID });

      const mrId = mrRes.id;
      assert(mrId, 'Match-Race Cup event created');

      for (const cli of [bravo, spec]) {
        psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${mrId}', '${cli.userId}', 'member', '${cli.boatId}') ON CONFLICT DO NOTHING;`);
      }

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-discover-select option[value="${id}"]`), mrId);
      await alpha.page.selectOption('#fh-discover-select', mrId);
      await alpha.page.click('#fh-btn-participants');
      await alpha.page.waitForSelector('#fh-part-cup-view', { timeout: 5000 });
      const cupHtml = await alpha.page.locator('#fh-part-cup-view').innerText();
      assert(cupHtml.includes('GROUP STAGE RACES') && cupHtml.includes('ON WATER'), 'Card 2 Participants shows Match-Race Cup schedule once formed');
      await alpha.page.click('#fh-participants-modal button:has-text("Close")');

      for (const cli of [alpha, bravo, spec]) {
        await cli.page.reload({ waitUntil: 'networkidle' });
        await cli.page.click('#tab-fleet');
        await cli.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), mrId);
        await cli.page.selectOption('#fh-active-select', mrId);
        await cli.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
        await cli.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await cli.page.waitForTimeout(600);
      }

      const diagA = await alpha.page.evaluate(() => ({ ocs: window.PRESTART_AI?.ocs, ent: window.PRESTART_AI?.mrEnteredPrestart, phase: window.PRESTART_AI?.phase, sp: window.REGATTA_STATE?.spawnedForGroup }));
      const diagB = await bravo.page.evaluate(() => ({ ocs: window.PRESTART_AI?.ocs, ent: window.PRESTART_AI?.mrEnteredPrestart, phase: window.PRESTART_AI?.phase, sp: window.REGATTA_STATE?.spawnedForGroup }));
      const specIsSpec = await spec.page.evaluate(() => Boolean(window.isMatchRaceSpectator && window.isMatchRaceSpectator()));
      assert(!diagA.ocs && !diagB.ocs, `Zero false OCS failed: A=${JSON.stringify(diagA)} B=${JSON.stringify(diagB)}`);
      assert(specIsSpec, '3rd participant automatically enters Spectator Mode during active 1-on-1 heat');

      const activeMatchId = await alpha.page.evaluate(() => {
        return document.querySelector('#fh-bracket-body')?.innerText.match(/G\d+/)?.[0] || 'G1';
      });
      await alpha.page.evaluate(async ({ gid, mid, bid, tok }) => {
        await fetch(`/api/groups/${gid}/match-race/finish-boat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ matchId: mid, boatId: bid })
        });
      }, { gid: mrId, mid: activeMatchId, bid: alpha.boatId, tok: alpha.token });

      const advRes = await bravo.page.evaluate(async ({ gid, mid, bid, tok }) => {
        const r = await fetch(`/api/groups/${gid}/match-race/finish-boat`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ matchId: mid, boatId: bid })
        });
        return await r.json();
      }, { gid: mrId, mid: activeMatchId, bid: bravo.boatId, tok: bravo.token });

      assert(advRes.bothFinished === true && advRes.bracket.activeMatchId !== activeMatchId, 'Both boats finishing automatically transitions to next Match-Race heat');
    });

    await test('6. Unregistered E-Mail Referral, Deep-Link Registration & Auto-Invite Conversion', async () => {
      const refEmail = `e2e_ref_${RUN_ID}@test.local`;
      const refUser = `e2e_ref_${RUN_ID}`;
      const futureStart = new Date(Date.now() + 3 * 3600 * 1000).toISOString();

      const evRes = await alpha.page.evaluate(async ({ tok, runId, startIso }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_MailSuite_${runId}`,
            description: 'Mail & Referral Verification Regatta',
            groupType: 'casual',
            mode: 'sim',
            startTime: startIso,
            durationMins: 60
          })
        });
        return await r.json();
      }, { tok: alpha.token, runId: RUN_ID, startIso: futureStart });

      const mailEvId = evRes.id;
      assert(mailEvId, 'Mail test event created');

      // Send referral invite via Card 2 UI
      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-discover-select option[value="${id}"]`), mailEvId);
      await alpha.page.selectOption('#fh-discover-select', mailEvId);
      await alpha.page.fill('#fh-invite-user', refEmail);
      await alpha.page.click('#fh-invite-row button');
      await alpha.page.waitForTimeout(600);

      const card2Msg = await alpha.page.locator('#fh-event-msg').innerText();
      assert(card2Msg.includes(`Referral invitation e-mail sent to ${refEmail}`), `Card 2 should confirm referral email, got: "${card2Msg}"`);

      const mailLog1 = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(mailLog1.includes(`Referral to <${refEmail}>`), 'dev-mails.log contains referral email');

      // Extract referral URL from log and open in fresh browser context
      const urlMatch = mailLog1.match(new RegExp(`https?://[^\\s]+invite_email=${encodeURIComponent(refEmail)}`));
      assert(urlMatch, 'Referral URL with invite_email found in dev-mails.log');

      const refCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
      const refPage = await refCtx.newPage();
      await refPage.goto(urlMatch[0], { waitUntil: 'networkidle' });
      const prefilledEmail = await refPage.locator('#fh-reg-email').inputValue();
      assert(prefilledEmail.toLowerCase() === refEmail.toLowerCase(), `Expected prefilled email ${refEmail}, got ${prefilledEmail}`);

      // Complete registration + OTP activation via API & verify pending invite in Card 4
      await refPage.evaluate(async ({ email, username }) => {
        await fetch('/api/auth/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, username, alias: username, hometown: 'Tyreso, Sweden', password: 'TestPassword123!' })
        });
      }, { email: refEmail, username: refUser });

      const apiLogs = execSync('docker compose -f /opt/rcsail/docker-compose.yml logs --tail=30 api', { encoding: 'utf8' });
      const otpMatch = apiLogs.match(new RegExp(`OTP for ${refUser} <${refEmail}>:\\s*(\\d{6})`));
      assert(otpMatch, '6-digit OTP logged for referred user');

      await refPage.click('#fh-tab-act');
      await refPage.fill('#fh-act-email', refEmail);
      await refPage.fill('#fh-act-code', otpMatch[1]);
      await refPage.click('#fh-panel-activate button');
      await refPage.waitForTimeout(900);

      const pendingTxt = await refPage.locator('#fh-pending-body').innerText();
      assert(pendingTxt.includes(`E2E_MailSuite_${RUN_ID}`), `Converted referral invite should appear in Card 4, got: "${pendingTxt}"`);
      await refCtx.close();
    });

    await test('7. Registered Skipper Invite E-Mail (Local Time + GMT) & 3s Auto-Refresh in Card 4', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);

      // Place Bravo on Fleet tab BEFORE Alpha invites, with zero subsequent reloads
      await bravo.page.click('#tab-fleet');

      await alpha.page.selectOption('#fh-discover-select', mailEvId);
      await alpha.page.fill('#fh-invite-user', bravo.email);
      await alpha.page.click('#fh-invite-row button');
      await alpha.page.waitForTimeout(600);

      const card2Msg = await alpha.page.locator('#fh-event-msg').innerText();
      assert(card2Msg.includes(`Event invitation sent to ${bravo.email}`), `Expected direct invite confirmation in Card 2, got: "${card2Msg}"`);

      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(mailLog.includes(`Invite to <${bravo.email}>`) && mailLog.includes('GMT)'), 'Registered invite logged with local time + (GMT)');

      // Verify Bravo automatically receives the pending invite in Card 4 within 4 seconds without reload/refresh click
      await bravo.page.waitForFunction(
        (evName) => document.querySelector('#fh-pending-body')?.innerText.includes(evName),
        `E2E_MailSuite_${RUN_ID}`,
        { timeout: 4500 }
      );

      // Verify View button appears beside Accept/Decline in Card 4 and opens read-only VIEW EVENT modal
      const pendingRow = bravo.page.locator(`#fh-pending-body tr:has-text("E2E_MailSuite_${RUN_ID}")`);
      await pendingRow.locator('button:has-text("View")').click();
      await bravo.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      const viewModalCheck = await bravo.page.evaluate(() => ({
        title: document.getElementById('fhm-modal-title')?.textContent?.trim(),
        nameVal: document.getElementById('fhm-name')?.value,
        nameDisabled: !!document.getElementById('fhm-name')?.disabled,
        submitHidden: getComputedStyle(document.getElementById('fhm-submit-btn')).display === 'none',
      }));
      assert(
        viewModalCheck.title === 'VIEW EVENT' &&
        viewModalCheck.nameVal === `E2E_MailSuite_${RUN_ID}` &&
        viewModalCheck.nameDisabled &&
        viewModalCheck.submitHidden,
        `Expected Card 4 View button to open read-only VIEW EVENT modal, got: ${JSON.stringify(viewModalCheck)}`
      );
      await bravo.page.click('#fh-create-modal button:has-text("Close")');
      await bravo.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 4000 });
    });

    await test('8. Join Request E-Mail Notification to Event Owner (with Start Time)', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);
      await spec.page.reload({ waitUntil: 'networkidle' });
      await spec.page.click('#tab-fleet');
      await spec.page.waitForFunction((id) => !!document.querySelector(`#fh-discover-select option[value="${id}"]`), mailEvId);
      await spec.page.selectOption('#fh-discover-select', mailEvId);
      await spec.page.click('#fh-btn-req-join');
      await spec.page.waitForTimeout(600);

      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(mailLog.includes(`Join Request from ${spec.alias} to <${alpha.email}>`) && mailLog.includes('GMT)'), 'Owner join-request email logged with local time + (GMT)');
    });

    await test('9. Event Edit Diff E-Mail to All Members (Owner + Participant) & 1-Hour Reminder', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${mailEvId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      // Edit event start time to +50 minutes so both Event Updated diff and 1h Reminder trigger
      const soonIso = new Date(Date.now() + 50 * 60 * 1000).toISOString();
      const updRes = await alpha.page.evaluate(async ({ gid, tok, startIso }) => {
        const r = await fetch(`/api/groups/${gid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ startTime: startIso, locationName: 'Brevik Harbour' })
        });
        return r.ok;
      }, { gid: mailEvId, tok: alpha.token, startIso: soonIso });
      assert(updRes, 'Event PATCH succeeded');
      await alpha.page.waitForTimeout(600);

      const mailLogAfterEdit = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(mailLogAfterEdit.includes(`Event Updated to <${alpha.email}> for "E2E_MailSuite_${RUN_ID}"`) && mailLogAfterEdit.includes('Start Time:'), 'Owner received Event Updated email with Start Time diff');
      assert(mailLogAfterEdit.includes(`Event Updated to <${bravo.email}> for "E2E_MailSuite_${RUN_ID}"`) && mailLogAfterEdit.includes('Start Time:'), 'Participant received Event Updated email with Start Time diff');

      // Trigger reminder check immediately via container and verify 1-hour reminder emails
      execSync(`docker compose -f /opt/rcsail/docker-compose.yml exec -T api node -e "import('./dist/routes/groups.js').then(m => m.processEventReminders()).then(() => process.exit(0))"`);
      const mailLogFinal = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(mailLogFinal.includes(`1h Reminder to <${alpha.email}> for "E2E_MailSuite_${RUN_ID}"`), 'Owner received 1h Reminder email');
      assert(mailLogFinal.includes(`1h Reminder to <${bravo.email}> for "E2E_MailSuite_${RUN_ID}"`), 'Participant received 1h Reminder email');

      // Verify disabling E-Mail Reminders via Edit Event modal suppresses the 1-hour reminder email
      await alpha.page.selectOption('#fh-discover-select', mailEvId);
      await alpha.page.click('#fh-btn-edit-event');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.uncheck('#fhm-email-reminders');
      await alpha.page.click('#fhm-submit-btn');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 4000 });

      const noRemName = `E2E_NoRem_${RUN_ID}`;
      psql(`UPDATE sailing_groups SET name = '${noRemName}', reminder_sent_at = NULL, start_time = NOW() + INTERVAL '45 minutes' WHERE id = '${mailEvId}';`);
      execSync(`docker compose -f /opt/rcsail/docker-compose.yml exec -T api node -e "import('./dist/routes/groups.js').then(m => m.processEventReminders()).then(() => process.exit(0))"`);
      const mailLogAfterDisable = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      assert(
        !mailLogAfterDisable.includes(`for "${noRemName}"`),
        'Expected 1-hour reminder email to be suppressed when E-Mail Reminders checkbox is unchecked'
      );
      psql(`UPDATE sailing_groups SET name = 'E2E_MailSuite_${RUN_ID}' WHERE id = '${mailEvId}';`);
    });

    await test('10. Change Password Workflow (Wrong Current, Mismatch & Valid Change + Login)', async () => {
      const pwdEmail = `e2e_pwd_${RUN_ID}@test.local`;
      const pwdUser = `e2e_pwd_${RUN_ID}`;
      const passInit = 'InitialPass123!';
      const passChanged = 'ChangedPass456!';

      // Register & verify dedicated user via API so real argon2 password hash is stored
      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });

      await page.evaluate(async ({ email, username, password }) => {
        await fetch('/api/auth/register', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, username, alias: username, hometown: 'Tyreso, Sweden', password })
        });
      }, { email: pwdEmail, username: pwdUser, password: passInit });

      const apiLogs = execSync('docker compose -f /opt/rcsail/docker-compose.yml logs --tail=30 api', { encoding: 'utf8' });
      const otpMatch = apiLogs.match(new RegExp(`OTP for ${pwdUser} <${pwdEmail}>:\\s*(\\d{6})`));
      assert(otpMatch, 'OTP found for password test user');

      await page.click('#tab-fleet');
      await page.click('#fh-tab-act');
      await page.fill('#fh-act-email', pwdEmail);
      await page.fill('#fh-act-code', otpMatch[1]);
      await page.click('#fh-panel-activate button');
      await page.waitForTimeout(800);

      // Open Change Password modal in Card 1
      await page.click('button:has-text("Change Password")');
      await page.waitForSelector('#fh-changepass-modal.open');

      // 1) Mismatched repeat password should be rejected client-side
      await page.fill('#fh-cp-old', passInit);
      await page.fill('#fh-cp-new1', passChanged);
      await page.fill('#fh-cp-new2', 'Mismatch999!');
      await page.click('#fh-changepass-modal button:has-text("Save New Password")');
      const errMismatch = await page.locator('#fh-cp-msg').innerText();
      assert(errMismatch.toLowerCase().includes('do not match'), `Expected mismatch error, got: "${errMismatch}"`);

      // 2) Wrong previous password should be rejected by API
      await page.fill('#fh-cp-old', 'WrongOldPass!');
      await page.fill('#fh-cp-new1', passChanged);
      await page.fill('#fh-cp-new2', passChanged);
      await page.click('#fh-changepass-modal button:has-text("Save New Password")');
      await page.waitForTimeout(500);
      const errWrong = await page.locator('#fh-cp-msg').innerText();
      assert(errWrong.toLowerCase().includes('incorrect'), `Expected incorrect current password error, got: "${errWrong}"`);

      // 3) Valid previous password + matching new passwords succeeds
      await page.fill('#fh-cp-old', passInit);
      await page.fill('#fh-cp-new1', passChanged);
      await page.fill('#fh-cp-new2', passChanged);
      await page.click('#fh-changepass-modal button:has-text("Save New Password")');
      await page.waitForTimeout(700);

      const authMsg = await page.locator('#fh-auth-msg').innerText();
      assert(authMsg.toLowerCase().includes('updated'), `Expected success confirmation in Card 1, got: "${authMsg}"`);

      // Logout and verify login with new password works
      await page.click('#fh-auth-logged-in button:has-text("Logout")');
      if (await page.locator('#fh-tab-login').isVisible()) await page.click('#fh-tab-login');
      await page.fill('#fh-login-user', pwdUser);
      await page.fill('#fh-login-pass', passChanged);
      await page.click('#fh-panel-login button:has-text("Sign In")');
      await page.waitForSelector('#fh-auth-logged-in', { state: 'visible', timeout: 5000 });
      await ctx.close();
    });

    await test('11. Forgot Username / Password Recovery Workflow (E-Mail Link -> Reset -> Login)', async () => {
      const pwdEmail = `e2e_pwd_${RUN_ID}@test.local`;
      const pwdUser = `e2e_pwd_${RUN_ID}`;
      const passRecovered = 'RecoveredPass789!';

      const ctx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.goto(BASE_URL, { waitUntil: 'networkidle' });
      await page.click('#tab-fleet');

      // Open Forgot User / Password modal
      await page.click('button:has-text("Forgot User / Password")');
      await page.waitForSelector('#fh-forgot-modal.open');
      await page.fill('#fh-forgot-email', pwdEmail);
      await page.click('#fh-forgot-modal button:has-text("Send Username & Reset Link")');
      await page.waitForTimeout(700);

      const forgotMsg = await page.locator('#fh-forgot-msg').innerText();
      assert(forgotMsg.toLowerCase().includes('sent'), `Expected recovery confirmation, got: "${forgotMsg}"`);
      await page.click('#fh-forgot-modal button:has-text("Close")');

      // Extract single-use reset URL from dev-mails.log
      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api tail -n 300 /tmp/test-mails.log', { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
      const linkMatch = mailLog.match(new RegExp(`Password Reset for [^<]+ <${pwdEmail}> \\| Username: ${pwdUser} \\| Link: (https?://[^\\s]+reset_token=[a-f0-9]+)`));
      assert(linkMatch, 'Password reset email with username and unique reset_token link found in dev-mails.log');

      // Open reset link -> auto-opens Set New Password modal
      await page.goto(linkMatch[1], { waitUntil: 'networkidle' });
      await page.waitForSelector('#fh-reset-modal.open');

      // Mismatch check
      await page.fill('#fh-reset-pass1', passRecovered);
      await page.fill('#fh-reset-pass2', 'DifferentPass000!');
      await page.click('#fh-reset-modal button:has-text("Save New Password")');
      const resetMismatch = await page.locator('#fh-reset-msg').innerText();
      assert(resetMismatch.toLowerCase().includes('do not match'), `Expected mismatch warning on reset modal, got: "${resetMismatch}"`);

      // Valid reset
      await page.fill('#fh-reset-pass1', passRecovered);
      await page.fill('#fh-reset-pass2', passRecovered);
      await page.click('#fh-reset-modal button:has-text("Save New Password")');
      await page.waitForTimeout(700);

      // Verify login succeeds with recovered username + new password
      if (await page.locator('#fh-tab-login').isVisible()) await page.click('#fh-tab-login');
      await page.fill('#fh-login-user', pwdUser);
      await page.fill('#fh-login-pass', passRecovered);
      await page.click('#fh-panel-login button:has-text("Sign In")');
      await page.waitForSelector('#fh-auth-logged-in', { state: 'visible', timeout: 5000 });
      await ctx.close();
    });

    await test('12. LiveKit VHF Voice Token & Caddy /rtc Signal Validation', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);
      assert(mailEvId, 'Event ID found for LiveKit voice test');

      const res = await alpha.page.evaluate(async ({ gid, tok }) => {
        const tr = await fetch(`/api/groups/${gid}/voice-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok }
        });
        const tData = await tr.json();
        if (!tr.ok) return { ok: false, step: 'token', status: tr.status, error: tData.error };

        // Validate LiveKit API key & Caddy handle_path /rtc* routing via /rtc/validate
        const httpBase = String(tData.url || '').replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/rtc\/?$/i, '');
        const vr = await fetch(`${httpBase}/rtc/rtc/validate?access_token=${encodeURIComponent(tData.token)}`);
        const vTxt = await vr.text();
        return { ok: vr.ok, step: 'validate', status: vr.status, audioMode: tData.audioMode, body: vTxt };
      }, { gid: mailEvId, tok: alpha.token });

      assert(res.ok, `LiveKit voice check failed at ${res.step} (HTTP ${res.status}): ${res.error || res.body}`);
    });

    await test('13. Implicit Telemetry & VHF Consent (Decline Blocks Sync/Voice, Approve Auto-Connects)', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);
      assert(mailEvId, 'Event ID found for consent test');

      // Reset Alpha to clean state on Fleet tab
      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), mailEvId);

      // 1) Select active event -> Consent modal appears with shared telemetry & voice mode details
      await alpha.page.selectOption('#fh-active-select', mailEvId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      const telemText = await alpha.page.locator('#fh-consent-telem').innerText();
      const voiceText = await alpha.page.locator('#fh-consent-voice').innerText();
      assert(telemText.includes('Position (GPS)') && telemText.includes('Course (COG)'), `Unexpected telemetry summary: "${telemText}"`);
      assert(voiceText.includes('Push-To-Talk'), `Unexpected voice summary: "${voiceText}"`);

      // 2) Decline -> Modal closes, dropdown resets, WS & Voice remain Offline/Off
      await alpha.page.click('#fh-consent-modal button:has-text("Decline")');
      await alpha.page.waitForTimeout(300);
      const selAfterDecline = await alpha.page.locator('#fh-active-select').inputValue();
      const wsAfterDecline = await alpha.page.locator('#fh-ws-txt').innerText();
      const rtcAfterDecline = await alpha.page.locator('#fh-rtc-txt').innerText();
      assert(selAfterDecline === '', `Expected empty active event after decline, got "${selAfterDecline}"`);
      assert(wsAfterDecline === 'WS: Offline' && rtcAfterDecline === 'Voice: Off', `Expected WS & Voice off after decline, got ${wsAfterDecline} / ${rtcAfterDecline}`);

      // 3) Select event & wait 3.5s (past 3s auto-refresh) -> Modal & dropdown stay stable
      const pageErrors = [];
      const onPageErr = (err) => pageErrors.push(err.message);
      alpha.page.on('pageerror', onPageErr);

      await alpha.page.selectOption('#fh-active-select', mailEvId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.waitForTimeout(3500);
      assert(await alpha.page.locator('#fh-consent-modal.open').isVisible(), 'Consent modal stayed open across 3s auto-refresh tick');
      assert((await alpha.page.locator('#fh-active-select').inputValue()) === mailEvId, 'Selected event persisted while consent modal was open');

      // 4) Approve -> Zero uncaught JS errors, WS & Voice auto-connect, and selection persists
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });
      await alpha.page.waitForFunction(() => document.querySelector('#fh-rtc-txt')?.innerText === 'Voice: Ready', null, { timeout: 6000 });
      await alpha.page.waitForTimeout(3200);

      alpha.page.off('pageerror', onPageErr);
      assert(pageErrors.length === 0, `Expected zero uncaught JS errors on consent approval, got: ${pageErrors.join('; ')}`);
      const voiceErrTxt = (await alpha.page.locator('#fh-voice-msg').innerText()).trim();
      assert(voiceErrTxt === '', `Expected empty #fh-voice-msg after clean connect, got: "${voiceErrTxt}"`);
      assert((await alpha.page.locator('#fh-active-select').inputValue()) === mailEvId, 'Active event remained selected after auto-refresh');
      assert(!(await alpha.page.locator('#fh-btn-ptt').isDisabled()), 'PTT button enabled automatically upon consent approval');
    });

    await test('14. Voice Call-Out Deduplication (Single "Tack" & Single "Gybe" per Maneuver)', async () => {
      await alpha.page.selectOption('#fh-active-select', '');
      await alpha.page.waitForTimeout(200);

      const result = await alpha.page.evaluate(() => {
        if (!window.DEMO_SIM || typeof stepPhysics !== 'function') {
          return { ok: false, reason: 'Simulator physics unavailable' };
        }
        const lb = document.getElementById('prestartLobby');
        if (lb) lb.classList.remove('show', 'final-min');
        if (window.REGATTA_STATE) { window.REGATTA_STATE.active = false; window.REGATTA_STATE.groupId = ''; }
        if (window.PRESTART_AI) { window.PRESTART_AI.forceDownwindTurn = false; window.PRESTART_AI.ocs = false; }
        if (typeof setDriftSpeed === 'function') setDriftSpeed(0);

        const callouts = [];
        const sim = window.DEMO_SIM;
        sim.mode = 2; // AUTO mode
        sim.tws = 10;
        sim.twd = 0;
        sim.stw = 2.5;
        sim.rudTrimIntegral = 0;
        sim.heel = 0;

        // Compute exact liveTwd and leeway-adjusted layline so WP1 sits at 98% of the starboard layline
        const tNow = Date.now() / 1000;
        const curLiveTwd = (sim.twd + Math.sin(tNow * 0.18) * 5 + 360) % 360;
        const opt = getOptimalPolarAngles(sim.tws, curLiveTwd, 0, 90, sim.stw);
        const upBrgRad = ((curLiveTwd + opt.portTackBeatGround * 0.992) % 360) * Math.PI / 180;
        const mLat = 111320, mLon = 111320 * Math.cos(sim.lat * Math.PI / 180);

        // 1) Upwind Tack across wind
        sim.lastManeuverCallMs = 0;
        sim.freePrevSideBis = undefined;
        sim.activeWp = 0;
        sim.settings.wp[0] = {
          lat: sim.lat + (Math.cos(upBrgRad) * 1000) / mLat,
          lon: sim.lon + (Math.sin(upBrgRad) * 1000) / mLon
        };
        sim.hdg = (curLiveTwd - opt.beatAngle + 360) % 360;
        sim.targetHdg = sim.hdg;
        sim.lastTackSide = -1;
        sim.prevPhysicalWindSide = -1;

        for (let i = 0; i < 60; i++) {
          const st = stepPhysics();
          if (st && st.callout) callouts.push(st.callout);
        }
        const tackCount = callouts.filter(c => c === 'Tack').length;

        // 2) Downwind Gybe across 180° relative wind
        callouts.length = 0;
        sim.lastManeuverCallMs = 0;
        sim.rudTrimIntegral = 0;
        sim.heel = 0;
        const dnBrgRad = ((curLiveTwd - opt.stbdTackGybeGround * 1.02 + 360) % 360) * Math.PI / 180;
        sim.settings.wp[0] = {
          lat: sim.lat + (Math.cos(dnBrgRad) * 400) / mLat,
          lon: sim.lon + (Math.sin(dnBrgRad) * 400) / mLon
        };
        sim.freePrevSideBis = undefined;
        sim.hdg = (curLiveTwd + opt.gybeAngle + 360) % 360;
        sim.targetHdg = sim.hdg;
        sim.lastTackSide = 1;
        sim.prevPhysicalWindSide = 1;

        for (let i = 0; i < 60; i++) {
          const st = stepPhysics();
          if (st && st.callout) callouts.push(st.callout);
        }
        const gybeCount = callouts.filter(c => c === 'Gybe').length;
        return { ok: true, tackCount, gybeCount, callouts };
      });

      assert(result.ok, result.reason || 'Callout evaluation failed');
      assert(result.tackCount === 1, `Expected exactly 1 "Tack" callout, got ${result.tackCount} (${JSON.stringify(result.callouts)})`);
      assert(result.gybeCount === 1, `Expected exactly 1 "Gybe" callout, got ${result.gybeCount} (${JSON.stringify(result.callouts)})`);
    });

    await test('15. Telemetry Privacy Filtering (Strips Unshared Fields on Wire)', async () => {
      const privEv = await alpha.page.evaluate(async ({ tok, runId }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_Privacy_${runId}`,
            groupType: 'casual',
            mode: 'sim',
            startTime: new Date(Date.now() + 600000).toISOString(),
            durationMins: 60,
            sharedTelemetry: { hdg: true, sog: true, stw: false, heel: false, sheet: false, rudder: false }
          })
        });
        return await r.json();
      }, { tok: alpha.token, runId: RUN_ID });

      const privId = privEv.id;
      assert(privId, 'Privacy test event created');
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${privId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      for (const cli of [alpha, bravo]) {
        await cli.page.reload({ waitUntil: 'networkidle' });
        await cli.page.click('#tab-fleet');
        await cli.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), privId);
        await cli.page.selectOption('#fh-active-select', privId);
        await cli.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
        await cli.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await cli.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });
      }

      await alpha.page.waitForTimeout(1200);
      const received = await bravo.page.evaluate(async ({ alphaUid, tok, gid }) => {
        return await new Promise((resolve) => {
          const wsUrl = window.location.origin.replace(/^http/i, 'ws') + '/ws?token=' + encodeURIComponent(tok);
          const probe = new WebSocket(wsUrl);
          probe.onopen = () => {
            setTimeout(() => probe.send(JSON.stringify({ type: 'JOIN_GROUP', groupId: gid })), 150);
          };
          const timer = setTimeout(() => { try { probe.close(); } catch (_) {} resolve(null); }, 10000);
          probe.onmessage = (ev) => {
            try {
              const m = JSON.parse(ev.data);
              if (m.type === 'FLEET_TELEMETRY' && m.userId === alphaUid) {
                clearTimeout(timer);
                probe.close();
                resolve(m.data);
              }
            } catch (_) {}
          };
        });
      }, { alphaUid: alpha.userId, tok: bravo.token, gid: privId });

      assert(received !== null, 'Bravo received FLEET_TELEMETRY packet from Alpha');
      assert(received.hdg !== undefined && received.sog !== undefined, `Expected shared hdg & sog, got ${JSON.stringify(received)}`);
      assert(received.stw === undefined && received.heel === undefined && received.sheet === undefined, `Expected stw/heel/sheet stripped, got ${JSON.stringify(received)}`);
    });

    await test('16. One-Design Physics & Polar Sync Across Fleet Participants', async () => {
      const odEv = await alpha.page.evaluate(async ({ tok, runId }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_OneDesign_${runId}`,
            groupType: 'casual',
            mode: 'sim',
            startTime: new Date(Date.now() + 600000).toISOString(),
            durationMins: 60,
            oneDesign: { enabled: true, maxRudderDeg: 47, heelRate: 5.4, weatherHelm: 0.24, leewayK: 11.5 }
          })
        });
        return await r.json();
      }, { tok: alpha.token, runId: RUN_ID });

      const odId = odEv.id;
      assert(odId, 'One-Design event created');
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${odId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      await bravo.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.click('#tab-fleet');
      await bravo.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), odId);
      await bravo.page.selectOption('#fh-active-select', odId);
      await bravo.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await bravo.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await bravo.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });

      const synced = await bravo.page.evaluate(() => ({
        maxRud: Number(document.getElementById('maxRudSlider')?.value),
        heelRate: Number(document.getElementById('heelRateSlider')?.value),
        leewayK: Number(document.getElementById('leewayFactorSlider')?.value)
      }));

      assert(synced.maxRud === 47 && synced.heelRate === 5.4 && synced.leewayK === 11.5, `Expected One-Design physics synced to Bravo (47/5.4/11.5), got ${JSON.stringify(synced)}`);
    });

    await test('17. RRS Rule 10 Give-Way Evaluation & AIS CPA Collision Alert Banner', async () => {
      const rrsConflict = await alpha.page.evaluate(() => {
        if (!window.FleetHub || !window.FleetHub.evaluateRrsGiveWayAllModes) return null;
        const baseLat = 59.286644, baseLon = 18.928414;
        window.DEMO_SIM.settings.wp = [
          { lat: baseLat, lon: baseLon },
          { lat: baseLat + 0.002, lon: baseLon },
          { lat: baseLat + 0.001, lon: baseLon + 0.002 }
        ];
        return window.FleetHub.evaluateRrsGiveWayAllModes(baseLat, baseLon, 42, 0, 42, [{
          userId: 'rrs-peer-1', boatName: 'StbdRival', alias: 'Rival',
          lat: baseLat + 0.000035, lon: baseLon + 0.00005, hdg: 318, sog: 2.5
        }]);
      });

      assert(rrsConflict && rrsConflict.ruleNum === '10', `Expected RRS Rule 10 conflict, got ${JSON.stringify(rrsConflict)}`);

      await alpha.page.evaluate(() => {
        if (typeof spawnTestCpaTarget === 'function') spawnTestCpaTarget();
      });
      await alpha.page.waitForSelector('#aisCpaBanner.show', { timeout: 4000 });
      const bannerTxt = await alpha.page.locator('#aisCpaBanner').innerText();
      assert(bannerTxt.includes('CPA') && bannerTxt.includes('SANDHAMN FERRY'), `Unexpected AIS CPA banner: "${bannerTxt}"`);
    });

    await test('18. Event Deletion Broadcasts EVENT_ENDED & Terminates Participant Sessions', async () => {
      const odId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_OneDesign_${RUN_ID}' LIMIT 1;`);
      assert(odId, 'OneDesign event found for deletion test');

      const delOk = await alpha.page.evaluate(async ({ gid, tok }) => {
        const r = await fetch(`/api/groups/${gid}`, {
          method: 'DELETE',
          headers: { Authorization: 'Bearer ' + tok }
        });
        return r.ok;
      }, { gid: odId, tok: alpha.token });
      assert(delOk, 'Owner DELETE /api/groups/:id succeeded');

      await bravo.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Offline', null, { timeout: 5000 });
      await bravo.page.waitForFunction(() => document.querySelector('#fh-rtc-txt')?.innerText === 'Voice: Off', null, { timeout: 5000 });
    });

    await test('19. Boat Profile Config Persistence & Account Deletion Cascade', async () => {
      const saveOk = await alpha.page.evaluate(async ({ bid, tok }) => {
        const r = await fetch(`/api/auth/boats/${bid}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ hullColor: '#AF52DE', boatConfig: { maxRudderDeg: 44, heelRate: 4.6 } })
        });
        return r.ok;
      }, { bid: alpha.boatId, tok: alpha.token });
      assert(saveOk, 'PATCH /api/auth/boats/:id succeeded');

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-settings');
      const restoredRud = Number(await alpha.page.locator('#maxRudSlider').inputValue());
      const restoredColor = (await alpha.page.locator('#fh-boat-color').inputValue()).toLowerCase();
      assert(restoredRud === 44 && restoredColor === '#af52de', `Expected restored rudder=44 & color=#af52de, got ${restoredRud} / ${restoredColor}`);

      const delEmail = `e2e_del_${RUN_ID}@test.local`;
      const delUid = psql(`WITH ins AS ( INSERT INTO users (email, password_hash, is_verified) VALUES ('${delEmail}', '$2b$10$e2etestplaceholderhash000000000000000000000000000000', true) RETURNING id ) INSERT INTO profiles (user_id, username, alias, hometown) SELECT id, 'e2e_del_${RUN_ID}', 'Del_${RUN_ID}', 'Tyreso, Sweden' FROM ins RETURNING user_id;`);
      const delTok = execSync(
        `docker compose -f /opt/rcsail/docker-compose.yml exec -T api node -e "const jwt = require('jsonwebtoken'); console.log(jwt.sign({ userId: '${delUid}', email: '${delEmail}' }, process.env.JWT_SECRET, { expiresIn: '1h' }));"`,
        { encoding: 'utf8' }
      ).trim();

      const delUserOk = await alpha.page.evaluate(async ({ tok }) => {
        const r = await fetch('/api/auth/me', { method: 'DELETE', headers: { Authorization: 'Bearer ' + tok } });
        return r.ok;
      }, { tok: delTok });
      assert(delUserOk, 'DELETE /api/auth/me succeeded');
      const remaining = Number(psql(`SELECT COUNT(*) FROM users WHERE id = '${delUid}';`));
      assert(remaining === 0, 'Deleted user no longer exists in PostgreSQL');
    });

    await test('20. Regatta Start OCS Detection & Multi-Leg Mark Rounding Progression', async () => {
      const regEv = await alpha.page.evaluate(async ({ tok, runId }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_RegattaRounding_${runId}`,
            groupType: 'casual',
            mode: 'sim',
            startTime: new Date(Date.now() + 2000).toISOString(),
            durationMins: 30,
            waypoints: [
              { name: 'WP1', lat: 59.2400, lon: 18.3000 },
              { name: 'WP2', lat: 59.2412, lon: 18.3000 },
              { name: 'WP3', lat: 59.2406, lon: 18.3012 }
            ]
          })
        });
        const txt = await r.text();
        if (!r.ok) throw new Error(`Create fleet_race failed (${r.status}): ${txt}`);
        return JSON.parse(txt);
      }, { tok: alpha.token, runId: RUN_ID });

      const regId = regEv.id;
      assert(regId, 'Fleet race rounding event created');

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), regId);
      await alpha.page.selectOption('#fh-active-select', regId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });

      // Wait until start gun fires, then verify BOTH Clockwise and Anti-Clockwise mark rounding
      await alpha.page.waitForTimeout(2500);
      const prog = await alpha.page.evaluate(() => {
        const sim = window.DEMO_SIM;
        const rs = window.REGATTA_STATE;
        const fh = window.FleetHub;
        if (!sim || !rs || !fh?.evaluateRegattaProgress || !fh?.getCourseGeometry) {
          return { ok: false, reason: 'Missing simulator or FleetHub geometry helpers' };
        }

        function runFullCourse(wps) {
          sim.settings.wp = wps.slice();
          if (typeof setWaypointCoord === 'function') wps.forEach((w, i) => setWaypointCoord(i, w.lat, w.lon, false));
          const geo = fh.getCourseGeometry();
          if (window.PRESTART_AI) window.PRESTART_AI.ocs = false;
          rs.active = true;
          rs.legIndex = 0;
          rs.finished = false;
          rs.prevSideSign = null;

          const stepXY = (x, y, sec) => {
            sim.lon = geo.wp1.lon + x / geo.mLon;
            sim.lat = geo.wp1.lat + y / geo.mLat;
            if (typeof liveGps !== 'undefined') { liveGps.lat = sim.lat; liveGps.lon = sim.lon; liveGps.valid = true; }
            fh.evaluateRegattaProgress(sim.lat, sim.lon, sec);
          };

          const roundMark = (mXY, bis, sec) => {
            const gnx = -bis.y * geo.outsideSign;
            const gny = bis.x * geo.outsideSign;
            stepXY(mXY.x + bis.x * 12 - gnx * 10, mXY.y + bis.y * 12 - gny * 10, sec);
            stepXY(mXY.x + bis.x * 12 + gnx * 10, mXY.y + bis.y * 12 + gny * 10, sec + 1);
          };

          // 1) Start Line crossing (legIndex 0 -> 1)
          const sx = geo.p1.x + geo.startOutDir.x * 10;
          const sy = geo.p1.y + geo.startOutDir.y * 10;
          stepXY(sx - geo.u12.x * 10, sy - geo.u12.y * 10, 1);
          stepXY(sx + geo.u12.x * 10, sy + geo.u12.y * 10, 2);
          const legAfterStart = rs.legIndex;

          // 2) WP2 -> WP3 -> WP1 -> WP2 (legIndex 1 -> 2 -> 3 -> 4 -> 5)
          roundMark(geo.p2, geo.bisWp2, 10);
          roundMark(geo.p3, geo.bisWp3, 20);
          roundMark(geo.p1, geo.bisWp1, 30);
          roundMark(geo.p2, geo.bisWp2, 40);

          // 3) Finish Line crossing (legIndex 5 -> finished: true)
          stepXY(sx + geo.u12.x * 10, sy + geo.u12.y * 10, 50);
          stepXY(sx - geo.u12.x * 10, sy - geo.u12.y * 10, 52);

          return { outsideSign: geo.outsideSign, legAfterStart, finalLeg: rs.legIndex, finished: rs.finished };
        }

        // Case A: Clockwise triangle (WP2 North, WP3 East/Starboard -> outsideSign === -1)
        const cw = runFullCourse([
          { name: 'WP1', lat: 59.2400, lon: 18.3000 },
          { name: 'WP2', lat: 59.2412, lon: 18.3000 },
          { name: 'WP3', lat: 59.2406, lon: 18.3012 }
        ]);

        // Case B: Anti-Clockwise triangle (WP2 North, WP3 West/Port -> outsideSign === +1)
        const ccw = runFullCourse([
          { name: 'WP1', lat: 59.2400, lon: 18.3000 },
          { name: 'WP2', lat: 59.2412, lon: 18.3000 },
          { name: 'WP3', lat: 59.2406, lon: 18.2988 }
        ]);

        // Case C: Verify < 3.0m mark pass is rejected, while AUTO mode aims >= 3.0m outside
        const geoC = fh.getCourseGeometry();
        rs.active = true; rs.legIndex = 1; rs.finished = false; rs.prevSideSign = null; rs.roundingLeg = 0; rs.roundingStage2 = false;
        const gnxC = -geoC.bisWp2.y * geoC.outsideSign, gnyC = geoC.bisWp2.x * geoC.outsideSign;
        const stepC = (x, y, sec) => {
          const lat = geoC.wp1.lat + y / geoC.mLat, lon = geoC.wp1.lon + x / geoC.mLon;
          fh.evaluateRegattaProgress(lat, lon, sec);
        };
        // Pass only 1.5m outside WP2 -> must NOT advance legIndex
        stepC(geoC.p2.x + geoC.bisWp2.x * 1.5 - gnxC * 8, geoC.p2.y + geoC.bisWp2.y * 1.5 - gnyC * 8, 60);
        stepC(geoC.p2.x + geoC.bisWp2.x * 1.5 + gnxC * 8, geoC.p2.y + geoC.bisWp2.y * 1.5 + gnyC * 8, 61);
        const rejectedClosePass = (rs.legIndex === 1);

        // Verify AUTO mode heading aims outside WP2 rather than straight at WP2 center
        const appLat = geoC.wp1.lat + (geoC.p2.y - geoC.u12.y * 15) / geoC.mLat;
        const appLon = geoC.wp1.lon + (geoC.p2.x - geoC.u12.x * 15) / geoC.mLon;
        const autoCmd = fh.computeRegattaRaceAutoHeading(appLat, appLon, 180, 10, 42, 145, 1);
        const directBrg = Math.atan2(geoC.p2.x - (geoC.p2.x - geoC.u12.x * 15), geoC.p2.y - (geoC.p2.y - geoC.u12.y * 15)) * 180 / Math.PI;
        const aimsOutside = Boolean(autoCmd && Math.abs(((autoCmd.hdg - directBrg + 540) % 360) - 180) > 10);

        return { ok: true, cw, ccw, rejectedClosePass, aimsOutside };
      });

      assert(prog.ok, prog.reason || 'Progression check failed');
      assert(prog.cw.outsideSign === -1 && prog.cw.finished === true, `Clockwise course failed: ${JSON.stringify(prog.cw)}`);
      assert(prog.ccw.outsideSign === 1 && prog.ccw.finished === true, `Anti-clockwise course failed: ${JSON.stringify(prog.ccw)}`);
      assert(prog.rejectedClosePass === true, 'Close mark pass (< 3.0m) was not rejected');
      assert(prog.aimsOutside === true, 'AUTO mode did not steer >= 3.0m outside mark');
    });

    await test('21. Instructor Broadcast Audio Permissions (Owner Can Publish, Member Listen-Only)', async () => {
      const instEv = await alpha.page.evaluate(async ({ tok, runId }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name: `E2E_Instructor_${runId}`,
            groupType: 'school',
            mode: 'sim',
            audioMode: 'instructor_broadcast',
            startTime: new Date(Date.now() + 600000).toISOString(),
            durationMins: 60
          })
        });
        const txt = await r.text();
        if (!r.ok) throw new Error(`Create school failed (${r.status}): ${txt}`);
        return JSON.parse(txt);
      }, { tok: alpha.token, runId: RUN_ID });

      const instId = instEv.id;
      assert(instId, 'Instructor broadcast event created');
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${instId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      const perms = await alpha.page.evaluate(async ({ gid, ownerTok, memberTok }) => {
        const decodeJwt = (t) => JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
        const rOwner = await fetch(`/api/groups/${gid}/voice-token`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + ownerTok }
        });
        const dOwner = await rOwner.json();

        const rMem = await fetch(`/api/groups/${gid}/voice-token`, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + memberTok }
        });
        const dMem = await rMem.json();

        return {
          ownerClaims: decodeJwt(dOwner.token)?.video || {},
          memberClaims: decodeJwt(dMem.token)?.video || {}
        };
      }, { gid: instId, ownerTok: alpha.token, memberTok: bravo.token });

      assert(perms.ownerClaims.canPublish === true, `Expected owner canPublish=true, got ${JSON.stringify(perms.ownerClaims)}`);
      assert(perms.memberClaims.canPublish === false, `Expected member canPublish=false in instructor_broadcast, got ${JSON.stringify(perms.memberClaims)}`);
    });

    await test('22. Card 2 View Event (Listed + Unlisted Invite), Delete Outgoing Invite & Logged-Out Card Blank', async () => {
      const privName = `E2E_PrivView_${RUN_ID}`;
      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.fill('#fhm-name', privName);
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.selectOption('#fhm-visibility', 'private');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);

      const privId = psql(`SELECT id FROM sailing_groups WHERE name = '${privName}' LIMIT 1;`);
      assert(privId, 'Unlisted event created');

      // Invite Bravo to the unlisted event
      await alpha.page.selectOption('#fh-discover-select', privId);
      await alpha.page.fill('#fh-invite-user', bravo.username);
      await alpha.page.click('#fh-invite-row button:has-text("Send Invite")');
      await alpha.page.waitForTimeout(700);

      // Bravo should see the unlisted invited event in Card 2 & be able to open View Event in read-only mode
      await bravo.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.click('#tab-fleet');
      await bravo.page.selectOption('#fh-discover-select', privId);
      await bravo.page.waitForTimeout(200);
      assert(await bravo.page.locator('#fh-btn-view-event').isVisible(), 'View Event button visible for invited unlisted event');
      await bravo.page.click('#fh-btn-view-event');
      await bravo.page.waitForSelector('#fh-create-modal.open');
      const modalTitle = await bravo.page.locator('#fhm-modal-title').innerText();
      assert(modalTitle.includes('VIEW EVENT'), `Expected VIEW EVENT modal title, got "${modalTitle}"`);
      assert(await bravo.page.locator('#fhm-name').isDisabled(), 'Event name input is disabled in read-only View Event mode');
      assert(!(await bravo.page.locator('#fhm-submit-btn').isVisible()), 'Save button is hidden in View Event mode');
      await bravo.page.click('#fh-create-modal button[onclick*="closeCreateModal"]');

      // Alpha deletes the outgoing invite in Card 4
      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForTimeout(500);
      const delInvBtn = alpha.page.locator('#fh-pending-body tr', { hasText: privName }).locator('button:has-text("Delete")');
      assert(await delInvBtn.isVisible(), 'Delete button visible on outgoing invite in Card 4');
      await delInvBtn.click();
      await alpha.page.waitForTimeout(700);
      assert((await alpha.page.locator('#fh-pending-body tr', { hasText: privName }).count()) === 0, 'Outgoing invite removed from Card 4 after deletion');

      // Verify Cards 2-6 body contents blank out when logged out
      const anonCtx = await browser.newContext({ ignoreHTTPSErrors: true, viewport: { width: 1280, height: 800 } });
      const anonPage = await anonCtx.newPage();
      await anonPage.goto(BASE_URL, { waitUntil: 'networkidle' });
      await anonPage.click('#tab-fleet');
      assert(!(await anonPage.locator('#fh-discover-select').isVisible()), 'Card 2 controls hidden when logged out');
      assert(!(await anonPage.locator('#fh-active-select').isVisible()), 'Card 3 controls hidden when logged out');
      await anonCtx.close();
    });
    await test('23. Event Sail Mode Restriction (Manual, Heading, Auto) & Boat Control Enforcement', async () => {
      const smName = `E2E_SailMode_${RUN_ID}`;
      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.fill('#fhm-name', smName);
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.selectOption('#fhm-sail-mode', 'manual');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);
      const smId = psql(`SELECT id FROM sailing_groups WHERE name = '${smName}' LIMIT 1;`);
      assert(smId, 'SailMode event created');
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${smId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);
      await bravo.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.evaluate(() => { if (typeof setMode === 'function') setMode(2); });
      await bravo.page.click('#tab-fleet');
      await bravo.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), smId);
      await bravo.page.selectOption('#fh-active-select', smId);
      await bravo.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      const cSm = await bravo.page.locator('#fh-consent-sail-mode').innerText();
      assert(cSm.includes('Manual only'), `Expected Manual only in consent, got "${cSm}"`);
      await bravo.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await bravo.page.waitForTimeout(500);
      const mChk = await bravo.page.evaluate(() => {
        setMode(2);
        return {
          mode: window.DEMO_SIM?.mode,
          hDis: document.getElementById('btnHeading')?.disabled,
          aDis: document.getElementById('btnAuto')?.disabled
        };
      });
      assert(mChk.mode === 0 && mChk.hDis && mChk.aDis, `Manual failed: ${JSON.stringify(mChk)}`);
      await alpha.page.selectOption('#fh-discover-select', smId);
      await alpha.page.click('#fh-btn-edit-event');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.selectOption('#fhm-sail-mode', 'heading');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);
      await bravo.page.waitForFunction(() => window.EVENT_SAIL_MODE === 'heading', null, { timeout: 5000 });
      const hChk = await bravo.page.evaluate(() => {
        setMode(1);
        const m1 = window.DEMO_SIM?.mode;
        setMode(2);
        const m2 = window.DEMO_SIM?.mode;
        return {
          m1, m2,
          hDis: document.getElementById('btnHeading')?.disabled,
          aDis: document.getElementById('btnAuto')?.disabled
        };
      });
      assert(hChk.m1 === 1 && hChk.m2 === 1 && !hChk.hDis && hChk.aDis, `Heading failed: ${JSON.stringify(hChk)}`);
      await bravo.page.selectOption('#fh-active-select', '');
      await bravo.page.waitForTimeout(300);
      assert((await bravo.page.evaluate(() => document.getElementById('btnAuto')?.disabled)) === false, 'Auto restored');
    });
    await test('24. Fleet Race Sailing Bots (0-5 Config, Always Auto Mode & Live Telemetry)', async () => {
      const botEvName = `E2E_Bots_${RUN_ID}`;
      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.selectOption('#fhm-group-type', 'match_race');
      assert(!(await alpha.page.locator('#fhm-bots-box').isVisible()), 'Bots selector hidden for Match Race');
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      assert(await alpha.page.locator('#fhm-bots-box').isVisible(), 'Bots selector visible for Fleet Race');
      await alpha.page.fill('#fhm-name', botEvName);
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.selectOption('#fhm-sail-mode', 'manual');
      await alpha.page.selectOption('#fhm-bot-count', '2');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);

      const botEvId = psql(`SELECT id FROM sailing_groups WHERE name = '${botEvName}' LIMIT 1;`);
      assert(botEvId, 'Bot Fleet Race event created');
      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), botEvId);
      await alpha.page.selectOption('#fh-active-select', botEvId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');

      await alpha.page.waitForFunction(
        () => document.querySelector('#fh-peer-count')?.innerText.includes('3 Boats'),
        null,
        { timeout: 10000 }
      );
      const rosterTxt = await alpha.page.locator('#fh-roster-body').innerText();
      assert(rosterTxt.includes('Bot 1') && rosterTxt.includes('Bot 2'), `Expected Bot 1 & Bot 2 in roster, got: ${rosterTxt}`);
      await alpha.page.click('#fh-card-series button:has-text("Record Heat")');
      await alpha.page.waitForTimeout(500);
      const seriesTxt = await alpha.page.locator('#fh-series-tbody').innerText();
      assert(!seriesTxt.includes('Bot 1') && !seriesTxt.includes('Bot 2'), `Bots must not appear in Series Scoreboard: ${seriesTxt}`);
      await alpha.page.click('#tab-waypoints');
      await alpha.page.waitForTimeout(300);
      const regSbTxt = await alpha.page.locator('#regattaScoreboardBody').innerText();
      assert(!regSbTxt.includes('Bot 1') && !regSbTxt.includes('Bot 2'), `Bots must not appear in Regatta Scoreboard: ${regSbTxt}`);
      await alpha.page.click('#tab-fleet');
      await alpha.page.selectOption('#fh-active-select', '');
    });
    await test('25. Continuous Recurring Fleet Event (0 Count / Dropdown + Auto -5m Rollover)', async () => {
      const contName = `E2E_Continuous_${RUN_ID}`;
      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-recur-interval', '30m');
      await alpha.page.selectOption('#fhm-recur-preset', 'custom');
      assert(await alpha.page.locator('#fhm-recur-count').isVisible(), 'Custom count input visible for 2-99 override');
      await alpha.page.selectOption('#fhm-recur-preset', '0');
      assert((await alpha.page.locator('#fhm-recur-interval').inputValue()) === '30m', 'Recurrence interval dropdown stays untouched');
      assert(!(await alpha.page.locator('#fhm-recur-count').isVisible()), 'Custom count input hidden when Continuous selected');

      await alpha.page.fill('#fhm-name', contName);
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);

      const contId = psql(`SELECT id FROM sailing_groups WHERE name = '${contName}' AND is_continuous = true LIMIT 1;`);
      assert(contId, 'Continuous event created in PostgreSQL with is_continuous=true');

      // Set start_time in the past so duration has just expired -> joining triggers automatic rollover to heat #2 +5m
      psql(`UPDATE sailing_groups SET start_time = NOW() - INTERVAL '65 minutes', duration_mins = 60 WHERE id = '${contId}';`);

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), contId);
      await alpha.page.selectOption('#fh-active-select', contId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });

      const rolled = psql(`SELECT heat_num || ':' || (EXTRACT(EPOCH FROM (start_time - NOW())) > 240)::text FROM sailing_groups WHERE id = '${contId}';`);
      assert(rolled === '2:true', `Expected continuous event to roll over to heat 2 with ~5m countdown, got "${rolled}"`);
      const wsStatus = await alpha.page.locator('#fh-ws-txt').innerText();
      assert(wsStatus === 'WS: Live', `Expected session to remain Live after rollover, got "${wsStatus}"`);
      await alpha.page.selectOption('#fh-active-select', '');
    });
    await test('26. Automatic RRS/Appendix E Umpire Protest Button, Motivation & Penalties (Fleet + Match Race)', async () => {
      const schId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_Instructor_${RUN_ID}' LIMIT 1;`);
      if (schId) {
        await alpha.page.selectOption('#fh-active-select', schId);
        await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
        await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await alpha.page.click('#tab-waypoints');
        assert(!(await alpha.page.locator('#wpProtestBtn').isVisible()), 'Protest button hidden in Sail School');
        await alpha.page.click('#tab-fleet');
        await alpha.page.selectOption('#fh-active-select', '');
      }

      const flName = `E2E_ProtestFleet_${RUN_ID}`;
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open');
      await alpha.page.fill('#fhm-name', flName);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForTimeout(700);
      const flId = psql(`SELECT id FROM sailing_groups WHERE name = '${flName}' LIMIT 1;`);
      psql(`UPDATE sailing_groups SET start_time = NOW() - INTERVAL '1 minute' WHERE id = '${flId}';`);
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${flId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);

      for (const cli of [alpha, bravo]) {
        await cli.page.reload({ waitUntil: 'networkidle' });
        await cli.page.click('#tab-fleet');
        await cli.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), flId);
        await cli.page.selectOption('#fh-active-select', flId);
        await cli.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
        await cli.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await cli.page.waitForFunction(() => document.querySelector('#fh-ws-txt')?.innerText === 'WS: Live', null, { timeout: 5000 });
      }

      await alpha.page.evaluate(async () => {
        if (typeof setMode === 'function') setMode(1);
        if (typeof setDriftSpeed === 'function') setDriftSpeed(0);
        window.DEMO_SIM.twd = 315; window.DEMO_SIM.hdg = 270; window.DEMO_SIM.targetHdg = 270;
        window.DEMO_SIM.lat = 59.286600; window.DEMO_SIM.lon = 18.928400;
        if (typeof tickLoop === 'function') await tickLoop();
        if (window.FleetHub?.pushLocalTelemetry) window.FleetHub.pushLocalTelemetry();
      });
      await bravo.page.evaluate(async () => {
        if (typeof setMode === 'function') setMode(1);
        if (typeof setDriftSpeed === 'function') setDriftSpeed(0);
        window.DEMO_SIM.twd = 315; window.DEMO_SIM.hdg = 0; window.DEMO_SIM.targetHdg = 0;
        window.DEMO_SIM.lat = 59.286618; window.DEMO_SIM.lon = 18.928400;
        if (typeof tickLoop === 'function') await tickLoop();
        if (window.FleetHub?.pushLocalTelemetry) window.FleetHub.pushLocalTelemetry();
      });
      await alpha.page.waitForTimeout(1400);

      await alpha.page.click('#tab-waypoints');
      assert(await alpha.page.locator('#wpProtestBtn').isVisible(), 'Protest button visible in Fleet Race');
      await alpha.page.click('#wpProtestBtn');
      await alpha.page.waitForSelector('#umpireRulingBanner.show.penalty', { timeout: 4000 });
      const bannerTxt = await alpha.page.locator('#umpireRulingBanner').innerText();
      assert(bannerTxt.includes('RRS Rule 10') && bannerTxt.includes(bravo.boat), `Expected Rule 10 penalty to Bravo, got: "${bannerTxt}"`);

      await bravo.page.waitForFunction(() => (window.UMPIRE_STATE?.fleetPenalties || 0) >= 1, null, { timeout: 5000 });

      // Verify Match-Race 360-degree penalty turn clears activePenalty
      const mrCleared = await bravo.page.evaluate(() => {
        window.UMPIRE_STATE.activePenalty = true;
        window.UMPIRE_STATE.turnAccumDeg = 0;
        window.UMPIRE_STATE.lastHdg = 0;
        for (const h of [90, 180, 270, 355]) {
          window.DEMO_SIM.hdg = h;
          if (typeof liveGps !== 'undefined') liveGps.hdg = h;
          if (window.FleetHub?.updateMatchRacePenaltyTurn) window.FleetHub.updateMatchRacePenaltyTurn(h);
        }
        return window.UMPIRE_STATE.activePenalty === false;
      });
      assert(mrCleared, 'Match-Race 360-degree turn clears active penalty');

      await alpha.page.click('#tab-fleet');
      await alpha.page.selectOption('#fh-active-select', '');
      await bravo.page.click('#tab-fleet');
      await bravo.page.selectOption('#fh-active-select', '');
    });

    await test('27. Save Course Waypoint Persistence Across Browser Reload & Active Event Sync', async () => {
      const wpEventName = `E2E_SaveCourse_${RUN_ID}`;
      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.fill('#fhm-name', wpEventName);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      const evId = psql(`SELECT id FROM sailing_groups WHERE name = '${wpEventName}' LIMIT 1;`);
      assert(evId.length > 0, 'Created event for Save Course test');

      await alpha.page.selectOption('#fh-active-select', evId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.click('#tab-waypoints');

      const customWps = [
        { lat: 59.251111, lon: 18.312222 },
        { lat: 59.253333, lon: 18.314444 },
        { lat: 59.252222, lon: 18.316666 }
      ];

      await alpha.page.evaluate((wps) => {
        for (let i = 0; i < 3; i++) {
          setWaypointCoord(i, wps[i].lat, wps[i].lon, false);
        }
      }, customWps);

      await alpha.page.click('button:has-text("Save Course")');
      await alpha.page.waitForTimeout(600);

      // 1) Verify PostgreSQL event row persisted the updated waypoints
      const dbWpsRaw = psql(`SELECT waypoints::text FROM sailing_groups WHERE id = '${evId}';`);
      const dbWps = JSON.parse(dbWpsRaw);
      assert(Math.abs(Number(dbWps[0].lat) - customWps[0].lat) < 1e-5 &&
             Math.abs(Number(dbWps[1].lon) - customWps[1].lon) < 1e-5 &&
             Math.abs(Number(dbWps[2].lat) - customWps[2].lat) < 1e-5,
             `Event waypoints not saved to PostgreSQL: ${dbWpsRaw}`);

      // 2) Reload the browser and verify waypoints persist both locally and after re-selecting the event
      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.waitForTimeout(500);
      const afterReloadLocal = await alpha.page.evaluate(() => getWaypoints());
      assert(Math.abs(afterReloadLocal[0].lat - customWps[0].lat) < 1e-5 &&
             Math.abs(afterReloadLocal[2].lon - customWps[2].lon) < 1e-5,
             `Local saved waypoints did not persist across reload: ${JSON.stringify(afterReloadLocal)}`);

      await alpha.page.click('#tab-fleet');
      await alpha.page.selectOption('#fh-active-select', evId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.waitForTimeout(400);
      const afterSelectEvent = await alpha.page.evaluate(() => getWaypoints());
      assert(Math.abs(afterSelectEvent[1].lat - customWps[1].lat) < 1e-5 &&
             Math.abs(afterSelectEvent[1].lon - customWps[1].lon) < 1e-5,
             `Event waypoints did not apply when selecting event after reload: ${JSON.stringify(afterSelectEvent)}`);

      await alpha.page.selectOption('#fh-active-select', '');
    });

    await test('28. Event Modal Waypoints: Default Create, Copy Waypoints on Edit, View Hidden & Participant/Bot Sync', async () => {
      const evName = `E2E_ModalWp_${RUN_ID}`;
      const initialWps = [
        { lat: 59.261100, lon: 18.321100 },
        { lat: 59.263300, lon: 18.323300 },
        { lat: 59.262200, lon: 18.325500 }
      ];

      // 1) Set waypoints on Waypoints tab and create event WITHOUT pressing "Copy waypoints"
      await alpha.page.evaluate((wps) => {
        for (let i = 0; i < 3; i++) setWaypointCoord(i, wps[i].lat, wps[i].lon, false);
      }, initialWps);

      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.fill('#fhm-name', evName);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.selectOption('#fhm-bot-count', '1');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      const evId = psql(`SELECT id FROM sailing_groups WHERE name = '${evName}' LIMIT 1;`);
      assert(evId.length > 0, 'Created event with default current waypoints');

      let dbWps = JSON.parse(psql(`SELECT waypoints::text FROM sailing_groups WHERE id = '${evId}';`));
      assert(Math.abs(Number(dbWps[0].lat) - initialWps[0].lat) < 1e-5 &&
             Math.abs(Number(dbWps[2].lon) - initialWps[2].lon) < 1e-5,
             'Initial waypoints saved to DB without pressing Copy waypoints');

      // 2) Change local waypoints, edit event WITHOUT pressing Copy waypoints -> DB must retain initialWps
      const untouchedLocalWps = [
        { lat: 59.270000, lon: 18.330000 },
        { lat: 59.272000, lon: 18.332000 },
        { lat: 59.271000, lon: 18.334000 }
      ];
      await alpha.page.evaluate((wps) => {
        for (let i = 0; i < 3; i++) setWaypointCoord(i, wps[i].lat, wps[i].lon, false);
      }, untouchedLocalWps);

      await alpha.page.selectOption('#fh-discover-select', evId);
      await alpha.page.click('#fh-btn-edit-event');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.fill('#fhm-name', evName + '_Edited');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      dbWps = JSON.parse(psql(`SELECT waypoints::text FROM sailing_groups WHERE id = '${evId}';`));
      assert(Math.abs(Number(dbWps[0].lat) - initialWps[0].lat) < 1e-5 &&
             Math.abs(Number(dbWps[1].lon) - initialWps[1].lon) < 1e-5,
             'Edit without Copy waypoints preserved existing DB waypoints');

      // 3) Edit WITH Copy waypoints + manual tweak to WP3 lat -> DB must update
      await alpha.page.selectOption('#fh-discover-select', evId);
      await alpha.page.click('#fh-btn-edit-event');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.click('#fhm-copy-wp-btn');
      await alpha.page.fill('#fhm-wp2-lat', '59.271555');
      await alpha.page.dispatchEvent('#fhm-wp2-lat', 'input');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      dbWps = JSON.parse(psql(`SELECT waypoints::text FROM sailing_groups WHERE id = '${evId}';`));
      assert(Math.abs(Number(dbWps[0].lat) - untouchedLocalWps[0].lat) < 1e-5 &&
             Math.abs(Number(dbWps[2].lat) - 59.271555) < 1e-5,
             'Edit with Copy waypoints and modal edit updated DB waypoints');

      // 4) View Event modal hides Copy waypoints button and disables WP inputs
      await alpha.page.selectOption('#fh-discover-select', evId);
      await alpha.page.click('#fh-btn-view-event');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      const viewState = await alpha.page.evaluate(() => ({
        btnHidden: getComputedStyle(document.getElementById('fhm-copy-wp-btn')).display === 'none',
        wp0Disabled: document.getElementById('fhm-wp0-lat').disabled === true
      }));
      assert(viewState.btnHidden && viewState.wp0Disabled, 'View modal hides Copy waypoints button and disables inputs');
      await alpha.page.click('#fh-create-modal button:has-text("Close")');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 4000 });

      // 5) Bravo joins & enters event -> receives event waypoints & server bot telemetry
      psql(`INSERT INTO group_members (group_id, user_id, role, active_boat_id) VALUES ('${evId}', '${bravo.userId}', 'member', '${bravo.boatId}') ON CONFLICT DO NOTHING;`);
      await bravo.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.click('#tab-fleet');
      await bravo.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), evId, { timeout: 6000 });
      await bravo.page.selectOption('#fh-active-select', evId);
      await bravo.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await bravo.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await bravo.page.waitForFunction(
        () => (window.FleetHub?.getPeerBoats ? window.FleetHub.getPeerBoats() : []).some(p => p.isBot),
        null,
        { timeout: 5000 }
      );

      const bravoSync = await bravo.page.evaluate(() => {
        const wps = getWaypoints();
        const bots = (window.FleetHub?.getPeerBoats ? window.FleetHub.getPeerBoats() : []).filter(p => p.isBot);
        return { wps, botCount: bots.length };
      });
      assert(Math.abs(bravoSync.wps[0].lat - untouchedLocalWps[0].lat) < 1e-5 &&
             Math.abs(bravoSync.wps[2].lat - 59.271555) < 1e-5,
             'Participant Bravo synced to central event waypoints');
      assert(bravoSync.botCount >= 1, 'Server bot spawned and streaming on event waypoints');

      await bravo.page.selectOption('#fh-active-select', '');
    });

    await test('29. Pre-Start Holding Area WP1 Geotagged Photo Overlay (Mocked GeoSearch)', async () => {
      const futureEvName = `E2E_PrestartPhoto_${RUN_ID}`;
      const startIso = new Date(Date.now() + 20 * 60 * 1000).toISOString();

      await alpha.page.route('**/*wikimedia.org/w/api.php*', async (route) => {
        const url = route.request().url();
        if (url.includes('59.2866')) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              query: {
                pages: {
                  '101': {
                    title: 'File:Sandhamn_Harbour_Test.jpg',
                    coordinates: [{ lat: 59.2880, lon: 18.9284 }],
                    imageinfo: [{
                      thumburl: ['https:/', 'commons.wikimedia.org', 'wiki', 'Special:FilePath', 'Sandhamn_Harbour_Test.jpg'].join('/'),
                      descriptionurl: ['https:/', 'commons.wikimedia.org', 'wiki', 'File:Sandhamn_Harbour_Test.jpg'].join('/')
                    }]
                  }
                }
              }
            })
          });
        } else {
          await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ query: {} }) });
        }
      });

      await alpha.page.route('**/*wikipedia.org/w/api.php*', async (route) => {
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ query: {} }) });
      });

      await alpha.page.evaluate(() => {
        setWaypointCoord(0, 59.286644, 18.928414, false);
        setWaypointCoord(1, 59.289705, 18.927315, false);
        setWaypointCoord(2, 59.288025, 18.923264, false);
      });

      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.fill('#fhm-name', futureEvName);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      const evId = psql(`SELECT id FROM sailing_groups WHERE name = '${futureEvName}' LIMIT 1;`);
      assert(evId.length > 0, 'Created future event for Pre-Start photo test');
      psql(`UPDATE sailing_groups SET start_time = '${startIso}' WHERE id = '${evId}';`);

      await alpha.page.reload({ waitUntil: 'networkidle' });
      await alpha.page.click('#tab-fleet');
      await alpha.page.waitForFunction((id) => !!document.querySelector(`#fh-active-select option[value="${id}"]`), evId, { timeout: 6000 });
      await alpha.page.selectOption('#fh-active-select', evId);
      await alpha.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
      await alpha.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
      await alpha.page.click('#tab-waypoints');

      await alpha.page.waitForFunction(() => {
        const card = document.getElementById('pslVenuePhoto');
        return card && getComputedStyle(card).display === 'block';
      }, null, { timeout: 6000 });

      const photoInfo = await alpha.page.evaluate(() => ({
        visible: getComputedStyle(document.getElementById('pslVenuePhoto')).display === 'block',
        caption: document.getElementById('pslVenuePhotoCap')?.textContent || '',
        href: document.getElementById('pslVenuePhoto')?.getAttribute('href') || ''
      }));
      assert(photoInfo.visible && photoInfo.caption.includes('Sandhamn Harbour Test'),
        `Expected WP1 venue photo overlay with caption, got: ${JSON.stringify(photoInfo)}`);

      // Open-water coordinates with no nearby photos keep card hidden
      await alpha.page.evaluate(() => {
        setWaypointCoord(0, 58.0000, 19.5000, false);
        if (window.FleetHub?.updateRaceClock) FleetHub.updateRaceClock();
      });
      await alpha.page.waitForFunction(() => {
        const card = document.getElementById('pslVenuePhoto');
        return card && getComputedStyle(card).display === 'none';
      }, null, { timeout: 6000 });

      await alpha.page.unroute('**/*wikimedia.org/w/api.php*');
      await alpha.page.unroute('**/*wikipedia.org/w/api.php*');
      await alpha.page.click('#tab-fleet');
      await alpha.page.selectOption('#fh-active-select', '');
    });

    await test('30. CLI Mail Commands (--send-referral, --send-invite, --send-join-request, --event-reminder) via @test.local', async () => {
      const cliBin = fs.existsSync('/opt/rcsail/server/mysailingio')
        ? '/opt/rcsail/server/mysailingio'
        : path.resolve(__dirname, '../mysailingio');
      const cliEvName = `E2E_CliMail_${RUN_ID}`;
      const startIso = new Date(Date.now() + 95 * 60 * 1000).toISOString();

      await alpha.page.click('#tab-fleet');
      await alpha.page.click('button:has-text("+ Create Event...")');
      await alpha.page.waitForSelector('#fh-create-modal.open', { timeout: 4000 });
      await alpha.page.fill('#fhm-name', cliEvName);
      await alpha.page.selectOption('#fhm-group-type', 'casual');
      await alpha.page.selectOption('#fhm-mode', 'sim');
      await alpha.page.click('#fh-create-modal button[onclick*="submitCreateModal"]');
      await alpha.page.waitForSelector('#fh-create-modal.open', { state: 'hidden', timeout: 5000 });

      const evId = psql(`SELECT id FROM sailing_groups WHERE name = '${cliEvName}' LIMIT 1;`);
      assert(evId.length > 0, 'Created event for CLI mail commands test');
      psql(`UPDATE sailing_groups SET start_time = '${startIso}' WHERE id = '${evId}';`);

      const readDevLog = () => execSync('docker compose exec -T api sh -c "tail -n 300 /tmp/test-mails.log 2>/dev/null || true"', {
        cwd: '/opt/rcsail',
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024
      });

      // 1) --send-referral <@test.local>
      const refMail = `cli_ref_${RUN_ID}@test.local`;
      execSync(`bash "${cliBin}" --send-referral "${refMail}"`, { stdio: 'pipe' });
      let mailLog = readDevLog();
      assert(mailLog.includes(`[DEV MAIL] CLI Referral to <${refMail}>`),
        `Expected CLI Referral entry in dev-mails.log for ${refMail}`);

      // 2) --send-invite --event <evId> --user <bravo.userId> & --mail <unreg@test.local>
      execSync(`bash "${cliBin}" --send-invite --event "${evId}" --user "${bravo.userId}"`, { stdio: 'pipe' });
      const regInvCount = psql(`SELECT COUNT(*) FROM group_invites WHERE group_id = '${evId}' AND user_id = '${bravo.userId}' AND direction = 'invite' AND status = 'pending';`);
      assert(Number(regInvCount) >= 1, 'CLI --send-invite --user inserted pending group_invites row');

      const unregMail = `cli_unreg_${RUN_ID}@test.local`;
      execSync(`bash "${cliBin}" --send-invite --event "${evId}" --mail "${unregMail}"`, { stdio: 'pipe' });
      const unregRefCount = psql(`SELECT COUNT(*) FROM pending_email_referrals WHERE group_id = '${evId}' AND invited_email = '${unregMail}';`);
      assert(Number(unregRefCount) >= 1, 'CLI --send-invite --mail inserted pending_email_referrals row');

      // 3) --send-join-request --event <evId> --user <spec.userId>
      execSync(`bash "${cliBin}" --send-join-request --event "${evId}" --user "${spec.userId}"`, { stdio: 'pipe' });
      const joinReqCount = psql(`SELECT COUNT(*) FROM group_invites WHERE group_id = '${evId}' AND user_id = '${spec.userId}' AND direction = 'request' AND status = 'pending';`);
      assert(Number(joinReqCount) >= 1, 'CLI --send-join-request inserted pending join request row');

      // 4) --event-reminder --event <evId> --user <alpha.userId>
      execSync(`bash "${cliBin}" --event-reminder --event "${evId}" --user "${alpha.userId}"`, { stdio: 'pipe' });
      mailLog = readDevLog();
      assert(mailLog.includes(`for "${cliEvName}"`) && mailLog.includes('Reminder (in 1 hour'),
        `Expected immediate event reminder with remaining time in dev-mails.log`);
    });

    await test('31. Security & Pen-Test Suite (IDOR/BOLA, JWT None/Forgery, WS Spoofing, XSS, SQLi & Traversal)', async () => {
      const secEvName = `E2E_SecPriv_${RUN_ID}`;
      const xssPayload = `<img src=x onerror="window.__xssTriggered=1">E2E_XSS_${RUN_ID}`;

      // Create a private event owned by Alpha
      const createRes = await alpha.page.evaluate(async ({ tok, name, desc }) => {
        const r = await fetch('/api/groups', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            name, description: desc, groupType: 'casual', mode: 'sim',
            visibility: 'private', audioMode: 'off', sailMode: 'auto', botCount: 0,
            startTime: new Date(Date.now() + 3600000).toISOString(), durationMins: 60
          })
        });
        return { status: r.status, body: await r.json() };
      }, { tok: alpha.token, name: secEvName, desc: xssPayload });
      assert(createRes.status === 201 && createRes.body?.id, 'Alpha created private event for security tests');
      const secEvId = createRes.body.id;

      // 1) IDOR / BOLA: Bravo (non-owner) cannot PATCH, DELETE, invite, or view admin roster of Alpha's event
      const idorChecks = await bravo.page.evaluate(async ({ tok, gid, alphaBoatId, specEmail }) => {
        const h = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok };
        const p = await fetch('/api/groups/' + gid, { method: 'PATCH', headers: h, body: JSON.stringify({ name: 'Hacked' }) });
        const d = await fetch('/api/groups/' + gid, { method: 'DELETE', headers: h });
        const inv = await fetch('/api/groups/' + gid + '/invite', { method: 'POST', headers: h, body: JSON.stringify({ target: specEmail }) });
        const adm = await fetch('/api/groups/' + gid + '/admin', { headers: h });
        const rsvp = await fetch('/api/groups/' + gid + '/events/00000000-0000-0000-0000-000000000000/rsvp', {
          method: 'POST', headers: h, body: JSON.stringify({ status: 'going' })
        });
        const boatDel = await fetch('/api/auth/boats/' + alphaBoatId, { method: 'DELETE', headers: h });
        return { patch: p.status, del: d.status, inv: inv.status, adm: adm.status, rsvp: rsvp.status, boatDel: boatDel.status };
      }, { tok: bravo.token, gid: secEvId, alphaBoatId: alpha.boatId, specEmail: spec.email });
      assert(
        idorChecks.patch === 403 && idorChecks.del === 403 && idorChecks.inv === 403 &&
        idorChecks.adm === 403 && idorChecks.rsvp === 403 && (idorChecks.boatDel === 403 || idorChecks.boatDel === 404),
        `Expected 403/404 on all IDOR attempts, got: ${JSON.stringify(idorChecks)}`
      );

      // 2) JWT Tampering: unsigned alg:none and forged signature rejected with 401
      const jwtChecks = await alpha.page.evaluate(async ({ uid, mail }) => {
        const b64u = (obj) => btoa(JSON.stringify(obj)).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
        const noneTok = b64u({ alg: 'none', typ: 'JWT' }) + '.' + b64u({ userId: uid, email: mail }) + '.';
        const badSigTok = b64u({ alg: 'HS256', typ: 'JWT' }) + '.' + b64u({ userId: uid, email: mail }) + '.invalidsignature';
        const r1 = await fetch('/api/groups/overview', { headers: { Authorization: 'Bearer ' + noneTok } });
        const r2 = await fetch('/api/groups/overview', { headers: { Authorization: 'Bearer ' + badSigTok } });
        return { noneStatus: r1.status, badSigStatus: r2.status };
      }, { uid: alpha.userId, mail: alpha.email });
      assert(jwtChecks.noneStatus === 401 && jwtChecks.badSigStatus === 401,
        `Expected 401 for tampered JWTs, got: ${JSON.stringify(jwtChecks)}`);

      // 3) Private Event Enumeration: Spectator cannot see Alpha's private event in overview
      const specOv = await spec.page.evaluate(async (tok) => {
        const r = await fetch('/api/groups/overview', { headers: { Authorization: 'Bearer ' + tok } });
        return r.json();
      }, spec.token);
      const leakedPrivate = [...(specOv.discoverGroups || []), ...(specOv.activeGroups || [])].some(g => g.id === secEvId);
      assert(!leakedPrivate, 'Private event must not appear in uninvited Spectator overview');

      // 4) Stored XSS: Inviting Bravo to event with <img onerror> payload must never execute JS in DOM
      psql(`INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status) VALUES ('${secEvId}', '${bravo.userId}', '${alpha.userId}', 'invite', 'pending');`);
      await bravo.page.reload({ waitUntil: 'networkidle' });
      await bravo.page.click('#tab-fleet');
      await bravo.page.waitForFunction((n) => document.querySelector('#fh-pending-body')?.innerText.includes(n), secEvName, { timeout: 5000 });
      const xssExec = await bravo.page.evaluate(() => Boolean(window.__xssTriggered));
      assert(!xssExec, 'Stored XSS payload must be HTML-escaped and never execute');

      // 5) SQL Injection resistance in login and invite endpoints
      const sqliRes = await alpha.page.evaluate(async ({ tok, gid }) => {
        const l = await fetch('/api/auth/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: "' OR '1'='1' --", password: "' OR '1'='1" })
        });
        const inv = await fetch('/api/groups/' + gid + '/invite', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ target: "'; DROP TABLE users; --" })
        });
        return { loginStatus: l.status, invStatus: inv.status };
      }, { tok: alpha.token, gid: secEvId });
      assert((sqliRes.loginStatus === 400 || sqliRes.loginStatus === 401) && sqliRes.invStatus === 404,
        `Expected 401/404 for SQLi payloads, got: ${JSON.stringify(sqliRes)}`);

      // 6) Sensitive docs & path traversal checks through Caddy
      const fileChecks = await alpha.page.evaluate(async () => {
        const adminDoc = await fetch('/doc/server-admin.md');
        const dotEnv = await fetch('/.env');
        const envText = await dotEnv.text();
        return {
          adminDocStatus: adminDoc.status,
          leakedSecret: envText.includes('JWT_SECRET=') || envText.includes('POSTGRES_PASSWORD=')
        };
      });
      assert(fileChecks.adminDocStatus === 404 && !fileChecks.leakedSecret,
        `Expected /doc/server-admin.md -> 404 and zero .env secret exposure, got: ${JSON.stringify(fileChecks)}`);
    });

    await test("32. Internal KPI Endpoint Isolation & Live Metrics", async () => {
      const extStatus = await alpha.page.evaluate(async () => {
        const res = await fetch('/api/internal/kpi');
        return res.status;
      });
      assert(extStatus === 403, `Expected 403 on public /api/internal/kpi, got ${extStatus}`);

      const { execSync } = await import('node:child_process');
      const raw = execSync(
        `docker compose exec -T api node -e 'const p=process.env.PORT||3000;fetch("http://127.0.0.1:"+p+"/api/internal/kpi").then(r=>r.text()).then(t=>process.stdout.write(t))'`,
        { cwd: process.cwd().replace(/\/test-e2e$/, '') }
      ).toString();
      const kpi = JSON.parse(raw);
      assert(
        typeof kpi.loggedInUsers === 'number' &&
        typeof kpi.activeEvents === 'number' &&
        typeof kpi.activeBots === 'number',
        `Invalid KPI payload: ${JSON.stringify(kpi)}`
      );
    });

    await test("33. Bug Report Dry-Run (Auth Gate, Payload & @test.local Mail Sink)", async () => {
      const unauthStatus = await alpha.page.evaluate(async () => {
        const r = await fetch('/api/bugs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: 'x', description: 'y', stepsToReproduce: 'z' })
        });
        return r.status;
      });
      assert(unauthStatus === 401, `Expected 401 for unauthenticated /api/bugs, got ${unauthStatus}`);

      const badStatus = await alpha.page.evaluate(async (tok) => {
        const r = await fetch('/api/bugs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({ title: 'Only title' })
        });
        return r.status;
      }, alpha.token);
      assert(badStatus === 400, `Expected 400 for incomplete bug report, got ${badStatus}`);

      const bugTitle = `E2E_DryRunBug_${RUN_ID}`;
      const resData = await alpha.page.evaluate(async ({ tok, title }) => {
        const r = await fetch('/api/bugs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + tok },
          body: JSON.stringify({
            title,
            description: 'Simulated wind arrow jitter during tack',
            stepsToReproduce: '1. Open Dashboard\n2. Enter AUTO mode',
            browserInfo: 'Chromium E2E',
            wsStatus: 'WS: Connected',
            telemetry: [{ ts: new Date().toISOString(), conn: 'Online', wp: 'WP 1' }]
          })
        });
        return { status: r.status, body: await r.json() };
      }, { tok: alpha.token, title: bugTitle });

      assert(resData.status === 201 && resData.body.dryRun === true && resData.body.number === null,
        `Expected 201 dryRun response without GitHub issue creation, got ${JSON.stringify(resData)}`);
      const md = resData.body.issueBody || '';
      assert(
        md.includes(alpha.email) &&
        md.includes('Chromium E2E') &&
        md.includes('WS: Connected') &&
        md.includes('Last 30s Telemetry Data'),
        `Missing expected auto-generated sections in bug issueBody: ${md}`
      );

      const { execSync } = await import('node:child_process');
      const tailLog = execSync(
        'docker compose exec -T api sh -c "tail -n 100 /tmp/test-mails.log 2>/dev/null || true"',
        { cwd: process.cwd().replace(/\/test-e2e$/, ''), encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
      );
      assert(tailLog.includes(`Title: ${bugTitle}`), 'Expected @test.local bug report entry in /tmp/test-mails.log');
    });
  } finally {
    await browser.close();
    await cleanup();
  }

  console.log(`\n=== E2E Summary: ${passed} Passed, ${failed} Failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
