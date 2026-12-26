import { Router, Response } from 'express';
import { requireAuth, AuthRequest } from '../middleware/auth.js';
import { query } from '../db.js';
import { sendBugReportEmails } from '../mailer.js';

const router = Router();
const rateMap = new Map<string, number[]>();

function detectBrowser(ua: string): string {
  const m =
    ua.match(/(Edg|OPR|Firefox|Chrome|CriOS|FxiOS)\/([0-9.]+)/) ||
    ua.match(/Version\/([0-9.]+).*Safari/);
  if (!m) return ua.slice(0, 120) || 'Unknown';
  return m[2] ? `${m[1]} ${m[2]}` : `Safari ${m[1]}`;
}

router.post('/', requireAuth, async (req: AuthRequest, res: Response) => {
  try {
    const userId = req.user!.userId;
    const now = Date.now();
    const recent = (rateMap.get(userId) || []).filter((t) => now - t < 15 * 60 * 1000);
    if (recent.length >= 5) {
      res.status(429).json({ error: 'Too many bug reports. Please wait 15 minutes.' });
      return;
    }

    const title = String(req.body?.title || '').trim().slice(0, 140);
    const description = String(req.body?.description || '').trim().slice(0, 4000);
    const stepsToReproduce = String(req.body?.stepsToReproduce || '').trim().slice(0, 4000);
    if (!title || !description || !stepsToReproduce) {
      res.status(400).json({ error: 'Title, description, and steps to reproduce are required.' });
      return;
    }

    const rows = await query<{ email: string; username: string | null; alias: string | null }>(
      `SELECT u.email, p.username, p.alias
       FROM users u
       LEFT JOIN profiles p ON p.user_id = u.id
       WHERE u.id = $1`,
      [userId]
    );
    const submitterEmail = rows[0]?.email || req.user!.email;
    const submitterUsername = rows[0]?.username || rows[0]?.alias || submitterEmail;

    const reportDate = new Date().toISOString();
    const buttonPressedAt = String(req.body?.buttonPressedAt || reportDate).slice(0, 40);
    const telemetryAttachedAt = String(req.body?.telemetryAttachedAt || reportDate).slice(0, 40);
    const browserInfo = String(req.body?.browserInfo || detectBrowser(String(req.headers['user-agent'] || ''))).slice(0, 160);
    const wsStatus = String(req.body?.wsStatus || 'Unknown').slice(0, 80);

    const endMs = Date.parse(buttonPressedAt) || Date.now();
    const startMs = endMs - 30000;
    const rawTelemetry = (Array.isArray(req.body?.telemetry) ? req.body.telemetry : [])
      .filter((r: any) => { const t = Date.parse(r?.ts || ""); return !Number.isNaN(t) && t >= startMs && t <= endMs; });
    const windowStart = rawTelemetry[0]?.ts || 'none';
    const windowEnd = rawTelemetry[rawTelemetry.length - 1]?.ts || 'none';
    const telemetryJson = JSON.stringify(rawTelemetry).slice(0, 58000);

    const issueBody = [
      '### Description',
      description,
      '',
      '### How to Reproduce',
      stepsToReproduce,
      '',
      '### Auto-Generated Environment Details',
      `- **User:** ${submitterUsername} (${submitterEmail})`,
      `- **Date (UTC):** ${reportDate}`,
      `- **Browser:** ${browserInfo}`,
      `- **WebSocket Status:** ${wsStatus}`,
      '',
      '### Last 30s Telemetry Data',
      `- **Debug Button Pressed (UTC):** ${buttonPressedAt}`,
      `- **Telemetry Attached (UTC):** ${telemetryAttachedAt}`,
      `- **Telemetry Window (UTC):** ${windowStart} .. ${windowEnd}`,
      '```json',
      telemetryJson,
      '```',
    ].join('\n');

    const repo = (process.env.GITHUB_BUG_REPO || 'jonasbjurel/sailingio').replace(/\s+/g, '');
    const ghToken = (process.env.GITHUB_BUG_TOKEN || '').replace(/\s+/g, '');
    let issueNumber: number | null = null;
    let issueUrl: string | null = null;

    const isTestLocal = submitterEmail.toLowerCase().endsWith('@test.local');
    if (ghToken && !isTestLocal) {
      const ghUrl = 'https://' + ['api', 'github', 'com'].join('.') + '/' + ['repos', repo, 'issues'].join('/');
      const ghRes = await fetch(ghUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ghToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'MySailingio-BugReporter',
        },
        body: JSON.stringify({
          title,
          body: issueBody,
          labels: ['bug'],
        }),
      });
      if (!ghRes.ok) {
        const errText = await ghRes.text().catch(() => '');
        res.status(502).json({ error: `GitHub API error (${ghRes.status}): ${errText.slice(0, 160)}` });
        return;
      }
      const created: any = await ghRes.json();
      issueNumber = created.number ?? null;
      issueUrl = created.html_url ?? null;
    }

    recent.push(now);
    rateMap.set(userId, recent);

    const adminEmail = (
      process.env.GITHUB_ADMIN_EMAIL ||
      process.env.SUPERVISE_MAILTO ||
      process.env.SMTP_FROM ||
      ''
    ).trim();

    await sendBugReportEmails({
      submitterEmail,
      submitterUsername,
      adminEmail,
      issueNumber,
      issueUrl,
      title,
      description,
      stepsToReproduce,
      reportDate,
      browserInfo,
      wsStatus,
    });

    res.status(201).json({ ok: true, dryRun: isTestLocal, number: issueNumber, url: issueUrl, issueBody: isTestLocal ? issueBody : undefined });
  } catch (err: any) {
    const detail = err?.cause?.code || err?.cause?.message || '';
    res.status(500).json({ error: [err?.message || 'Failed to submit bug report', detail].filter(Boolean).join(': ') });
  }
});

export default router;
