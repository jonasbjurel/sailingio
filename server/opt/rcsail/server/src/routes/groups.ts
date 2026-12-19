import { Router, Response } from 'express';
import { query } from '../db.js';
import { AuthRequest, requireAuth } from '../middleware/auth.js';
import { getPublicSiteBaseUrl } from '../config.js';
import { sendReferralInviteEmail, sendRegisteredInviteEmail, sendJoinRequestOwnerEmail, sendEventReminderEmail, sendEventUpdatedEmail, formatEventTime } from '../mailer.js';
import { forceEndGroupSession } from '../wsHub.js';

const router = Router();

query(`
  CREATE TABLE IF NOT EXISTS race_results (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    group_id UUID NOT NULL REFERENCES sailing_groups(id) ON DELETE CASCADE,
    race_num INT NOT NULL DEFAULT 1,
    boat_id TEXT NOT NULL,
    boat_name TEXT NOT NULL,
    hull_color TEXT DEFAULT '#00C7BE',
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    place INT NOT NULL,
    points NUMERIC(6,2) NOT NULL,
    finish_time_sec INT DEFAULT 0,
    ocs_count INT DEFAULT 0,
    status TEXT DEFAULT 'FINISHED',
    recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (group_id, race_num, boat_id)
  );
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS reminder_sent_at TIMESTAMPTZ;
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS email_reminders BOOLEAN NOT NULL DEFAULT true;
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS sail_mode TEXT DEFAULT 'auto';
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS bot_count INT DEFAULT 0;
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS is_continuous BOOLEAN DEFAULT false;
  ALTER TABLE sailing_groups ADD COLUMN IF NOT EXISTS heat_num INT DEFAULT 1;
  ALTER TABLE sailing_groups DROP CONSTRAINT IF EXISTS sailing_groups_visibility_check;
  ALTER TABLE sailing_groups ADD CONSTRAINT sailing_groups_visibility_check CHECK (visibility IN ('listed', 'unlisted', 'private'));
  ALTER TABLE sailing_groups DROP CONSTRAINT IF EXISTS sailing_groups_group_type_check;
  ALTER TABLE sailing_groups ADD CONSTRAINT sailing_groups_group_type_check CHECK (group_type IN ('casual', 'match_race', 'school', 'sail_school'));
  ALTER TABLE race_results ADD COLUMN IF NOT EXISTS protest_penalties INT DEFAULT 0;
  CREATE TABLE IF NOT EXISTS pending_email_referrals (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), group_id UUID NOT NULL REFERENCES sailing_groups(id) ON DELETE CASCADE, invited_email TEXT NOT NULL, invited_by UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (group_id, invited_email));
`).catch((err: any) => console.error('schema init error:', err));


async function canViewGroup(groupId: string, userId: string): Promise<boolean> {
  const rows = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM sailing_groups sg
     LEFT JOIN group_members gm ON gm.group_id = sg.id AND gm.user_id = $2
     WHERE sg.id = $1 AND (sg.visibility = 'public' OR gm.user_id IS NOT NULL)
     LIMIT 1`,
    [groupId, userId]
  );
  return rows.length > 0;
}

async function getMemberRole(groupId: string, userId: string): Promise<string | null> {
  const rows = await query<{ role: string }>('SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, userId]);
  return rows[0]?.role || null;
}

// GET /api/groups/overview — Populates dropdowns + pending invites
router.get('/overview', requireAuth, async (req: AuthRequest, res: Response) => {
  const userId = req.user!.userId;

  const activeGroups = await query(
    `SELECT sg.*, gm.role AS my_role, gm.active_boat_id, p.alias AS owner_alias
     FROM sailing_groups sg
     JOIN group_members gm ON gm.group_id = sg.id
     JOIN profiles p ON p.user_id = sg.owner_id
     WHERE gm.user_id = $1
     ORDER BY sg.name ASC`,
    [userId]
  );

  const discoverGroups = await query(
    `SELECT sg.*,
            p.alias AS owner_alias, p.hometown AS owner_hometown,
            (SELECT COUNT(*)::int FROM group_members gm2 WHERE gm2.group_id = sg.id) AS member_count,
            EXISTS (
              SELECT 1 FROM group_invites gi
              WHERE gi.group_id = sg.id AND gi.user_id = $1 AND gi.direction = 'invite' AND gi.status = 'pending'
            ) AS has_pending_invite
     FROM sailing_groups sg
     JOIN profiles p ON p.user_id = sg.owner_id
     WHERE (
         (sg.visibility = 'listed' AND (sg.start_time + (sg.duration_mins || ' minutes')::interval) > NOW())
         OR EXISTS (
           SELECT 1 FROM group_invites gi
           WHERE gi.group_id = sg.id AND gi.user_id = $1 AND gi.direction = 'invite' AND gi.status = 'pending'
         )
       )
       AND NOT EXISTS (SELECT 1 FROM group_members gm WHERE gm.group_id = sg.id AND gm.user_id = $1)
     ORDER BY sg.created_at DESC`,
    [userId]
  );

  const incomingInvites = await query(
    `SELECT gi.*, sg.name AS group_name, sg.group_type, sg.mode, p.alias AS from_alias
     FROM group_invites gi
     JOIN sailing_groups sg ON sg.id = gi.group_id
     JOIN profiles p ON p.user_id = gi.initiated_by
     WHERE gi.user_id = $1 AND gi.direction = 'invite' AND gi.status = 'pending'`,
    [userId]
  );

  res.json({
    activeGroups,
    managedGroups: activeGroups.filter((g) => g.my_role === 'owner' || g.my_role === 'admin'),
    discoverGroups,
    incomingInvites,
  });
});

// POST /api/groups — Create a new Fleet / Event
router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  const {
    name, description, visibility, groupType, mode, audioMode,
    locationName, locationLat, locationLon, startTime, durationMins,
    sharedTelemetry, simWeather, oneDesign, matchRaceCfg, sailMode, botCount, waypoints,
    recurrenceInterval, recurrenceCount, isContinuous, emailReminders
  } = req.body;
  const safeEmailReminders = emailReminders !== false;
  const safeSailMode = ['auto', 'heading', 'manual'].includes(sailMode) ? sailMode : 'auto';
  const safeBotCount = (groupType || 'casual') === 'casual' ? Math.max(0, Math.min(5, Math.floor(Number(botCount) || 0))) : 0;

  if (!name || name.trim().length < 3) {
    res.status(400).json({ error: 'Event name must be at least 3 characters.' });
    return;
  }

  const safeDesc = String(description || '').slice(0, 360);
  const safeGroupType = ['casual', 'match_race', 'school'].includes(groupType) ? groupType : 'casual';
  const safeMode = mode === 'sim' ? 'sim' : 'real';
  const safeAudio = ['off', 'ptt_only', 'open_duplex', 'instructor_broadcast'].includes(audioMode)
    ? audioMode : 'ptt_only';

  const telemetryFlags = Object.assign(
    {
      pos: true, cog: true, hdg: true, sog: true, stw: false,
      tws: false, aws: false, twd: false, awa: false,
      heel: false, sheet: false, rudder: false,
    },
    sharedTelemetry || {},
    { pos: true, cog: true }
  );

  const weatherCfg = Object.assign(
    {
      wind_align: 'fixed', base_twd: 315, twd_var_deg: 8, twd_period_sec: 60,
      base_tws: 8.0, max_gust_tws: 11.0,
      drift_speed: 0.3, drift_heading: 90, drift_var: 0.05,
    },
    simWeather || {}
  );

  const oneDesignCfg = (safeMode === 'sim' && oneDesign && oneDesign.enabled) ? oneDesign : { enabled: false };
  const mrCfg = groupType === 'match_race'
    ? Object.assign({ signup_deadline: null, rrs_edition: '2025-2028', umpire_mode: 'auto', umpire_username: '', bracket: null }, matchRaceCfg || {})
    : { signup_deadline: null, rrs_edition: '2025-2028', umpire_mode: 'auto', umpire_username: '', bracket: null };

  const allowedIntervals = ['30m', '60m', 'day', 'week', 'month'];
  const isFleetRace = groupType !== 'match_race';
  const hasValidRecInt = isFleetRace && allowedIntervals.includes(recurrenceInterval);
  const continuous = Boolean(hasValidRecInt && (isContinuous === true || Number(recurrenceCount) === 0));
  const recInt = (!continuous && hasValidRecInt) ? recurrenceInterval : 'none';
  const totalRuns = (continuous || recInt === 'none') ? 1 : Math.min(99, Math.max(2, Number(recurrenceCount || 2)));
  const baseDate = startTime ? new Date(startTime) : new Date();

  const createdGroups: any[] = [];
  for (let i = 0; i < totalRuns; i++) {
    const runDate = new Date(baseDate.getTime());
    if (i > 0) {
      if (recInt === '30m') runDate.setMinutes(runDate.getMinutes() + 30 * i);
      else if (recInt === '60m') runDate.setMinutes(runDate.getMinutes() + 60 * i);
      else if (recInt === 'day') runDate.setDate(runDate.getDate() + i);
      else if (recInt === 'week') runDate.setDate(runDate.getDate() + 7 * i);
      else if (recInt === 'month') runDate.setMonth(runDate.getMonth() + i);
    }
    const runName = totalRuns > 1 ? `${name.trim()} #${i + 1}` : name.trim();
    const rows = await query(
      `INSERT INTO sailing_groups (
         name, description, owner_id, visibility, group_type, mode, audio_mode, sail_mode, bot_count, is_continuous, heat_num,
         location_name, location_lat, location_lon, start_time, duration_mins, email_reminders,
         shared_telemetry, sim_weather, one_design, match_race_cfg, waypoints
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $22, $17::jsonb, $18::jsonb, $19::jsonb, $20::jsonb, $21::jsonb)
       RETURNING *`,
      [
        runName, safeDesc, req.user!.userId,
        visibility || 'listed', groupType || 'casual', safeMode, safeAudio, safeSailMode, safeBotCount, continuous, 1,
        safeMode === 'real' ? (locationName || '') : 'Simulated Arena',
        safeMode === 'real' ? (locationLat ?? null) : null,
        safeMode === 'real' ? (locationLon ?? null) : null,
        runDate.toISOString(),
        Math.max(5, Number(durationMins || 60)),
        JSON.stringify(telemetryFlags),
        JSON.stringify(weatherCfg),
        JSON.stringify(oneDesignCfg),
        JSON.stringify(mrCfg),
        JSON.stringify(Array.isArray(waypoints) ? waypoints : []),
        safeEmailReminders,
      ]
    );
    if (rows[0]) createdGroups.push(rows[0]);
  }

  res.status(201).json(Object.assign({}, createdGroups[0], { createdCount: createdGroups.length }));
});

// GET /api/groups/:id/admin — Full roster & pending join requests
router.get('/:id/admin', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const role = await getMemberRole(groupId, req.user!.userId);
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Owner or Administrator privileges required.' });
    return;
  }

  const group = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
  const roster = await query(
    `SELECT gm.user_id, gm.role, gm.joined_at, p.username, p.alias, p.hometown, b.boat_name
     FROM group_members gm
     JOIN profiles p ON p.user_id = gm.user_id
     LEFT JOIN boats b ON b.id = gm.active_boat_id
     WHERE gm.group_id = $1
     ORDER BY CASE gm.role WHEN 'owner' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END, p.alias ASC`,
    [groupId]
  );
  const pending = await query(
    `SELECT gi.id, gi.group_id, gi.user_id, gi.direction, gi.status, gi.created_at,
            p.username, p.alias, p.hometown, false AS is_referral
     FROM group_invites gi
     JOIN profiles p ON p.user_id = gi.user_id
     WHERE gi.group_id = $1 AND gi.status = 'pending'
     UNION ALL
     SELECT r.id, r.group_id, NULL::uuid AS user_id, 'invite'::text AS direction, 'pending'::text AS status, r.created_at,
            r.invited_email AS username, r.invited_email AS alias, NULL::text AS hometown, true AS is_referral
     FROM pending_email_referrals r
     WHERE r.group_id = $1`,
    [groupId]
  );

  res.json({ group, roster, pending, myRole: role });
});

// DELETE /api/groups/invites/:inviteId — Cancel/delete an outgoing invite or referral (Owner/Admin)
router.delete('/invites/:inviteId', requireAuth, async (req: AuthRequest, res: Response) => {
  const inviteId = req.params.inviteId;
  const userId = req.user!.userId;

  const invRows = await query<{ group_id: string }>(
    'SELECT group_id FROM group_invites WHERE id = $1 AND status = $2',
    [inviteId, 'pending']
  );
  if (invRows[0]) {
    const role = await getMemberRole(invRows[0].group_id, userId);
    if (role !== 'owner' && role !== 'admin') {
      res.status(403).json({ error: 'Only Owners or Administrators can delete outgoing invites.' });
      return;
    }
    await query('DELETE FROM group_invites WHERE id = $1', [inviteId]);
    res.json({ ok: true });
    return;
  }

  const refRows = await query<{ group_id: string }>(
    'SELECT group_id FROM pending_email_referrals WHERE id = $1',
    [inviteId]
  );
  if (refRows[0]) {
    const role = await getMemberRole(refRows[0].group_id, userId);
    if (role !== 'owner' && role !== 'admin') {
      res.status(403).json({ error: 'Only Owners or Administrators can delete outgoing invites.' });
      return;
    }
    await query('DELETE FROM pending_email_referrals WHERE id = $1', [inviteId]);
    res.json({ ok: true });
    return;
  }

  res.status(404).json({ error: 'Pending invitation not found.' });
});
// PATCH /api/groups/:id — Modify an existing Event (Owner or Admin)
router.patch('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const role = await getMemberRole(groupId, req.user!.userId);
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Only Owners or Administrators can edit this event.' });
    return;
  }

  const prev = (await query<any>('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
  if (!prev) {
    res.status(404).json({ error: 'Event not found.' });
    return;
  }

  const {
    name, description, visibility, groupType, mode, audioMode,
    locationName, locationLat, locationLon, startTime, durationMins,
    sharedTelemetry, simWeather, oneDesign, sailMode, botCount, matchRaceCfg, waypoints, emailReminders
  } = req.body;
  const safeEmailReminders = emailReminders !== undefined ? Boolean(emailReminders) : null;
  const safeSailMode = ['auto', 'heading', 'manual'].includes(sailMode) ? sailMode : null;
  const safeBotCount = botCount !== undefined ? Math.max(0, Math.min(5, Math.floor(Number(botCount) || 0))) : null;

  const safeDesc = description !== undefined ? String(description).slice(0, 360) : null;
  const telemetryFlags = sharedTelemetry ? Object.assign({}, sharedTelemetry, { pos: true, cog: true }) : null;

  const rows = await query(
    `UPDATE sailing_groups SET
       name = COALESCE($1, name),
       description = COALESCE($2, description),
       visibility = COALESCE($3, visibility),
       group_type = COALESCE($4, group_type),
       mode = COALESCE($5, mode),
       audio_mode = COALESCE($6, audio_mode),
       sail_mode = COALESCE($7, sail_mode),
       bot_count = CASE WHEN COALESCE($4, group_type) = 'casual' THEN COALESCE($19, bot_count) ELSE 0 END,
       location_name = COALESCE($8, location_name),
       location_lat = COALESCE($9, location_lat),
       location_lon = COALESCE($10, location_lon),
       start_time = COALESCE($11, start_time),
       reminder_sent_at = CASE
         WHEN $11 IS NOT NULL AND $11::timestamptz IS DISTINCT FROM start_time AND $11::timestamptz > NOW() THEN NULL
         ELSE reminder_sent_at
       END,
       duration_mins = COALESCE($12, duration_mins),
       email_reminders = COALESCE($20, email_reminders),
       shared_telemetry = COALESCE($13::jsonb, shared_telemetry),
       sim_weather = COALESCE($14::jsonb, sim_weather),
       one_design = COALESCE($15::jsonb, one_design),
       match_race_cfg = COALESCE($16::jsonb, match_race_cfg),
       waypoints = COALESCE($17::jsonb, waypoints)
     WHERE id = $18 RETURNING *`,
    [
      name ? name.trim() : null,
      safeDesc,
      visibility || null,
      groupType || null,
      mode || null,
      audioMode || null,
      safeSailMode,
      locationName !== undefined ? locationName : null,
      locationLat !== undefined ? locationLat : null,
      locationLon !== undefined ? locationLon : null,
      startTime || null,
      durationMins ? Math.max(5, Number(durationMins)) : null,
      telemetryFlags ? JSON.stringify(telemetryFlags) : null,
      simWeather ? JSON.stringify(simWeather) : null,
      oneDesign ? JSON.stringify(oneDesign) : null,
      matchRaceCfg ? JSON.stringify(matchRaceCfg) : null,
      Array.isArray(waypoints) ? JSON.stringify(waypoints) : null,
      groupId,
      safeBotCount,
      safeEmailReminders,
    ]
  );

  const updated = rows[0];
  if (updated) {
    const changes: string[] = [];
    if (prev.name !== updated.name) changes.push(`Event Name: "${prev.name}" → "${updated.name}"`);
    if ((prev.description || '') !== (updated.description || '')) changes.push('Description updated');
    if (prev.group_type !== updated.group_type) changes.push(`Format: ${prev.group_type} → ${updated.group_type}`);
    if (prev.mode !== updated.mode) changes.push(`Environment: ${prev.mode} → ${updated.mode}`);
    if (prev.visibility !== updated.visibility) changes.push(`Visibility: ${prev.visibility} → ${updated.visibility}`);
    if ((prev.sail_mode || 'auto') !== (updated.sail_mode || 'auto')) changes.push(`Sail Mode: ${prev.sail_mode || 'auto'} -> ${updated.sail_mode || 'auto'}`);
    if (prev.audio_mode !== updated.audio_mode) changes.push(`Voice Mode: ${prev.audio_mode} → ${updated.audio_mode}`);
    if ((prev.location_name || '') !== (updated.location_name || '')) changes.push(`Venue: ${prev.location_name || 'None'} → ${updated.location_name || 'None'}`);
    const startChanged = new Date(prev.start_time).getTime() !== new Date(updated.start_time).getTime();
    if (Number(prev.duration_mins) !== Number(updated.duration_mins)) changes.push(`Duration: ${prev.duration_mins} min → ${updated.duration_mins} min`);

    const pw = prev.sim_weather || {};
    const nw = updated.sim_weather || {};
    if (updated.mode === 'sim' && (pw.wind_align !== nw.wind_align || Number(pw.base_twd) !== Number(nw.base_twd) || Number(pw.base_tws) !== Number(nw.base_tws) || Number(pw.max_gust_tws) !== Number(nw.max_gust_tws))) {
      const oldDir = pw.wind_align === 'wp1_wp2' ? 'WP1→WP2' : `${pw.base_twd ?? 315}°`;
      const newDir = nw.wind_align === 'wp1_wp2' ? 'WP1→WP2' : `${nw.base_twd ?? 315}°`;
      changes.push(`Wind: ${oldDir} @ ${pw.base_tws ?? 8}–${pw.max_gust_tws ?? 11} kt → ${newDir} @ ${nw.base_tws ?? 8}–${nw.max_gust_tws ?? 11} kt`);
    }
    if (updated.mode === 'sim' && (Number(pw.drift_speed) !== Number(nw.drift_speed) || Number(pw.drift_heading) !== Number(nw.drift_heading))) {
      changes.push(`Sea Current: ${pw.drift_speed ?? 0.5} kt @ ${pw.drift_heading ?? 90}° → ${nw.drift_speed ?? 0.5} kt @ ${nw.drift_heading ?? 90}°`);
    }
    if (Boolean(prev.one_design?.enabled) !== Boolean(updated.one_design?.enabled)) {
      changes.push(`One-Type Boats: ${prev.one_design?.enabled ? 'ON' : 'OFF'} → ${updated.one_design?.enabled ? 'ON' : 'OFF'}`);
    }
    if (JSON.stringify(prev.waypoints || []) !== JSON.stringify(updated.waypoints || [])) {
      changes.push('Course Waypoints updated');
    }
    if (JSON.stringify(prev.shared_telemetry || {}) !== JSON.stringify(updated.shared_telemetry || {})) {
      changes.push('Shared Telemetry permissions updated');
    }

    try {
      const editorAlias = (await query<{ alias: string }>('SELECT alias FROM profiles WHERE user_id = $1', [req.user!.userId]))[0]?.alias || 'Event Admin';
      const members = await query<{ user_id: string; email: string; alias: string; hometown: string | null; home_lat: number | null; home_lon: number | null }>(
        `SELECT u.id AS user_id, u.email, COALESCE(p.alias, u.email) AS alias, p.hometown, p.home_lat, p.home_lon
         FROM group_members gm
         JOIN users u ON u.id = gm.user_id
         LEFT JOIN profiles p ON p.user_id = gm.user_id
         WHERE gm.group_id = $1`,
        [groupId]
      );
      const locText = updated.mode === 'sim' ? 'Simulated Arena' : (updated.location_name || 'Real-World Venue');
      const fleetUrl = resolveFleetUrl(req);
      for (const m of members) {
        const tzInfo = { lat: m.home_lat, lon: m.home_lon, hometown: m.hometown };
        const memberChanges = startChanged
          ? [`Start Time: ${formatEventTime(prev.start_time, tzInfo.lat, tzInfo.lon, tzInfo.hometown)} → ${formatEventTime(updated.start_time, tzInfo.lat, tzInfo.lon, tzInfo.hometown)}`, ...changes]
          : changes;
        await sendEventUpdatedEmail(m.email, m.alias, editorAlias, updated.name, updated.description || '', updated.start_time, locText, memberChanges, fleetUrl, tzInfo)
          .catch(e => console.error('Event update email err:', e));
      }
    } catch (err) {
      console.error('Failed to notify participants on event edit:', err);
    }
  }

  res.json(updated);
});

// DELETE /api/groups/:id — Delete Event (Owner Only)
router.delete('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = String(req.params.id);
  const rows = await query('DELETE FROM sailing_groups WHERE id = $1 AND owner_id = $2 RETURNING id', [groupId, req.user!.userId]);
  if (rows.length === 0) {
    res.status(403).json({ error: 'Only the event Owner can delete this event.' });
    return;
  }
  forceEndGroupSession(groupId, 'This event has been deleted by the owner.');
  res.json({ deleted: true });
});

function resolveFleetUrl(_req?: AuthRequest): string {
  return `${getPublicSiteBaseUrl()}/?tab=fleet`;
}

router.post('/:id/invite', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const role = await getMemberRole(groupId, req.user!.userId);
  if (role !== 'owner' && role !== 'admin') { res.status(403).json({ error: 'Only Owners or Administrators can send invitations.' }); return; }
  const raw = String(req.body?.target || '').trim();
  if (!raw) { res.status(400).json({ error: 'Enter a skipper username, alias, or e-mail address.' }); return; }
  const grp = (await query<{ name: string; description: string; start_time: string }>('SELECT name, description, start_time FROM sailing_groups WHERE id = $1', [groupId]))[0];
  if (!grp) { res.status(404).json({ error: 'Event not found.' }); return; }
  const inviterProf = (await query<{ alias: string; hometown: string | null; home_lat: number | null; home_lon: number | null }>('SELECT alias, hometown, home_lat, home_lon FROM profiles WHERE user_id = $1', [req.user!.userId]))[0];
  const inviter = inviterProf?.alias || 'A skipper';
  const url = resolveFleetUrl(req);
  const targets = await query<{ user_id: string; email: string; alias: string; hometown: string | null; home_lat: number | null; home_lon: number | null }>(`SELECT u.id AS user_id, u.email, p.alias, p.hometown, p.home_lat, p.home_lon FROM users u JOIN profiles p ON p.user_id = u.id WHERE LOWER(u.email) = $1 OR LOWER(p.username) = $1 OR LOWER(p.alias) = $1 LIMIT 1`, [raw.toLowerCase()]);
  if (targets.length > 0) {
    const t = targets[0];
    await query(`INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status) VALUES ($1, $2, $3, 'invite', 'pending')`, [groupId, t.user_id, req.user!.userId]);
    await sendRegisteredInviteEmail(t.email, t.alias, inviter, grp.name, grp.description || '', grp.start_time, url, { lat: t.home_lat, lon: t.home_lon, hometown: t.hometown }, req.user!.email);
    res.status(201).json({ invited: true, referral: false });
    return;
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) { res.status(404).json({ error: 'Skipper not found. Enter a valid e-mail address to send a referral invite.' }); return; }
  const mail = raw.toLowerCase();
  await query(`INSERT INTO pending_email_referrals (group_id, invited_email, invited_by) VALUES ($1, $2, $3) ON CONFLICT (group_id, invited_email) DO UPDATE SET invited_by = EXCLUDED.invited_by, created_at = NOW()`, [groupId, mail, req.user!.userId]);
  await sendReferralInviteEmail(mail, inviter, grp.name, grp.description || '', grp.start_time, `${url}&invite_email=${encodeURIComponent(mail)}`, { lat: inviterProf?.home_lat, lon: inviterProf?.home_lon, hometown: inviterProf?.hometown }, req.user!.email);
  res.status(201).json({ invited: true, referral: true });
});

router.post('/:id/request-join', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  await query(`INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status, message) VALUES ($1, $2, $2, 'request', 'pending', $3)`, [groupId, req.user!.userId, req.body?.message || '']);
  try {
    const r = (await query<{ event_name: string; start_time: string; owner_email: string; owner_alias: string; owner_hometown: string | null; owner_lat: number | null; owner_lon: number | null; req_alias: string; req_username: string }>(`SELECT sg.name AS event_name, sg.start_time, ou.email AS owner_email, op.alias AS owner_alias, op.hometown AS owner_hometown, op.home_lat AS owner_lat, op.home_lon AS owner_lon, rp.alias AS req_alias, rp.username AS req_username FROM sailing_groups sg JOIN users ou ON ou.id = sg.owner_id JOIN profiles op ON op.user_id = sg.owner_id JOIN profiles rp ON rp.user_id = $2 WHERE sg.id = $1`, [groupId, req.user!.userId]))[0];
    if (r) await sendJoinRequestOwnerEmail(r.owner_email, r.owner_alias, r.req_alias, r.req_username, r.event_name, r.start_time, resolveFleetUrl(req), { lat: r.owner_lat, lon: r.owner_lon, hometown: r.owner_hometown }, req.user!.email);
  } catch (e) { console.error('Owner join email error:', e); }
  res.status(201).json({ requested: true });
});

// POST /api/groups/invites/:inviteId/respond — Accept or Decline an invite/request
router.post('/invites/:inviteId/respond', requireAuth, async (req: AuthRequest, res: Response) => {
  const { action } = req.body;
  if (action !== 'accepted' && action !== 'declined') {
    res.status(400).json({ error: 'Action must be accepted or declined.' });
    return;
  }

  const invites = await query("SELECT * FROM group_invites WHERE id = $1 AND status = 'pending'", [req.params.inviteId]);
  if (invites.length === 0) {
    res.status(404).json({ error: 'Pending invitation not found.' });
    return;
  }

  const inv = invites[0];
  const userId = req.user!.userId;

  if (inv.direction === 'invite' && inv.user_id !== userId) {
    res.status(403).json({ error: 'Not authorized to respond to this invite.' });
    return;
  }
  if (inv.direction === 'request') {
    const role = await getMemberRole(inv.group_id, userId);
    if (role !== 'owner' && role !== 'admin') {
      res.status(403).json({ error: 'Only Owners or Administrators can approve join requests.' });
      return;
    }
  }

  await query('UPDATE group_invites SET status = $1 WHERE id = $2', [action, inv.id]);
  res.json({ status: action });
});

// PATCH /api/groups/:id/members/:targetUserId/role — Promote/Demote Admin (Owner Only)
router.patch('/:id/members/:targetUserId/role', requireAuth, async (req: AuthRequest, res: Response) => {
  const { newRole } = req.body;
  if (newRole !== 'admin' && newRole !== 'member') {
    res.status(400).json({ error: 'Role must be admin or member.' });
    return;
  }

  const groups = await query('SELECT owner_id FROM sailing_groups WHERE id = $1', [req.params.id]);
  if (groups[0]?.owner_id !== req.user!.userId) {
    res.status(403).json({ error: 'Only the event Owner can add or remove Administrators.' });
    return;
  }

  await query(
    "UPDATE group_members SET role = $1 WHERE group_id = $2 AND user_id = $3 AND role != 'owner'",
    [newRole, req.params.id, req.params.targetUserId]
  );
  res.json({ updated: true, role: newRole });
});

// DELETE /api/groups/:id/members/:targetUserId — Remove member or leave event
router.delete('/:id/members/:targetUserId', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const targetId = req.params.targetUserId;
  const callerId = req.user!.userId;

  const callerRole = await getMemberRole(groupId, callerId);
  const targetRole = await getMemberRole(groupId, targetId);
  if (!targetRole || targetRole === 'owner') {
    res.status(400).json({ error: 'Cannot remove the event Owner.' });
    return;
  }
  const isSelf = callerId === targetId;
  const canAdminRemoveMember = (callerRole === 'owner' || callerRole === 'admin') && targetRole === 'member';
  const isOwner = callerRole === 'owner';
  if (!isSelf && !canAdminRemoveMember && !isOwner) {
    res.status(403).json({ error: 'Insufficient permissions to remove this member.' });
    return;
  }
  await query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2', [groupId, targetId]);
  res.json({ removed: true });
});


// GET overall boat standings across ALL events (weighted by races sailed)
router.get('/standings/all', requireAuth, async (req: AuthRequest, res) => {
  try {
    const rows = await query(`
      SELECT
        rr.boat_id,
        MAX(rr.boat_name) AS boat_name,
        MAX(rr.hull_color) AS hull_color,
        COUNT(*)::int AS races_sailed,
        COUNT(DISTINCT rr.group_id)::int AS events_sailed,
        SUM(rr.points)::numeric(8,2) AS total_points,
        ROUND(AVG(rr.points), 2)::numeric(6,2) AS avg_points,
        SUM(CASE WHEN rr.place = 1 THEN 1 ELSE 0 END)::int AS wins,
        SUM(CASE WHEN rr.place <= 3 THEN 1 ELSE 0 END)::int AS podiums,
        SUM(rr.ocs_count)::int AS total_ocs,
        ROUND(
          (AVG(rr.points) * (COUNT(*)::numeric / (COUNT(*) + 2))) + (3.5 * (2.0 / (COUNT(*) + 2))),
          2
        )::numeric(6,2) AS weighted_score
      FROM race_results rr
      JOIN sailing_groups sg ON sg.id = rr.group_id
      LEFT JOIN group_members gm ON gm.group_id = sg.id AND gm.user_id = $1
      WHERE sg.visibility = 'public' OR gm.user_id IS NOT NULL
      GROUP BY rr.boat_id
      ORDER BY weighted_score ASC, avg_points ASC, races_sailed DESC, wins DESC
    `, [req.user!.userId]);
    res.json({ standings: rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to load overall boat standings' });
  }
});

// GET boat standings for a SPECIFIC event (across 1 or more races/heats)
router.get('/:groupId/standings', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { groupId } = req.params;
    if (!(await canViewGroup(groupId, req.user!.userId))) {
      return res.status(403).json({ error: 'You do not have access to this event.' });
    }
    const rows = await query(`
      SELECT
        race_num,
        boat_id,
        boat_name,
        hull_color,
        place,
        points::numeric(6,2) AS points,
        finish_time_sec,
        ocs_count,
        protest_penalties,
        status,
        recorded_at
      FROM race_results
      WHERE group_id = $1
      ORDER BY race_num ASC, place ASC, recorded_at ASC
    `, [groupId]);
    res.json({ results: rows });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to load event standings' });
  }
});

// POST / record boat race results for an event heat
router.post('/:groupId/results', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { groupId } = req.params;
    const role = await getMemberRole(groupId, req.user!.userId);
    if (role !== 'owner' && role !== 'admin') {
      return res.status(403).json({ error: 'Owner or Administrator privileges required.' });
    }

    const raceNum = Math.max(1, Number(req.body?.raceNum || 1));
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    if (!entries.length) return res.status(400).json({ error: 'No boat results provided' });

    for (const e of entries) {
      if (!e.boatId || String(e.boatId).startsWith('bot-')) continue;
      await query(`
        INSERT INTO race_results (group_id, race_num, boat_id, boat_name, hull_color, user_id, place, points, finish_time_sec, ocs_count, protest_penalties, status)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        ON CONFLICT (group_id, race_num, boat_id)
        DO UPDATE SET
          boat_name = EXCLUDED.boat_name,
          hull_color = EXCLUDED.hull_color,
          place = EXCLUDED.place,
          points = EXCLUDED.points,
          finish_time_sec = EXCLUDED.finish_time_sec,
          ocs_count = EXCLUDED.ocs_count,
          protest_penalties = EXCLUDED.protest_penalties,
          status = EXCLUDED.status,
          recorded_at = NOW()
      `, [
        groupId,
        raceNum,
        String(e.boatId),
        String(e.boatName || 'Boat'),
        String(e.hullColor || '#00C7BE'),
        e.userId || null,
        Number(e.place || 1),
        Number(e.points || 1),
        Number(e.finishTimeSec || 0),
        Number(e.ocsCount || 0),
        Number(e.protestPenalties || 0),
        String(e.status || 'FINISHED')
      ]);
    }
    res.json({ ok: true, raceNum });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to save race results' });
  }
});


// GET all participants, pending requests, declined invites, and rejected users for an event
router.get('/:groupId/participants', requireAuth, async (req: AuthRequest, res) => {
  try {
    const { groupId } = req.params;
    if (!(await canViewGroup(groupId, req.user!.userId))) {
      return res.status(403).json({ error: 'You do not have access to this event.' });
    }
    const rawGrp = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
    const checkedGrp = await ensureCupGeneratedIfDeadlinePassed(rawGrp);
    const members = await query(`
      SELECT
        gm.user_id,
        COALESCE(p.alias, u.email) AS alias,
        gm.role,
        'APPROVED' AS status,
        b.boat_name,
        b.hull_color
      FROM group_members gm
      JOIN users u ON u.id = gm.user_id
      LEFT JOIN profiles p ON p.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT boat_name, hull_color FROM boats
        WHERE boats.owner_id = gm.user_id
        ORDER BY (boats.id = gm.active_boat_id) DESC, created_at ASC LIMIT 1
      ) b ON TRUE
      WHERE gm.group_id = $1
    `, [groupId]);

    const invites = await query(`
      SELECT
        gi.user_id,
        COALESCE(p.alias, u.email) AS alias,
        'member' AS role,
        CASE
          WHEN gi.direction = 'request' AND gi.status = 'declined' THEN 'REJECTED'
          WHEN gi.direction = 'invite' AND gi.status = 'declined' THEN 'DECLINED'
          WHEN gi.direction = 'request' AND gi.status = 'pending' THEN 'PENDING'
          ELSE 'PENDING_INVITE'
        END AS status,
        b.boat_name,
        b.hull_color
      FROM group_invites gi
      JOIN users u ON u.id = gi.user_id
      LEFT JOIN profiles p ON p.user_id = u.id
      LEFT JOIN LATERAL (
        SELECT boat_name, hull_color FROM boats
        WHERE boats.owner_id = gi.user_id
        ORDER BY created_at ASC LIMIT 1
      ) b ON TRUE
      WHERE gi.group_id = $1
        AND gi.status IN ('pending', 'declined')
    `, [groupId]);

    const byUser = new Map<string, any>();
    for (const m of members) {
      byUser.set(String(m.user_id), {
        userId: m.user_id,
        alias: m.alias,
        role: m.role,
        status: 'APPROVED',
        boatName: m.boat_name || 'No Boat',
        hullColor: m.hull_color || '#00C7BE'
      });
    }
    for (const inv of invites) {
      const key = String(inv.user_id);
      if (!byUser.has(key)) {
        byUser.set(key, {
          userId: inv.user_id,
          alias: inv.alias,
          role: inv.role,
          status: inv.status,
          boatName: inv.boat_name || 'No Boat',
          hullColor: inv.hull_color || '#00C7BE'
        });
      }
    }

    res.json({ participants: Array.from(byUser.values()), group: checkedGrp });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to load participants' });
  }
});

function buildMatchRaceCup(entrants: any[]) {
  const n = entrants.length;
  const groups: any[] = [];
  const rounds: any[] = [];
  let matchCounter = 1;

  function makePool(poolName: string, poolBoats: any[]) {
    const matches: any[] = [];
    for (let i = 0; i < poolBoats.length; i++) {
      for (let j = i + 1; j < poolBoats.length; j++) {
        matches.push({
          id: 'G' + (matchCounter++),
          stage: poolName,
          yellow: poolBoats[i],
          blue: poolBoats[j],
          winner: null,
          status: 'pending'
        });
      }
    }
    return { name: poolName, boats: poolBoats, matches };
  }

  if (n === 2) {
    rounds.push({
      name: 'Final',
      matches: [{ id: 'F1', stage: 'Final', yellow: entrants[0], blue: entrants[1], winner: null, status: 'active' }]
    });
    return { format: 'Direct Final', groups: [], rounds, activeMatchId: 'F1', champion: null, generatedAt: new Date().toISOString() };
  }

  if (n >= 6) {
    const poolA: any[] = [];
    const poolB: any[] = [];
    entrants.forEach((b, idx) => (idx % 2 === 0 ? poolA.push(b) : poolB.push(b)));
    groups.push(makePool('Group A', poolA));
    groups.push(makePool('Group B', poolB));
  } else {
    groups.push(makePool('Group Stage', entrants));
  }

  if (n >= 8) {
    rounds.push({
      name: 'Quarter-Finals',
      matches: [
        { id: 'QF1', stage: 'Quarter-Finals', seedY: 'A1', seedB: 'B4', yellow: null, blue: null, winner: null, status: 'pending' },
        { id: 'QF2', stage: 'Quarter-Finals', seedY: 'B2', seedB: 'A3', yellow: null, blue: null, winner: null, status: 'pending' },
        { id: 'QF3', stage: 'Quarter-Finals', seedY: 'B1', seedB: 'A4', yellow: null, blue: null, winner: null, status: 'pending' },
        { id: 'QF4', stage: 'Quarter-Finals', seedY: 'A2', seedB: 'B3', yellow: null, blue: null, winner: null, status: 'pending' }
      ]
    });
    rounds.push({
      name: 'Semi-Finals',
      matches: [
        { id: 'SF1', stage: 'Semi-Finals', yellow: null, blue: null, winner: null, status: 'pending' },
        { id: 'SF2', stage: 'Semi-Finals', yellow: null, blue: null, winner: null, status: 'pending' }
      ]
    });
  } else if (n >= 4) {
    rounds.push({
      name: 'Semi-Finals',
      matches: [
        { id: 'SF1', stage: 'Semi-Finals', seedY: n >= 6 ? 'A1' : '1st', seedB: n >= 6 ? 'B2' : '4th', yellow: null, blue: null, winner: null, status: 'pending' },
        { id: 'SF2', stage: 'Semi-Finals', seedY: n >= 6 ? 'B1' : '2nd', seedB: n >= 6 ? 'A2' : '3rd', yellow: null, blue: null, winner: null, status: 'pending' }
      ]
    });
  }

  rounds.push({
    name: 'Final',
    matches: [
      { id: 'F1', stage: 'Final', seedY: n >= 4 ? 'SF1 Winner' : '1st', seedB: n >= 4 ? 'SF2 Winner' : '2nd', yellow: null, blue: null, winner: null, status: 'pending' }
    ]
  });

  let firstId = '';
  if (groups.length && groups[0].matches.length) {
    groups[0].matches[0].status = 'active';
    groups[0].matches[0].finishers = [];
    groups[0].matches[0].matchStartTime = new Date(Date.now() + 5 * 60000).toISOString();
    firstId = groups[0].matches[0].id;
  }

  return {
    format: n >= 8 ? 'Groups + QF + SF + Final' : (n >= 4 ? 'Groups + SF + Final' : 'Group Stage + Final'),
    groups, rounds, activeMatchId: firstId, champion: null, generatedAt: new Date().toISOString()
  };
}

function seedKnockoutFromGroups(bracket: any) {
  const allGroupMatches = (bracket.groups || []).flatMap((g: any) => g.matches || []);
  const allGroupsDone = allGroupMatches.length > 0 && allGroupMatches.every((m: any) => m.status === 'completed');
  if (!allGroupsDone) return;

  const rankedPools = (bracket.groups || []).map((g: any) => {
    const winsMap = new Map<string, number>();
    (g.boats || []).forEach((b: any) => winsMap.set(b.boatId, 0));
    (g.matches || []).forEach((m: any) => {
      if (m.winner) winsMap.set(m.winner.boatId, (winsMap.get(m.winner.boatId) || 0) + 1);
    });
    return [...(g.boats || [])].sort((a: any, b: any) => (winsMap.get(b.boatId) || 0) - (winsMap.get(a.boatId) || 0));
  });

  const firstRound = bracket.rounds?.[0];
  if (!firstRound || firstRound.matches.some((m: any) => m.yellow || m.blue)) return;

  if (rankedPools.length === 2) {
    const [A, B] = rankedPools;
    if (firstRound.name === 'Quarter-Finals') {
      firstRound.matches[0].yellow = A[0] || null; firstRound.matches[0].blue = B[3] || null;
      firstRound.matches[1].yellow = B[1] || null; firstRound.matches[1].blue = A[2] || null;
      firstRound.matches[2].yellow = B[0] || null; firstRound.matches[2].blue = A[3] || null;
      firstRound.matches[3].yellow = A[1] || null; firstRound.matches[3].blue = B[2] || null;
    } else if (firstRound.name === 'Semi-Finals') {
      firstRound.matches[0].yellow = A[0] || null; firstRound.matches[0].blue = B[1] || null;
      firstRound.matches[1].yellow = B[0] || null; firstRound.matches[1].blue = A[1] || null;
    }
  } else if (rankedPools.length === 1) {
    const P = rankedPools[0];
    if (firstRound.name === 'Semi-Finals') {
      firstRound.matches[0].yellow = P[0] || null; firstRound.matches[0].blue = P[3] || null;
      firstRound.matches[1].yellow = P[1] || null; firstRound.matches[1].blue = P[2] || null;
    } else if (firstRound.name === 'Final') {
      firstRound.matches[0].yellow = P[0] || null; firstRound.matches[0].blue = P[1] || null;
    }
  }
}

async function fetchCupEntrants(groupId: string) {
  const members = await query(`
    SELECT gm.user_id, COALESCE(p.alias, u.email) AS alias,
      COALESCE(b.id::text, gm.user_id::text) AS boat_id,
      COALESCE(b.boat_name, COALESCE(p.alias, u.email) || ' Boat') AS boat_name,
      COALESCE(b.hull_color, '#00E5FF') AS hull_color
    FROM group_members gm
    JOIN users u ON u.id = gm.user_id
    LEFT JOIN profiles p ON p.user_id = u.id
    LEFT JOIN LATERAL (
      SELECT id, boat_name, hull_color FROM boats
      WHERE boats.owner_id = gm.user_id
      ORDER BY (boats.id = gm.active_boat_id) DESC, created_at ASC LIMIT 1
    ) b ON TRUE
    WHERE gm.group_id = $1 ORDER BY gm.joined_at ASC
  `, [groupId]);
  return members.map((m: any) => ({
    userId: m.user_id, alias: m.alias, boatId: m.boat_id, boatName: m.boat_name, hullColor: m.hull_color
  }));
}

async function ensureCupGeneratedIfDeadlinePassed(grp: any) {
  if (!grp || grp.group_type !== 'match_race') return grp;
  const mr = grp.match_race_cfg || {};
  if (mr.bracket && ((mr.bracket.groups && mr.bracket.groups.length) || (mr.bracket.rounds && mr.bracket.rounds.length))) return grp;
  if (!mr.signup_deadline || Date.now() < new Date(mr.signup_deadline).getTime()) return grp;

  const entrants = await fetchCupEntrants(grp.id);
  if (entrants.length < 2) return grp;

  const bracket = buildMatchRaceCup(entrants);
  const nextMr = Object.assign({}, mr, { bracket });
  const updated = await query('UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *', [JSON.stringify(nextMr), grp.id]);
  return updated[0] || grp;
}

router.post('/:groupId/match-race/generate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { groupId } = req.params;
    const role = await getMemberRole(groupId, req.user!.userId);
    if (role !== 'owner' && role !== 'admin') {
      return res.status(403).json({ error: 'Owner or Administrator privileges required.' });
    }

    const grp = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
    if (!grp) return res.status(404).json({ error: 'Event not found' });

    const entrants = await fetchCupEntrants(groupId);
    if (entrants.length < 2) return res.status(400).json({ error: 'At least 2 accepted/admitted boats are required to form the Match-Race Cup.' });

    const bracket = buildMatchRaceCup(entrants);
    const mrCfg = Object.assign({}, grp.match_race_cfg || {}, { bracket });
    const updated = await query('UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *', [JSON.stringify(mrCfg), groupId]);
    res.json({ group: updated[0], bracket });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to form Match-Race Cup' });
  }
});

router.post('/:groupId/match-race/activate', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { groupId } = req.params;
    const role = await getMemberRole(groupId, req.user!.userId);
    if (role !== 'owner' && role !== 'admin') {
      return res.status(403).json({ error: 'Owner or Administrator privileges required.' });
    }

    const { matchId } = req.body;
    const grp = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
    if (!grp || !grp.match_race_cfg?.bracket) return res.status(404).json({ error: 'Cup not formed yet' });

    const bracket = grp.match_race_cfg.bracket;
    for (const sec of [...(bracket.groups || []), ...(bracket.rounds || [])]) {
      for (const m of (sec.matches || [])) {
        if (m.id === matchId) { m.status = 'active'; m.winner = null; m.finishers = []; m.matchStartTime = new Date(Date.now() + 5 * 60000).toISOString(); }
        else if (m.status === 'active') m.status = 'pending';
      }
    }
    bracket.activeMatchId = matchId;
    const mrCfg = Object.assign({}, grp.match_race_cfg, { bracket });
    const updated = await query('UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *', [JSON.stringify(mrCfg), groupId]);
    res.json({ group: updated[0], bracket });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to activate match' });
  }
});

router.post('/:groupId/match-race/advance', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { groupId } = req.params;
    const role = await getMemberRole(groupId, req.user!.userId);
    if (role !== 'owner' && role !== 'admin') {
      return res.status(403).json({ error: 'Owner or Administrator privileges required.' });
    }

    const { matchId, winnerBoatId } = req.body;
    const grp = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
    if (!grp || !grp.match_race_cfg?.bracket) return res.status(404).json({ error: 'Cup not formed yet' });

    const bracket = grp.match_race_cfg.bracket;
    let winnerObj: any = null;
    let foundKoRound = -1;
    let foundKoIdx = -1;

    for (const g of (bracket.groups || [])) {
      for (const m of (g.matches || [])) {
        if (m.id === matchId) {
          if (m.yellow && (m.yellow.boatId === winnerBoatId || m.yellow.userId === winnerBoatId)) winnerObj = m.yellow;
          else if (m.blue && (m.blue.boatId === winnerBoatId || m.blue.userId === winnerBoatId)) winnerObj = m.blue;
          if (winnerObj) { m.winner = winnerObj; m.status = 'completed'; }
        }
      }
    }

    (bracket.rounds || []).forEach((rnd: any, rIdx: number) => {
      (rnd.matches || []).forEach((m: any, mIdx: number) => {
        if (m.id === matchId) {
          foundKoRound = rIdx;
          foundKoIdx = mIdx;
          if (m.yellow && (m.yellow.boatId === winnerBoatId || m.yellow.userId === winnerBoatId)) winnerObj = m.yellow;
          else if (m.blue && (m.blue.boatId === winnerBoatId || m.blue.userId === winnerBoatId)) winnerObj = m.blue;
          if (winnerObj) { m.winner = winnerObj; m.status = 'completed'; }
        }
      });
    });

    if (!winnerObj) return res.status(400).json({ error: 'Winner boat not found in match' });

    seedKnockoutFromGroups(bracket);

    if (foundKoRound >= 0) {
      if (foundKoRound + 1 < bracket.rounds.length) {
        const nextM = bracket.rounds[foundKoRound + 1].matches[Math.floor(foundKoIdx / 2)];
        if (nextM) {
          if (foundKoIdx % 2 === 0) nextM.yellow = winnerObj;
          else nextM.blue = winnerObj;
        }
      } else {
        bracket.champion = winnerObj;
      }
    }

    let nextActiveId = '';
    for (const sec of [...(bracket.groups || []), ...(bracket.rounds || [])]) {
      for (const m of (sec.matches || [])) {
        if (m.status === 'pending' && m.yellow && m.blue) {
          m.status = 'active';
          m.finishers = [];
          m.matchStartTime = new Date(Date.now() + 5 * 60000).toISOString();
          nextActiveId = m.id;
          break;
        }
      }
      if (nextActiveId) break;
    }
    bracket.activeMatchId = nextActiveId;

    const mrCfg = Object.assign({}, grp.match_race_cfg, { bracket });
    const updated = await query('UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *', [JSON.stringify(mrCfg), groupId]);
    res.json({ group: updated[0], bracket });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to advance match' });
  }
});


// POST /api/groups/:groupId/match-race/finish-boat — Record each boat crossing finish; advance once BOTH boats finish
router.post('/:groupId/match-race/finish-boat', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const { groupId } = req.params;
    const { matchId, boatId } = req.body;
    const role = await getMemberRole(groupId, req.user!.userId);
    if (!role) {
      return res.status(403).json({ error: 'Group membership required.' });
    }
    if (role !== 'owner' && role !== 'admin') {
      const ownBoat = await query('SELECT 1 FROM boats WHERE id = $1 AND owner_id = $2 LIMIT 1', [String(boatId || ''), req.user!.userId]);
      if (ownBoat.length === 0) {
        return res.status(403).json({ error: 'Owner/Admin privileges or boat ownership required.' });
      }
    }
    const grp = (await query('SELECT * FROM sailing_groups WHERE id = $1', [groupId]))[0];
    if (!grp || !grp.match_race_cfg?.bracket) return res.status(404).json({ error: 'Cup not formed yet' });

    const bracket = grp.match_race_cfg.bracket;
    let targetMatch: any = null;
    let foundKoRound = -1;
    let foundKoIdx = -1;

    for (const g of (bracket.groups || [])) {
      for (const m of (g.matches || [])) {
        if (m.id === matchId) targetMatch = m;
      }
    }
    (bracket.rounds || []).forEach((rnd: any, rIdx: number) => {
      (rnd.matches || []).forEach((m: any, mIdx: number) => {
        if (m.id === matchId) {
          targetMatch = m;
          foundKoRound = rIdx;
          foundKoIdx = mIdx;
        }
      });
    });

    if (!targetMatch) return res.status(404).json({ error: 'Match not found' });
    if (!Array.isArray(targetMatch.finishers)) targetMatch.finishers = [];

    const isYellow = targetMatch.yellow && (targetMatch.yellow.boatId === boatId || targetMatch.yellow.userId === boatId);
    const isBlue = targetMatch.blue && (targetMatch.blue.boatId === boatId || targetMatch.blue.userId === boatId);
    const entrant = isYellow ? targetMatch.yellow : (isBlue ? targetMatch.blue : null);
    if (!entrant) return res.status(400).json({ error: 'Boat not in this match' });

    if (!targetMatch.finishers.some((f: any) => f.boatId === entrant.boatId)) {
      targetMatch.finishers.push(entrant);
    }
    if (!targetMatch.winner) {
      targetMatch.winner = targetMatch.finishers[0];
    }

    // Once BOTH boats have crossed the finish line, complete heat & transition to next heat
    if (targetMatch.finishers.length >= 2) {
      targetMatch.status = 'completed';
      seedKnockoutFromGroups(bracket);

      if (foundKoRound >= 0) {
        if (foundKoRound + 1 < bracket.rounds.length) {
          const nextM = bracket.rounds[foundKoRound + 1].matches[Math.floor(foundKoIdx / 2)];
          if (nextM) {
            if (foundKoIdx % 2 === 0) nextM.yellow = targetMatch.winner;
            else nextM.blue = targetMatch.winner;
          }
        } else {
          bracket.champion = targetMatch.winner;
        }
      }

      let nextActiveId = '';
      for (const sec of [...(bracket.groups || []), ...(bracket.rounds || [])]) {
        for (const m of (sec.matches || [])) {
          if (m.status === 'pending' && m.yellow && m.blue) {
            m.status = 'active';
            m.finishers = [];
            m.matchStartTime = new Date(Date.now() + 5 * 60000).toISOString();
            nextActiveId = m.id;
            break;
          }
        }
        if (nextActiveId) break;
      }
      bracket.activeMatchId = nextActiveId;
    }

    const mrCfg = Object.assign({}, grp.match_race_cfg, { bracket });
    const updated = await query(
      'UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *',
      [JSON.stringify(mrCfg), groupId]
    );
    res.json({ group: updated[0], bracket, bothFinished: targetMatch.status === 'completed' });
  } catch (err: any) {
    res.status(500).json({ error: err.message || 'Failed to record boat finish' });
  }
});

export async function processEventReminders(): Promise<void> {
  try {
    const due = await query<{ id: string; name: string; description: string; start_time: string }>(`SELECT id, name, description, start_time FROM sailing_groups WHERE reminder_sent_at IS NULL AND COALESCE(email_reminders, true) = true AND start_time > NOW() AND start_time <= NOW() + INTERVAL '60 minutes'`);
    const addr = (process.env.SITE_ADDRESS || 'https://localhost').trim();
    const url = (addr.startsWith('http') ? addr.replace(/\/+$/, '') : `https://${addr}`) + '/?tab=fleet';
    for (const g of due) {
      const claimed = await query(`UPDATE sailing_groups SET reminder_sent_at = NOW() WHERE id = $1 AND reminder_sent_at IS NULL RETURNING id`, [g.id]);
      if (!claimed.length) continue;
      const members = await query<{ email: string; alias: string; hometown: string | null; home_lat: number | null; home_lon: number | null }>(`SELECT u.email, COALESCE(p.alias, u.email) AS alias, p.hometown, p.home_lat, p.home_lon FROM group_members gm JOIN users u ON u.id = gm.user_id LEFT JOIN profiles p ON p.user_id = gm.user_id WHERE gm.group_id = $1`, [g.id]);
      for (const m of members) await sendEventReminderEmail(m.email, m.alias, g.name, g.description || '', g.start_time, url, { lat: m.home_lat, lon: m.home_lon, hometown: m.hometown }).catch(e => console.error('Reminder err:', e));
    }
  } catch (e) { console.error('processEventReminders error:', e); }
}

export default router;
