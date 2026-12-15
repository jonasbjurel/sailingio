import { Router, Response } from 'express';
import { AccessToken } from 'livekit-server-sdk';
import { query } from '../db.js';
import { AuthRequest, requireAuth } from '../middleware/auth.js';

const router = Router();

// POST /api/groups/:groupId/voice-token
router.post('/:groupId/voice-token', requireAuth, async (req: AuthRequest, res: Response) => {
  const { groupId } = req.params;
  const userId = req.user!.userId;

  const rows = await query(
    `SELECT gm.role, sg.audio_mode, sg.name AS group_name, sg.start_time, sg.duration_mins, p.alias
     FROM group_members gm
     JOIN sailing_groups sg ON sg.id = gm.group_id
     JOIN profiles p ON p.user_id = gm.user_id
     WHERE gm.group_id = $1 AND gm.user_id = $2`,
    [groupId, userId]
  );

  if (rows.length === 0) {
    res.status(403).json({ error: 'You must be an active member of this sailing group to join voice.' });
    return;
  }

  const { role, audio_mode, start_time, duration_mins, alias } = rows[0];
  if (audio_mode === 'off') {
    res.status(403).json({ error: 'Voice communications are disabled for this sailing group.' });
    return;
  }
  const remainingSec = Math.floor((new Date(start_time).getTime() + Number(duration_mins || 60) * 60000 - Date.now()) / 1000);
  if (remainingSec <= 0) {
    res.status(403).json({ error: 'This event has already ended.' });
    return;
  }

  const apiKey = process.env.LIVEKIT_API_KEY!;
  const apiSecret = process.env.LIVEKIT_API_SECRET!;

  const at = new AccessToken(apiKey, apiSecret, {
    identity: userId,
    name: `${alias} (${role.toUpperCase()})`,
    ttl: Math.min(14400, remainingSec),
  });

  // All members can listen and publish audio; the client UI enforces PTT vs Open Mic
  // based on audio_mode ('ptt_only', 'open_duplex', 'instructor_broadcast') and role.
  const canPub = audio_mode !== 'instructor_broadcast' || role === 'owner' || role === 'admin';
  at.addGrant({
    roomJoin: true,
    room: `group_${groupId}`,
    canPublish: canPub,
    canSubscribe: true,
    canPublishData: true,
  });

  const token = await at.toJwt();
  res.json({
    token,
    url: process.env.LIVEKIT_URL,
    audioMode: audio_mode,
    role,
  });
});

export default router;
