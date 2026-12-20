import 'dotenv/config';
import http from 'http';
import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import groupRoutes, { processEventReminders } from './routes/groups.js';
import eventRoutes from './routes/events.js';
import voiceRoutes from './routes/voice.js';
import { attachFleetWebSocketHub } from './wsHub.js';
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
attachFleetWebSocketHub(server);
setInterval(() => { void processEventReminders(); }, 60000);
void processEventReminders();

const PORT = Number(process.env.PORT || 3000);
server.listen(PORT, () => {
  console.log(`RC Sailboat Fleet Server (REST + WS + Sim Weather) listening on port ${PORT}`);
});