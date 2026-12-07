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
    `SELECT gm.role, sg.audio_mode, sg.name AS group_name, p.alias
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

  const { role, audio_mode, alias } = rows[0];
  if (audio_mode === 'off') {
    res.status(403).json({ error: 'Voice communications are disabled for this sailing group.' });
    return;
  }

  const apiKey = process.env.LIVEKIT_API_KEY!;
  const apiSecret = process.env.LIVEKIT_API_SECRET!;

  const at = new AccessToken(apiKey, apiSecret, {
    identity: userId,
    name: `${alias} (${role.toUpperCase()})`,
    ttl: '4h',
  });

  // All members can listen and publish audio; the client UI enforces PTT vs Open Mic
  // based on audio_mode ('ptt_only', 'open_duplex', 'instructor_broadcast') and role.
  at.addGrant({
    roomJoin: true,
    room: `group_${groupId}`,
    canPublish: true,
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
