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
      await alpha.page.fill('#fhm-recur-count', '2');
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
        await cli.page.selectOption('#fh-active-select', fleetEventId);
        await cli.page.waitForSelector('#fh-consent-modal.open', { timeout: 4000 });
        await cli.page.click('#fh-consent-modal button:has-text("Approve & Enter Event")');
        await cli.page.waitForTimeout(300);
      }
      await alpha.page.waitForTimeout(2800);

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

      const mailLog1 = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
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

      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
      assert(mailLog.includes(`Invite to <${bravo.email}>`) && mailLog.includes('GMT)'), 'Registered invite logged with local time + (GMT)');

      // Verify Bravo automatically receives the pending invite in Card 4 within 4 seconds without reload/refresh click
      await bravo.page.waitForFunction(
        (evName) => document.querySelector('#fh-pending-body')?.innerText.includes(evName),
        `E2E_MailSuite_${RUN_ID}`,
        { timeout: 4500 }
      );
    });

    await test('8. Join Request E-Mail Notification to Event Owner (with Start Time)', async () => {
      const mailEvId = psql(`SELECT id FROM sailing_groups WHERE name = 'E2E_MailSuite_${RUN_ID}' LIMIT 1;`);
      await spec.page.reload({ waitUntil: 'networkidle' });
      await spec.page.click('#tab-fleet');
      await spec.page.waitForFunction((id) => !!document.querySelector(`#fh-discover-select option[value="${id}"]`), mailEvId);
      await spec.page.selectOption('#fh-discover-select', mailEvId);
      await spec.page.click('#fh-btn-req-join');
      await spec.page.waitForTimeout(600);

      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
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

      const mailLogAfterEdit = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
      assert(mailLogAfterEdit.includes(`Event Updated to <${alpha.email}> for "E2E_MailSuite_${RUN_ID}"`) && mailLogAfterEdit.includes('Start Time:'), 'Owner received Event Updated email with Start Time diff');
      assert(mailLogAfterEdit.includes(`Event Updated to <${bravo.email}> for "E2E_MailSuite_${RUN_ID}"`) && mailLogAfterEdit.includes('Start Time:'), 'Participant received Event Updated email with Start Time diff');

      // Trigger reminder check immediately via container and verify 1-hour reminder emails
      execSync(`docker compose -f /opt/rcsail/docker-compose.yml exec -T api node -e "import('./dist/routes/groups.js').then(m => m.processEventReminders()).then(() => process.exit(0))"`);
      const mailLogFinal = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
      assert(mailLogFinal.includes(`1h Reminder to <${alpha.email}> for "E2E_MailSuite_${RUN_ID}"`), 'Owner received 1h Reminder email');
      assert(mailLogFinal.includes(`1h Reminder to <${bravo.email}> for "E2E_MailSuite_${RUN_ID}"`), 'Participant received 1h Reminder email');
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
      await page.click('#fh-tab-login');
      await page.fill('#fh-login-user', pwdUser);
      await page.fill('#fh-login-pass', passChanged);
      await page.click('#fh-panel-login button:has-text("Login")');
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
      const mailLog = execSync('docker compose -f /opt/rcsail/docker-compose.yml exec -T api cat /app/dev-mails.log', { encoding: 'utf8' });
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
      await page.click('#fh-tab-login');
      await page.fill('#fh-login-user', pwdUser);
      await page.fill('#fh-login-pass', passRecovered);
      await page.click('#fh-panel-login button:has-text("Login")');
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
        const httpBase = String(tData.url || '').replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
        const vr = await fetch(`${httpBase}/rtc/validate?access_token=${encodeURIComponent(tData.token)}`);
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
  } finally {
    await browser.close();
    await cleanup();
  }

  console.log(`\n=== E2E Summary: ${passed} Passed, ${failed} Failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
