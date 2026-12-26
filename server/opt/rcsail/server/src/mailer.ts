import fs from 'fs';
// @ts-ignore
import nodemailer from 'nodemailer';

function wrapWithEndeavourBanner(innerHtml: string, hasBanner: boolean): string {
  const bannerBlock = hasBanner
    ? `<div style="width:100%;height:150px;overflow:hidden;background:#0b192c;">
         <img src="cid:endeavour-banner" alt="MySailingio — RC Sailboat Fleet &amp; Racing" style="width:100%;height:150px;object-fit:cover;display:block;" />
       </div>`
    : `<div style="background:linear-gradient(135deg,#0f2744,#0284c7);padding:18px 20px;color:#ffffff;font-family:sans-serif;">
         <strong style="font-size:18px;letter-spacing:0.5px;">MySailingio</strong>
       </div>`;
  return `<div style="font-family:sans-serif;max-width:560px;margin:auto;border:1px solid #e2e8f0;border-radius:10px;overflow:hidden;background:#ffffff;color:#0f172a;">
    ${bannerBlock}
    <div style="padding:18px 20px;">${innerHtml}</div>
  </div>`;
}

function findBannerPath(): string | null {
  for (const p of ['/app/public/endeavour-lobby.jpg', '/srv/public/endeavour-lobby.jpg', '/opt/rcsail/public/endeavour-lobby.jpg']) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

async function deliverMail(to: string, subject: string, html: string, devLog: string): Promise<void> {
  const smtpHost = (process.env.SMTP_HOST || '').trim();
  const apiKey = (process.env.RESEND_API_KEY || '').trim();
  const fromAddr = (process.env.SMTP_FROM || process.env.EMAIL_FROM_ADDRESS || 'MySailingio <noreply@sailingrace.io>').trim();
  const bannerPath = findBannerPath();
  const wrappedHtml = wrapWithEndeavourBanner(html, Boolean(bannerPath));

  if (smtpHost && !to.toLowerCase().endsWith('@test.local')) {
    const port = Number(process.env.SMTP_PORT || 587);
    const transporter = nodemailer.createTransport({
      host: smtpHost,
      port,
      secure: port === 465,
      auth: process.env.SMTP_USER
        ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
        : undefined,
    });
    await transporter.sendMail({
      from: fromAddr,
      to,
      subject,
      html: wrappedHtml,
      attachments: bannerPath
        ? [{ filename: 'endeavour-lobby.jpg', path: bannerPath, cid: 'endeavour-banner' }]
        : undefined,
    });
    return;
  }

  if (apiKey && apiKey !== 're_your_api_key_here' && !to.toLowerCase().endsWith('@test.local')) {
    const resendUrl = ['https:/', 'https://resend.com', 'emails'].join('/');
    const r = await fetch(resendUrl, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: fromAddr, to: [to], subject, html: wrappedHtml }),
    });
    if (!r.ok) throw new Error(`Mail failed: ${await r.text()}`);
    return;
  }

  const isTestAddr = to.toLowerCase().endsWith('@test.local');
  const rawPlain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (isTestAddr) {
    const testEntry = `\n=== [${new Date().toISOString()}] ${devLog} ===\nTO: ${to}\nSUBJECT: ${subject}\nBODY: ${rawPlain}\n`;
    console.log(testEntry);
    try { fs.appendFileSync('/tmp/test-mails.log', testEntry); } catch {}
    return;
  }
  const plain = rawPlain.replace(/reset_token=([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, 'reset_token=$1...(redacted)');
  const safeDevLog = devLog.replace(/reset_token=([A-Za-z0-9_-]{4})[A-Za-z0-9_-]+/g, 'reset_token=$1...(redacted)');
  const entry = `\n=== [${new Date().toISOString()}] ${safeDevLog} ===\nTO: ${to}\nSUBJECT: ${subject}\nBODY: ${plain}\n`;
  console.log(entry);
}

function escHtml(v: string | undefined | null): string {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c
  ));
}

export async function sendOtpEmail(toEmail: string, alias: string, otpCode: string): Promise<void> {
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: auto; padding: 20px;">
      <h2>Welcome aboard, ${escHtml(alias)}!</h2>
      <p>Enter this 6-digit code in the <strong>Fleet, Race &amp; Events</strong> tab to activate your skipper account:</p>
      <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; padding: 14px; background: #0f2744; color: #38bdf8; text-align: center; border-radius: 8px;">
        ${otpCode}
      </div>
      <p style="color: #64748b; font-size: 13px; margin-top: 16px;">This code expires in ${process.env.OTP_EXPIRY_MINUTES || 15} minutes.</p>
    </div>
  `;
  await deliverMail(
    toEmail,
    `Your RC Sailboat Fleet Verification Code: ${otpCode}`,
    html,
    `[DEV MAIL] OTP for ${alias} <${toEmail}>: ${otpCode}`
  );
}

export async function sendPasswordResetEmail(
  toEmail: string,
  alias: string,
  username: string,
  resetUrl: string
): Promise<void> {
  const html = `
    <div style="font-family: sans-serif; max-width: 480px; margin: auto; padding: 20px;">
      <h2>Skipper Account Recovery</h2>
      <p>Hello <strong>${escHtml(alias)}</strong>,</p>
      <p>Your registered skipper username is: <strong style="font-size: 16px;">${escHtml(username)}</strong></p>
      <p>Click the button below to set a new password (valid for 30 minutes, single-use):</p>
      <p style="margin: 22px 0;">
        <a href="${resetUrl}" style="background: #0284c7; color: #ffffff; padding: 12px 20px; text-decoration: none; border-radius: 8px; font-weight: bold;">
          Reset My Password
        </a>
      </p>
      <p style="color: #64748b; font-size: 12px; word-break: break-all;">Or open this link: ${resetUrl}</p>
    </div>
  `;
  await deliverMail(
    toEmail,
    'RC Sailboat Fleet — Username & Password Reset',
    html,
    `[DEV MAIL] Password Reset for ${alias} <${toEmail}> | Username: ${username} | Link: ${resetUrl}`
  );
}

export function resolveUserTimeZone(homeLat?: number | null, homeLon?: number | null, hometown?: string | null): string {
  const ht = (hometown || '').toLowerCase();
  if (ht.includes('sweden') || ht.includes('sverige') || ht.includes('stockholm') || ht.includes('tyres') || ht.includes('skog')) return 'Europe/Stockholm';
  if (ht.includes('norway') || ht.includes('oslo')) return 'Europe/Oslo';
  if (ht.includes('denmark') || ht.includes('copenhagen')) return 'Europe/Copenhagen';
  if (ht.includes('finland') || ht.includes('helsinki')) return 'Europe/Helsinki';
  if (ht.includes('uk') || ht.includes('united kingdom') || ht.includes('london')) return 'Europe/London';
  if (typeof homeLon === 'number' && Number.isFinite(homeLon)) {
    const offset = Math.round(homeLon / 15);
    if (offset === 0) return 'UTC';
    return offset > 0 ? `Etc/GMT-${offset}` : `Etc/GMT+${Math.abs(offset)}`;
  }
  return process.env.DEFAULT_TIMEZONE || 'Europe/Stockholm';
}

export function formatEventTime(startIso: string, homeLat?: number | null, homeLon?: number | null, hometown?: string | null): string {
  const d = new Date(startIso);
  if (isNaN(d.getTime())) return startIso;
  const tz = resolveUserTimeZone(homeLat, homeLon, hometown);
  const localStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', timeZoneName: 'short', hour12: false
  }).format(d);
  const gmtTime = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'UTC',
    hour: '2-digit', minute: '2-digit', hour12: false
  }).format(d);
  return `${localStr} (${gmtTime} GMT)`;
}

async function postMail(subject: string, to: string, html: string, devLog: string): Promise<void> {
  await deliverMail(to, subject, html, devLog);
}

export async function sendReferralInviteEmail(toEmail: string, inviter: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }, inviterEmail?: string): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px 12px;border-radius:6px;margin:12px 0;">${escHtml(evDesc)}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:560px;margin:auto;padding:20px;color:#0f172a;line-height:1.5;">
    <h2 style="color:#0284c7;margin-top:0;">You're Invited to MySailingio!</h2>
    <p><strong>${escHtml(inviter)}</strong>${inviterEmail ? ` (${escHtml(inviterEmail)})` : ''} invited you to race in <strong>${escHtml(evName)}</strong> (Start: <strong>${dt}</strong>).</p>
    ${d}
    <h3 style="margin-bottom:6px;">What is MySailingio?</h3>
    <p style="margin-top:0;"><strong>MySailingio</strong> is a real-time RC sailboat racing, tactical GPS chartplotting, autonomous autopilot, and live VHF voice platform—playable right in your web browser with a simulated boat or a real connected RC sailboat.</p>
    <h3 style="margin-bottom:6px;">Step-by-Step: How to Join &amp; Enter the Race</h3>
    <ol style="padding-left:20px;margin-top:0;">
      <li><strong>Open the App:</strong> Go to <a href="${url}">${url}</a></li>
      <li><strong>Create Your Skipper Account:</strong> Open the <strong>Fleet</strong> tab &rarr; <strong>1. Skipper Account</strong> &rarr; <strong>Create Account</strong>, and register using <code>${escHtml(toEmail)}</code>.</li>
      <li><strong>Activate Your Account:</strong> Enter the <strong>6-digit verification code</strong> sent to your email.</li>
      <li><strong>Accept the Invitation:</strong> In <strong>Fleet &rarr; 4. Pending Invites &amp; Join Approvals</strong>, click <strong>Accept</strong> next to <strong>${escHtml(evName)}</strong>.</li>
      <li><strong>Enter the Event:</strong> In <strong>Fleet &rarr; 3. Active Event &amp; VHF Voice</strong>, select <strong>${escHtml(evName)}</strong> from the dropdown and click <strong>Approve &amp; Enter Event</strong>.</li>
      <li><strong>Open the Race Chart:</strong> Switch to the <strong>Waypoints</strong> tab to see your boat, the wind, and the race course.</li>
    </ol>
    <h3 style="margin-bottom:6px;">Start Sequence &amp; Release at T-05:00</h3>
    <p style="margin-top:0;">If you enter early, your boat waits safely in the <strong>Pre-Start Holding Area</strong>. Exactly <strong>5 minutes before the start (T-05:00)</strong>, all boats are released into the maneuvering area with automated starting horns (<code>5m</code>, <code>4m</code>, <code>1m</code>, <code>30s</code>, <code>10s–1s</code>, and <code>Start</code>) so you can line up for the start gun.</p>
    <h3 style="margin-bottom:6px;">How to Steer &amp; Trim Your Boat</h3>
    <ul style="padding-left:20px;margin-top:0;">
      <li><strong>Sailing Modes (<code>MANUAL</code> / <code>HEADING</code> / <code>AUTO</code>):</strong> Switch modes at the top of the screen. In <strong>AUTO</strong> mode, the autopilot steers, tacks, gybes, and rounds marks automatically!</li>
      <li><strong>On a Phone or Tablet:</strong> Use the on-screen <strong>dual-thumb touch controls</strong> at the bottom of the chart—your <strong>left thumb</strong> trims the sail (<code>IN</code> / <code>OUT</code>) and your <strong>right thumb</strong> steers the rudder (<code>PORT</code> / <code>STBD</code>) or nudges your compass heading.</li>
      <li><strong>On a Laptop or Desktop:</strong> Use your <strong>keyboard arrow keys</strong> (<code>&larr;</code> / <code>&rarr;</code> to steer rudder or adjust heading, <code>&uarr;</code> / <code>&darr;</code> to sheet the sail in or out) or click the rudder and sheet buttons at the bottom of the screen.</li>
    </ul>
    <h3 style="margin-bottom:6px;">What Else Can You Do?</h3>
    <p style="margin-top:0;">Beyond joining races, you can create your own <strong>Fleet Races</strong>, <strong>Match-Race Cups</strong>, or <strong>Sail Schools</strong>, place custom <strong>Waypoints</strong> on any water, practice against <strong>AI Sailing Bots</strong>, talk over <strong>VHF Push-To-Talk</strong>, and tune boat handling in <strong>Settings</strong>.</p>
    <p style="background:#f0f9ff;border-left:4px solid #0284c7;padding:10px 12px;border-radius:4px;">
      <strong>Need Help Anytime?</strong> Click the <strong><code>? Help</code></strong> button in the top-right corner of the app for the complete illustrated guide.
    </p>
  </div>`;
  await postMail(`${inviter} invited you to "${evName}" on MySailingio`, toEmail, html, `[DEV MAIL] Referral to <${toEmail}> -> ${url}`);
}

export async function sendRegisteredInviteEmail(toEmail: string, alias: string, inviter: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }, inviterEmail?: string): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${escHtml(evDesc)}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>Ahoy ${escHtml(alias)},</h2><p><strong>${escHtml(inviter)}</strong>${inviterEmail ? ` (${escHtml(inviterEmail)})` : ''} invited you to <strong>${escHtml(evName)}</strong>.</p>${d}<p><strong>Start:</strong> ${dt}</p><p>Open <a href="${url}">Fleet Hub &rarr; 4. Pending Invites</a> to accept or decline.</p></div>`;
  await postMail(`Event Invitation: ${evName}`, toEmail, html, `[DEV MAIL] Invite to <${toEmail}> for "${evName}"`);
}

export async function sendJoinRequestOwnerEmail(ownerEmail: string, ownerAlias: string, reqAlias: string, reqUser: string, evName: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }, reqEmail?: string): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>New Join Request</h2><p>Hello <strong>${escHtml(ownerAlias)}</strong>, skipper <strong>${escHtml(reqAlias)}</strong> (@${escHtml(reqUser)}${reqEmail ? `, ${escHtml(reqEmail)}` : ''}) requested to join <strong>${escHtml(evName)}</strong>.</p><p><strong>Event Start:</strong> ${dt}</p><p>Review in <a href="${url}">Fleet Hub &rarr; 4. Pending Invites</a>.</p></div>`;
  await postMail(`Join Request for "${evName}" (${dt}) from ${reqAlias}`, ownerEmail, html, `[DEV MAIL] Join Request from ${reqAlias} to <${ownerEmail}> for "${evName}" (${dt})`);
}

export async function sendEventReminderEmail(toEmail: string, alias: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${escHtml(evDesc)}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>1-Hour Race Reminder</h2><p>Ahoy <strong>${escHtml(alias)}</strong>, <strong>${escHtml(evName)}</strong> starts in 1 hour (${escHtml(dt)}).</p>${d}<p><a href="${url}">Open Fleet Hub</a> to connect telemetry &amp; VHF.</p></div>`;
  await postMail(`Reminder: "${evName}" starts in 1 hour!`, toEmail, html, `[DEV MAIL] 1h Reminder to <${toEmail}> for "${evName}"`);
}

export async function sendEventUpdatedEmail(toEmail: string, alias: string, editorAlias: string, evName: string, evDesc: string, startIso: string, locationText: string, changes: string[], url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${escHtml(evDesc)}</p>` : '';
  const diffHtml = changes.length
    ? `<h3>What Changed</h3><ul style="background:#fffbeb;border-left:4px solid #f59e0b;padding:10px 10px 10px 26px;border-radius:4px;">${changes.map(c => `<li>${escHtml(c)}</li>`).join('')}</ul>`
    : '';
  const diffText = changes.length ? ` | Changes: ${changes.join('; ')}` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>Event Updated: ${escHtml(evName)}</h2><p>Ahoy <strong>${escHtml(alias)}</strong>, <strong>${escHtml(editorAlias)}</strong> updated <strong>${escHtml(evName)}</strong>.</p>${diffHtml}${d}<p><strong>Start Time:</strong> ${dt}<br/><strong>Venue / Mode:</strong> ${escHtml(locationText)}</p><p><a href="${url}">Open Fleet Hub</a> to view the updated event.</p></div>`;
  await postMail(`Event Updated: ${evName}`, toEmail, html, `[DEV MAIL] Event Updated to <${toEmail}> for "${evName}" by ${editorAlias}${diffText}`);
}

export async function sendBugReportEmails(opts: {
  submitterEmail: string;
  submitterUsername: string;
  adminEmail: string;
  issueNumber: number | null;
  issueUrl: string | null;
  title: string;
  description: string;
  stepsToReproduce: string;
  reportDate: string;
  browserInfo: string;
  wsStatus: string;
}): Promise<void> {
  const esc = (v: unknown) =>
    String(v ?? "").replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c)
    );
  const issueRef = opts.issueNumber ? `#${opts.issueNumber}` : "(pending / local)";
  const linkHtml = opts.issueUrl
    ? `<p><a href="${esc(opts.issueUrl)}" style="color:#0284c7;">View GitHub Issue ${esc(issueRef)}</a></p>`
    : "";
  const bodyHtml = (heading: string) => `
    <div style="font-family:system-ui,sans-serif;max-width:600px;margin:0 auto;border:1px solid #cbd5e1;border-radius:10px;overflow:hidden;">
      <img src="cid:endeavour-banner" alt="MySailingio" style="width:100%;height:auto;display:block;" />
      <div style="padding:18px;color:#0f172a;">
        <h2 style="margin:0 0 10px;">${esc(heading)}</h2>
        <p><strong>Issue:</strong> ${esc(issueRef)} — ${esc(opts.title)}</p>
        <p><strong>Submitted by:</strong> ${esc(opts.submitterUsername)} (${esc(opts.submitterEmail)})</p>
        <p><strong>Date (UTC):</strong> ${esc(opts.reportDate)}</p>
        <p><strong>Browser:</strong> ${esc(opts.browserInfo)}</p>
        <p><strong>WebSocket Status:</strong> ${esc(opts.wsStatus)}</p>
        <p><strong>Description:</strong><br/>${esc(opts.description).replace(/\n/g, "<br/>")}</p>
        <p><strong>How to reproduce:</strong><br/>${esc(opts.stepsToReproduce).replace(/\n/g, "<br/>")}</p>
        ${linkHtml}
      </div>
    </div>`;

  const mailFnMatch = src.match(/async function (sendMail|deliverEmail|sendHtmlMail)s*(/);
  const logLine = `[DEV MAIL] Bug Report ${issueRef} from ${opts.submitterUsername} <${opts.submitterEmail}> | Admin <${opts.adminEmail}> | Title: ${opts.title}\n`;
  if (opts.submitterEmail.endsWith("@test.local") || !process.env.SMTP_HOST) {
    fs.appendFileSync("/tmp/test-mails.log", logLine);
    return;
  }
  const nodemailer = await import("nodemailer");
  const transporter = nodemailer.default.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT || 587),
    secure: Number(process.env.SMTP_PORT || 587) === 465,
    auth: process.env.SMTP_USER
      ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS || "" }
      : undefined,
  });
  const from = process.env.SMTP_FROM || process.env.SMTP_USER || "noreply@sailingrace.io";
  const attachments = fs.existsSync("/app/public/endeavour-lobby.jpg")
    ? [{ filename: "endeavour-lobby.jpg", path: "/app/public/endeavour-lobby.jpg", cid: "endeavour-banner" }]
    : [];

  await transporter.sendMail({
    from,
    to: opts.submitterEmail,
    subject: `MySailingio Bug Report Received ${issueRef}: ${opts.title}`,
    html: bodyHtml("Bug Report Confirmation"),
    attachments,
  });

  if (opts.adminEmail) {
    await transporter.sendMail({
      from,
      to: opts.adminEmail,
      subject: `[New Bug Report ${issueRef}] ${opts.title}`,
      html: bodyHtml("New Bug Report Submitted"),
      attachments,
    });
  }
}
