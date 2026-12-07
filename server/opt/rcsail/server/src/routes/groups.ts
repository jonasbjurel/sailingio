import { Router, Response } from 'express';
import { query } from '../db.js';
import { AuthRequest, requireAuth } from '../middleware/auth.js';

const router = Router();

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
    `SELECT sg.id, sg.name, sg.description, sg.group_type, sg.mode, sg.audio_mode,
            sg.location_name, sg.start_time, sg.duration_mins,
            p.alias AS owner_alias, p.hometown AS owner_hometown,
            (SELECT COUNT(*)::int FROM group_members gm2 WHERE gm2.group_id = sg.id) AS member_count
     FROM sailing_groups sg
     JOIN profiles p ON p.user_id = sg.owner_id
     WHERE sg.visibility = 'listed'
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
    sharedTelemetry, simWeather, oneDesign, matchRaceCfg, waypoints
  } = req.body;

  if (!name || name.trim().length < 3) {
    res.status(400).json({ error: 'Event name must be at least 3 characters.' });
    return;
  }

  const safeDesc = String(description || '').slice(0, 360);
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

  const rows = await query(
    `INSERT INTO sailing_groups (
       name, description, owner_id, visibility, group_type, mode, audio_mode,
       location_name, location_lat, location_lon, start_time, duration_mins,
       shared_telemetry, sim_weather, one_design, match_race_cfg, waypoints
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb, $17::jsonb)
     RETURNING *`,
    [
      name.trim(), safeDesc, req.user!.userId,
      visibility || 'listed', groupType || 'casual', safeMode, safeAudio,
      safeMode === 'real' ? (locationName || '') : 'Simulated Arena',
      safeMode === 'real' ? (locationLat ?? null) : null,
      safeMode === 'real' ? (locationLon ?? null) : null,
      startTime || new Date().toISOString(),
      Math.max(5, Number(durationMins || 60)),
      JSON.stringify(telemetryFlags),
      JSON.stringify(weatherCfg),
      JSON.stringify(oneDesignCfg),
      JSON.stringify(mrCfg),
      JSON.stringify(Array.isArray(waypoints) ? waypoints : []),
    ]
  );

  res.status(201).json(rows[0]);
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
    `SELECT gi.*, p.username, p.alias, p.hometown
     FROM group_invites gi
     JOIN profiles p ON p.user_id = gi.user_id
     WHERE gi.group_id = $1 AND gi.status = 'pending'`,
    [groupId]
  );

  res.json({ group, roster, pending, myRole: role });
});
// PATCH /api/groups/:id — Modify an existing Event (Owner or Admin)
router.patch('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const role = await getMemberRole(groupId, req.user!.userId);
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Only Owners or Administrators can edit this event.' });
    return;
  }

  const {
    name, description, visibility, groupType, mode, audioMode,
    locationName, locationLat, locationLon, startTime, durationMins,
    sharedTelemetry, simWeather, oneDesign, matchRaceCfg, waypoints
  } = req.body;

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
       location_name = COALESCE($7, location_name),
       location_lat = COALESCE($8, location_lat),
       location_lon = COALESCE($9, location_lon),
       start_time = COALESCE($10, start_time),
       duration_mins = COALESCE($11, duration_mins),
       shared_telemetry = COALESCE($12::jsonb, shared_telemetry),
       sim_weather = COALESCE($13::jsonb, sim_weather),
       one_design = COALESCE($14::jsonb, one_design),
       match_race_cfg = COALESCE($15::jsonb, match_race_cfg),
       waypoints = COALESCE($16::jsonb, waypoints)
     WHERE id = $17 RETURNING *`,
    [
      name ? name.trim() : null,
      safeDesc,
      visibility || null,
      groupType || null,
      mode || null,
      audioMode || null,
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
    ]
  );

  res.json(rows[0]);
});

// DELETE /api/groups/:id — Delete Event (Owner Only)
router.delete('/:id', requireAuth, async (req: AuthRequest, res: Response) => {
  const rows = await query('DELETE FROM sailing_groups WHERE id = $1 AND owner_id = $2 RETURNING id', [req.params.id, req.user!.userId]);
  if (rows.length === 0) {
    res.status(403).json({ error: 'Only the event Owner can delete this event.' });
    return;
  }
  res.json({ deleted: true });
});

// POST /api/groups/:id/invite — Owner/Admin invites a skipper by username or alias
router.post('/:id/invite', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const role = await getMemberRole(groupId, req.user!.userId);
  if (role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Only Owners or Administrators can send invitations.' });
    return;
  }

  const { target } = req.body;
  const targets = await query<{ user_id: string }>(
    'SELECT user_id FROM profiles WHERE LOWER(username) = $1 OR LOWER(alias) = $1 LIMIT 1',
    [String(target || '').toLowerCase().trim()]
  );
  if (targets.length === 0) {
    res.status(404).json({ error: 'Skipper not found with that username or alias.' });
    return;
  }

  const targetUserId = targets[0].user_id;
  await query(
    `INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status)
     VALUES ($1, $2, $3, 'invite', 'pending')`,
    [groupId, targetUserId, req.user!.userId]
  );
  res.status(201).json({ invited: true });
});

// POST /api/groups/:id/request-join — Skipper asks to join a listed event
router.post('/:id/request-join', requireAuth, async (req: AuthRequest, res: Response) => {
  const groupId = req.params.id;
  const { message } = req.body;
  await query(
    `INSERT INTO group_invites (group_id, user_id, initiated_by, direction, status, message)
     VALUES ($1, $2, $2, 'request', 'pending', $3)`,
    [groupId, req.user!.userId, message || '']
  );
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

export default router;
