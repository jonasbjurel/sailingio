import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import groupRoutes, { processEventReminders } from './routes/groups.js';
import eventRoutes from './routes/events.js';
import voiceRoutes from './routes/voice.js';
import { attachFleetWebSocketHub, getLiveKpiCounts } from './wsHub.js';
import { query, ensureKpiSchema } from './db.js';
import { validateStartupConfig } from './config.js';

validateStartupConfig();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const rawCors = (process.env.CORS_ALLOWED_ORIGINS || '').trim();
const siteAddr = (process.env.SITE_ADDRESS || '').trim();
const defaultOrigins = siteAddr
  ? [siteAddr.startsWith('http') ? siteAddr : `https://${siteAddr}`, 'http://127.0.0.1:3000', 'http://localhost:3000']
  : true;
const corsOrigin = rawCors ? rawCors.split(',').map(o => o.trim()).filter(Boolean) : defaultOrigins;
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '100kb' }));

// Health check for the client's "Test Connection" button
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', ts: Date.now() });
});

app.use('/api/auth', authRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/groups', eventRoutes);
app.use('/api/groups', voiceRoutes);

const server = http.createServer(app);
ensureKpiSchema().catch((e) => console.error("KPI schema init error:", e));

app.get("/api/internal/kpi", async (req, res) => {
  const ip = req.socket.remoteAddress || "";
  const isInternal = ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1" || /^::ffff:(10.|172.(1[6-9]|2[0-9]|3[01]).|192.168.)/.test(ip) || /^(10.|172.(1[6-9]|2[0-9]|3[01]).|192.168.)/.test(ip);
  if (!isInternal) return res.status(403).json({ error: "Forbidden" });
  try {
    const { loggedInUsers, activeBots } = getLiveKpiCounts();
    const evRows = await query<{ cnt: string }>(
      "SELECT COUNT(*)::text AS cnt FROM sailing_groups WHERE NOW() >= (start_time - INTERVAL '5 minutes') AND NOW() <= (start_time + (duration_mins || ' minutes')::interval)"
    );
    const activeEvents = parseInt(evRows[0]?.cnt || "0", 10);
    res.json({ loggedInUsers, activeEvents, activeBots });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});

attachFleetWebSocketHub(server);
setInterval(() => { void processEventReminders(); }, 60000);
void processEventReminders();

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, () => {
  console.log(`RC Sailboat Fleet Server (REST + WS + Sim Weather) listening on port ${PORT}`);
});