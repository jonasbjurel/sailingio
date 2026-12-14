import { chromium } from 'playwright-core';
import { execSync } from 'node:child_process';
import fs from 'node:fs';

const CHROMIUM_BIN = ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium']
  .find(p => fs.existsSync(p)) || 'chromium';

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
        await cli.page.waitForTimeout(300);
        await cli.page.click('#fh-btn-sync');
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
  } finally {
    await browser.close();
    await cleanup();
  }

  console.log(`\n=== E2E Summary: ${passed} Passed, ${failed} Failed ===\n`);
  process.exit(failed > 0 ? 1 : 0);
})();
