import { Router, Response } from 'express';
import { query } from '../db.js';
import { AuthRequest, requireAuth } from '../middleware/auth.js';

const router = Router();

// GET /api/groups/:groupId/events — List upcoming & recent events with RSVP counts
router.get('/:groupId/events', requireAuth, async (req: AuthRequest, res: Response) => {
  const { groupId } = req.params;
  const userId = req.user!.userId;

  const member = await query(`SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`, [groupId, userId]);
  if (member.length === 0) {
    res.status(403).json({ error: 'Must be a confirmed group member to view events.' });
    return;
  }

  const events = await query(
    `SELECT ge.*,
       (SELECT COUNT(*)::int FROM event_rsvps er WHERE er.event_id = ge.id AND er.status = 'going') AS going_count,
       (SELECT status FROM event_rsvps er2 WHERE er2.event_id = ge.id AND er2.user_id = $2) AS my_rsvp
     FROM group_events ge
     WHERE ge.group_id = $1
     ORDER BY ge.start_time ASC`,
    [groupId, userId]
  );
  res.json(events);
});

// POST /api/groups/:groupId/events — Create Event (Owner or Admin)
router.post('/:groupId/events', requireAuth, async (req: AuthRequest, res: Response) => {
  const { groupId } = req.params;
  const roleRows = await query<{ role: string }>(`SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2`, [groupId, req.user!.userId]);
  if (!roleRows[0] || (roleRows[0].role !== 'owner' && roleRows[0].role !== 'admin')) {
    res.status(403).json({ error: 'Only Owners or Administrators can schedule events.' });
    return;
  }

  const { title, description, eventType, startTime, endTime, locationName } = req.body;
  if (!title || !startTime) {
    res.status(400).json({ error: 'Event title and start time are required.' });
    return;
  }

  const rows = await query(
    `INSERT INTO group_events (group_id, title, description, event_type, start_time, end_time, location_name, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [groupId, title.trim(), description || '', eventType || 'casual', startTime, endTime || null, locationName || '', req.user!.userId]
  );
  res.status(201).json(rows[0]);
});

// DELETE /api/groups/:groupId/events/:eventId
router.delete('/:groupId/events/:eventId', requireAuth, async (req: AuthRequest, res: Response) => {
  const { groupId, eventId } = req.params;
  const roleRows = await query<{ role: string }>(`SELECT role FROM group_members WHERE group_id = $1 AND user_id = $2`, [groupId, req.user!.userId]);
  if (!roleRows[0] || (roleRows[0].role !== 'owner' && roleRows[0].role !== 'admin')) {
    res.status(403).json({ error: 'Only Owners or Administrators can delete events.' });
    return;
  }

  await query(`DELETE FROM group_events WHERE id = $1 AND group_id = $2`, [eventId, groupId]);
  res.json({ deleted: true });
});

// POST /api/groups/:groupId/events/:eventId/rsvp
router.post('/:groupId/events/:eventId/rsvp', requireAuth, async (req: AuthRequest, res: Response) => {
  const member = await query(`SELECT 1 FROM group_members WHERE group_id = $1 AND user_id = $2`, [req.params.groupId, req.user!.userId]);
  if (member.length === 0) {
    res.status(403).json({ error: 'Must be a confirmed group member to RSVP.' });
    return;
  }
  const { status, boatId } = req.body; // 'going' | 'maybe' | 'declined'
  if (!['going', 'maybe', 'declined'].includes(status)) {
    res.status(400).json({ error: 'Invalid RSVP status.' });
    return;
  }

  await query(
    `INSERT INTO event_rsvps (event_id, user_id, boat_id, status, updated_at)
     VALUES ($1, $2, $3, $4, now())
     ON CONFLICT (event_id, user_id)
     DO UPDATE SET status = EXCLUDED.status, boat_id = EXCLUDED.boat_id, updated_at = now()`,
    [req.params.eventId, req.user!.userId, boatId || null, status]
  );
  res.json({ rsvp: status });
});

export default router;