import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { verifyToken } from './middleware/auth.js';
import { query } from './db.js';

interface ClientMeta {
  ws: WebSocket;
  userId: string;
  alias: string;
  activeGroupId: string | null;
  role: string | null;
  activeBoatId: string | null;
  boatName: string;
  hullColor: string;
  lastTelemetryAt: number;
}

interface TelemetryPerms {
  pos?: boolean;
  cog?: boolean;
  hdg?: boolean;
  sog?: boolean;
  stw?: boolean;
  tws?: boolean;
  aws?: boolean;
  twd?: boolean;
  awa?: boolean;
  heel?: boolean;
  sheet?: boolean;
  rudder?: boolean;
}

interface GroupConfigCache {
  id: string;
  mode: 'real' | 'sim';
  start_time: string;
  duration_mins: number;
  shared_telemetry: TelemetryPerms;
  waypoints: Array<{ lat: number; lon: number }>;
  sim_weather: {
    wind_align?: 'fixed' | 'wp1_wp2';
    base_twd: number;
    twd_var_deg: number;
    twd_period_sec: number;
    base_tws: number;
    max_gust_tws?: number;
    tws_gust_var?: number;
    drift_speed: number;
    drift_heading: number;
    drift_var: number;
  };
  cachedAt: number;
}

const clients = new Map<WebSocket, ClientMeta>();
const groupConfigs = new Map<string, GroupConfigCache>();

function bearingDeg(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const p1 = lat1 * toRad;
  const p2 = lat2 * toRad;
  const dl = (lon2 - lon1) * toRad;
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

async function getGroupConfig(groupId: string, forceRefresh = false): Promise<GroupConfigCache | null> {
  const cached = groupConfigs.get(groupId);
  if (cached && !forceRefresh && Date.now() - cached.cachedAt < 5000) {
    return cached;
  }
  const rows = await query(
    'SELECT id, mode, start_time, duration_mins, shared_telemetry, waypoints, sim_weather FROM sailing_groups WHERE id = $1',
    [groupId]
  );
  if (rows.length === 0) return null;
  const cfg: GroupConfigCache = {
    id: rows[0].id,
    mode: rows[0].mode,
    start_time: rows[0].start_time,
    duration_mins: Number(rows[0].duration_mins || 60),
    shared_telemetry: rows[0].shared_telemetry || {},
    waypoints: Array.isArray(rows[0].waypoints) ? rows[0].waypoints : [],
    sim_weather: rows[0].sim_weather || {},
    cachedAt: Date.now(),
  };
  groupConfigs.set(groupId, cfg);
  return cfg;
}

export function forceEndGroupSession(groupId: string, reason = 'Event was deleted by the owner.'): void {
  broadcastToGroup(groupId, { type: 'EVENT_ENDED', groupId, reason });
  groupConfigs.delete(groupId);
  for (const m of clients.values()) {
    if (m.activeGroupId === groupId) {
      m.activeGroupId = null;
      m.role = null;
    }
  }
}

function broadcastToGroup(groupId: string, payload: object, excludeWs?: WebSocket): void {
  const msg = JSON.stringify(payload);
  for (const [ws, meta] of clients.entries()) {
    if (meta.activeGroupId === groupId && ws !== excludeWs && ws.readyState === WebSocket.OPEN) {
      ws.send(msg);
    }
  }
}

function sanitizeTelemetry(raw: Record<string, any>, perms: TelemetryPerms): Record<string, any> {
  const clean: Record<string, any> = {
    activeWp: raw.activeWp ?? 1,
    distToWp: raw.distToWp ?? 0,
    lat: raw.lat,
    lon: raw.lon,
    cog: raw.cog,
  };

  if (perms.hdg) clean.hdg = raw.hdg;
  if (perms.sog) clean.sog = raw.sog;
  if (perms.stw) clean.stw = raw.stw;
  if (perms.tws) clean.tws = raw.tws;
  if (perms.aws) clean.aws = raw.aws;
  if (perms.twd) clean.twd = raw.twd;
  if (perms.awa) clean.awa = raw.awa;
  if (perms.heel) clean.heel = raw.heel;
  if (perms.sheet) clean.sheet = raw.sheet;
  if (perms.rudder) clean.rudder = raw.rudder;

  return clean;
}

function buildMatchRaceBracket(members: Array<{ user_id: string; alias: string }>) {
  const list = [...members].sort(() => Math.random() - 0.5);
  const mid = Math.ceil(list.length / 2);
  const groupA = list.slice(0, mid);
  const groupB = list.slice(mid);

  const roundRobin = (grp: typeof list) => {
    const pairs: Array<{ p1: string; p2: string; winner: string | null }> = [];
    for (let i = 0; i < grp.length; i++) {
      for (let j = i + 1; j < grp.length; j++) {
        pairs.push({ p1: grp[i].alias, p2: grp[j].alias, winner: null });
      }
    }
    return pairs;
  };

  return {
    generatedAt: new Date().toISOString(),
    groupStage: {
      groupA: groupA.map((m) => m.alias),
      groupB: groupB.map((m) => m.alias),
      matchesA: roundRobin(groupA),
      matchesB: roundRobin(groupB),
    },
    quarterFinals: [
      { match: 'QF1', p1: 'A1', p2: 'B4', winner: null },
      { match: 'QF2', p1: 'B2', p2: 'A3', winner: null },
      { match: 'QF3', p1: 'B1', p2: 'A4', winner: null },
      { match: 'QF4', p1: 'A2', p2: 'B3', winner: null },
    ],
    semiFinals: [
      { match: 'SF1', p1: 'Winner QF1', p2: 'Winner QF2', winner: null },
      { match: 'SF2', p1: 'Winner QF3', p2: 'Winner QF4', winner: null },
    ],
    final: { match: 'FINAL', p1: 'Winner SF1', p2: 'Winner SF2', winner: null },
  };
}
export function attachFleetWebSocketHub(server: http.Server): void {
  const wss = new WebSocketServer({ server, path: '/ws' });

  wss.on('connection', async (ws, req) => {
    try {
      const url = new URL(req.url || '', 'http://' + (req.headers.host || 'localhost'));
      const token = url.searchParams.get('token');
      if (!token) {
        ws.close(4001, 'Missing auth token');
        return;
      }

      const payload = verifyToken(token);
      const profiles = await query<{ alias: string }>('SELECT alias FROM profiles WHERE user_id = $1', [payload.userId]);
      if (profiles.length === 0) {
        ws.close(4002, 'Profile not found');
        return;
      }

      const meta: ClientMeta = {
        ws,
        userId: payload.userId,
        alias: profiles[0].alias,
        activeGroupId: null,
        role: null,
        activeBoatId: null,
        boatName: 'RC Sailboat',
        hullColor: '#00E5FF',
        lastTelemetryAt: 0,
      };
      clients.set(ws, meta);

      ws.send(JSON.stringify({ type: 'CONNECTED', userId: meta.userId, alias: meta.alias }));

      ws.on('message', async (rawBuf) => {
        try {
          const msg = JSON.parse(rawBuf.toString());

          if (msg.type === 'JOIN_GROUP') {
            if (meta.activeGroupId) {
              broadcastToGroup(meta.activeGroupId, { type: 'BOAT_LEFT', userId: meta.userId }, ws);
            }

            if (!msg.groupId) {
              meta.activeGroupId = null;
              meta.role = null;
              ws.send(JSON.stringify({ type: 'GROUP_LEFT' }));
              return;
            }

            const memberRows = await query(
              'SELECT gm.role FROM group_members gm WHERE gm.group_id = $1 AND gm.user_id = $2',
              [msg.groupId, meta.userId]
            );
            if (memberRows.length === 0) {
              ws.send(JSON.stringify({ type: 'ERROR', error: 'Not a confirmed member of this group.' }));
              return;
            }

            let boatName = 'RC Sailboat';
            let hullColor = '#00E5FF';
            if (msg.boatId) {
              const boatRows = await query(
                'SELECT boat_name, hull_color FROM boats WHERE id = $1 AND owner_id = $2',
                [msg.boatId, meta.userId]
              );
              if (boatRows.length > 0) {
                boatName = boatRows[0].boat_name;
                hullColor = boatRows[0].hull_color;
                await query(
                  'UPDATE group_members SET active_boat_id = $1 WHERE group_id = $2 AND user_id = $3',
                  [msg.boatId, msg.groupId, meta.userId]
                );
              }
            }

            meta.activeGroupId = msg.groupId;
            meta.role = memberRows[0].role;
            meta.activeBoatId = msg.boatId || null;
            meta.boatName = boatName;
            meta.hullColor = hullColor;

            let fullGroup = (await query('SELECT * FROM sailing_groups WHERE id = $1', [msg.groupId]))[0];
            if (fullGroup) {
              const endMs = new Date(fullGroup.start_time).getTime() + Number(fullGroup.duration_mins || 60) * 60000;
              if (Date.now() >= endMs) {
                meta.activeGroupId = null;
                meta.role = null;
                ws.send(JSON.stringify({ type: 'EVENT_ENDED', groupId: msg.groupId, reason: 'This event has already ended.' }));
                return;
              }
            }
            if (
              fullGroup &&
              fullGroup.group_type === 'match_race' &&
              fullGroup.match_race_cfg?.signup_deadline &&
              !fullGroup.match_race_cfg?.bracket &&
              new Date(fullGroup.match_race_cfg.signup_deadline) <= new Date()
            ) {
              const members = await query<{ user_id: string; alias: string }>(
                'SELECT gm.user_id, p.alias FROM group_members gm JOIN profiles p ON p.user_id = gm.user_id WHERE gm.group_id = $1',
                [msg.groupId]
              );
              const updatedMr = Object.assign({}, fullGroup.match_race_cfg, {
                bracket: buildMatchRaceBracket(members),
              });
              fullGroup = (
                await query('UPDATE sailing_groups SET match_race_cfg = $1::jsonb WHERE id = $2 RETURNING *', [
                  JSON.stringify(updatedMr),
                  msg.groupId,
                ])
              )[0];
            }

            ws.send(JSON.stringify({ type: 'GROUP_JOINED', group: fullGroup, myRole: meta.role }));
          }

          else if (msg.type === 'TELEMETRY_UP' && meta.activeGroupId && msg.data) {
            const cfg = await getGroupConfig(meta.activeGroupId);
            if (!cfg) return;
            const endMs = new Date(cfg.start_time).getTime() + cfg.duration_mins * 60000;
            if (Date.now() >= endMs) {
              ws.send(JSON.stringify({ type: 'EVENT_ENDED', groupId: meta.activeGroupId, reason: 'Event duration reached.' }));
              meta.activeGroupId = null;
              return;
            }

            if (typeof msg.data.hullColor === 'string' && /^#[0-9a-fA-F]{6}$/.test(msg.data.hullColor)) {
              meta.hullColor = msg.data.hullColor;
            }
            if (typeof msg.data.boatName === 'string' && msg.data.boatName.trim()) {
              meta.boatName = msg.data.boatName.trim().slice(0, 40);
            }

            meta.lastTelemetryAt = Date.now();
            const filteredData = sanitizeTelemetry(msg.data, cfg.shared_telemetry);

            broadcastToGroup(
              meta.activeGroupId,
              {
                type: 'FLEET_TELEMETRY',
                groupId: meta.activeGroupId,
                userId: meta.userId,
                alias: meta.alias,
                boatId: meta.activeBoatId,
                boatName: meta.boatName,
                hullColor: meta.hullColor,
              legIndex: Number(msg.data.legIndex ?? 0),
              passedMarks: String(msg.data.passedMarks || ''),
              distToNextM: Number(msg.data.distToNextM ?? 0),
              vmgToNext: Number(msg.data.vmgToNext ?? 0),
              etaNextSec: Number(msg.data.etaNextSec ?? 0),
              ocsPenalty: Boolean(msg.data.ocsPenalty),
              ocsCount: Number(msg.data.ocsCount ?? 0),
              finished: Boolean(msg.data.finished),
              finishTimeSec: Number(msg.data.finishTimeSec ?? 0),
                ts: Date.now(),
                data: filteredData,
              },
              ws
            );
          }

          else if (msg.type === 'COURSE_UPDATE' && meta.activeGroupId && Array.isArray(msg.waypoints)) {
            if (meta.role !== 'owner' && meta.role !== 'admin') return;

            await query('UPDATE sailing_groups SET waypoints = $1::jsonb WHERE id = $2', [
              JSON.stringify(msg.waypoints),
              meta.activeGroupId,
            ]);
            await getGroupConfig(meta.activeGroupId, true);

            broadcastToGroup(meta.activeGroupId, {
              type: 'COURSE_UPDATED',
              groupId: meta.activeGroupId,
              updatedBy: meta.alias,
              waypoints: msg.waypoints,
            });
          }

          else if (msg.type === 'GROUP_SETTINGS_UPDATED' && meta.activeGroupId) {
            if (meta.role !== 'owner' && meta.role !== 'admin') return;
            await getGroupConfig(meta.activeGroupId, true);
            const fullGroup = (await query('SELECT * FROM sailing_groups WHERE id = $1', [meta.activeGroupId]))[0];
            if (fullGroup) {
              broadcastToGroup(meta.activeGroupId, {
                type: 'GROUP_CONFIG_SYNC',
                group: fullGroup,
              });
            }
          }
        } catch {
          // Ignore malformed JSON frames
        }
      });

      ws.on('close', () => {
        if (meta.activeGroupId) {
          broadcastToGroup(meta.activeGroupId, { type: 'BOAT_LEFT', userId: meta.userId }, ws);
        }
        clients.delete(ws);
      });
    } catch {
      ws.close(4003, 'Authentication failed');
    }
  });

  // 10-second stale boat reaper
  const ttlMs = Number(process.env.TELEMETRY_TTL_SECONDS || 10) * 1000;
  setInterval(() => {
    const now = Date.now();
    for (const meta of clients.values()) {
      if (meta.activeGroupId && meta.lastTelemetryAt > 0 && now - meta.lastTelemetryAt > ttlMs) {
        broadcastToGroup(meta.activeGroupId, { type: 'BOAT_LEFT', userId: meta.userId }, meta.ws);
        meta.lastTelemetryAt = 0;
      }
    }
  }, 3000);

  // Server Simulation Weather & Sea Current Engine (1 Hz Ticks)
  const weatherTickMs = Number(process.env.SIM_WEATHER_TICK_MS || 1000);
  setInterval(async () => {
    const activeSimGroups = new Set<string>();
    for (const meta of clients.values()) {
      if (meta.activeGroupId) activeSimGroups.add(meta.activeGroupId);
    }

    const tSec = Date.now() / 1000;

    for (const groupId of activeSimGroups) {
      const cfg = await getGroupConfig(groupId);
      if (!cfg) continue;
      const endMs = new Date(cfg.start_time).getTime() + cfg.duration_mins * 60000;
      if (Date.now() >= endMs) {
        broadcastToGroup(groupId, { type: 'EVENT_ENDED', groupId, reason: 'Event duration has ended.' });
        for (const m of clients.values()) {
          if (m.activeGroupId === groupId) {
            m.activeGroupId = null;
            m.role = null;
          }
        }
        continue;
      }
      if (cfg.mode !== 'sim') continue;

      const w = cfg.sim_weather;
      const period = Math.max(10, Number(w.twd_period_sec || 60));
      const phase = (2 * Math.PI * tSec) / period;

      let baseTwd = Number(w.base_twd ?? 315);
      if (w.wind_align === 'wp1_wp2' && cfg.waypoints.length >= 2) {
        const wp1 = cfg.waypoints[0];
        const wp2 = cfg.waypoints[1];
        if (wp1 && wp2 && (wp1.lat || wp1.lon) && (wp2.lat || wp2.lon)) {
          baseTwd = bearingDeg(wp1.lat, wp1.lon, wp2.lat, wp2.lon);
        }
      }

      const twdShift = Math.sin(phase) * (w.twd_var_deg || 0) + Math.sin(phase * 2.3) * ((w.twd_var_deg || 0) * 0.25);
      const twd = Math.round((baseTwd + twdShift + 360) % 360);

      const meanTws = Number(w.base_tws ?? 8.0);
      const maxGust = Number(w.max_gust_tws ?? (meanTws + Number(w.tws_gust_var || 0)));
      const gustAmp = Math.max(0, maxGust - meanTws);
      const gustWave = Math.max(0, Math.sin(phase * 1.7 + 1.1) * 0.65 + Math.sin(phase * 3.1) * 0.35);
      const tws = Number(Math.max(0.5, meanTws + gustAmp * gustWave).toFixed(1));

      const driftDelta = Math.sin(phase * 0.5) * (w.drift_var || 0);
      const driftSpd = Number(Math.max(0, (w.drift_speed || 0) + driftDelta).toFixed(2));
      const driftSet = Math.round(((w.drift_heading || 90) + Math.sin(phase * 0.4) * 5 + 360) % 360);

      broadcastToGroup(groupId, {
        type: 'WEATHER_TICK',
        groupId,
        twd,
        tws,
        driftSet,
        driftSpd,
      });
    }
  }, weatherTickMs);
}
