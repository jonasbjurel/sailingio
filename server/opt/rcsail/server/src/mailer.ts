import fs from 'fs';
export async function sendOtpEmail(toEmail: string, alias: string, otpCode: string): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const fromAddr = process.env.EMAIL_FROM_ADDRESS || 'RC Sailboat Fleet <noreply@yourdomain.se>';

  if (!apiKey || apiKey === 're_your_api_key_here') {
    console.log(`[DEV MAIL] OTP for ${alias} <${toEmail}>: ${otpCode}`);
    return;
  }

  const resp = await fetch('https://resend.com', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromAddr,
      to: [toEmail],
      subject: `Your RC Sailboat Fleet Verification Code: ${otpCode}`,
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: auto; padding: 20px;">
          <h2>Welcome aboard, ${alias}!</h2>
          <p>Enter this 6-digit code in the <strong>Fleet, Race &amp; Events</strong> tab to activate your skipper account:</p>
          <div style="font-size: 32px; font-weight: bold; letter-spacing: 6px; padding: 14px; background: #0f2744; color: #38bdf8; text-align: center; border-radius: 8px;">
            ${otpCode}
          </div>
          <p style="color: #64748b; font-size: 13px; margin-top: 16px;">This code expires in ${process.env.OTP_EXPIRY_MINUTES || 15} minutes.</p>
        </div>
      `,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Email delivery failed: ${errText}`);
  }
}

export async function sendPasswordResetEmail(
  toEmail: string,
  alias: string,
  username: string,
  resetUrl: string
): Promise<void> {
  const apiKey = process.env.RESEND_API_KEY;
  const fromAddr = process.env.EMAIL_FROM_ADDRESS || 'RC Sailboat Fleet <noreply@yourdomain.se>';

  if (!apiKey || apiKey === 're_your_api_key_here') {
    const entry = `\n=== [${new Date().toISOString()}] [DEV MAIL] Password Reset for ${alias} <${toEmail}> | Username: ${username} | Link: ${resetUrl} ===\n`;
    console.log(entry);
    try { fs.appendFileSync('/app/dev-mails.log', entry); } catch {}
    return;
  }

  const resp = await fetch('https://resend.com', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: fromAddr,
      to: [toEmail],
      subject: 'RC Sailboat Fleet — Username & Password Reset',
      html: `
        <div style="font-family: sans-serif; max-width: 480px; margin: auto; padding: 20px;">
          <h2>Skipper Account Recovery</h2>
          <p>Hello <strong>${alias}</strong>,</p>
          <p>Your registered skipper username is: <strong style="font-size: 16px;">${username}</strong></p>
          <p>Click the button below to set a new password (valid for 30 minutes, single-use):</p>
          <p style="margin: 22px 0;">
            <a href="${resetUrl}" style="background: #0284c7; color: #ffffff; padding: 12px 20px; text-decoration: none; border-radius: 8px; font-weight: bold;">
              Reset My Password
            </a>
          </p>
          <p style="color: #64748b; font-size: 12px; word-break: break-all;">Or open this link: ${resetUrl}</p>
        </div>
      `,
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(`Password reset email failed: ${errText}`);
  }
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
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM_ADDRESS || 'MySailingio <noreply@yourdomain.se>';
  if (!apiKey || apiKey === 're_your_api_key_here') {
    const plain = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const entry = `\n=== [${new Date().toISOString()}] ${devLog} ===\nTO: ${to}\nSUBJECT: ${subject}\nBODY: ${plain}\n`;
    console.log(entry);
    try { fs.appendFileSync('/app/dev-mails.log', entry); } catch {}
    return;
  }
  const r = await fetch('https://resend.com', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: [to], subject, html }),
  });
  if (!r.ok) throw new Error(`Mail failed: ${await r.text()}`);
}

export async function sendReferralInviteEmail(toEmail: string, inviter: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${evDesc}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>You're Invited to MySailingio!</h2><p><strong>${inviter}</strong> invited you to <strong>${evName}</strong> (${dt}).</p>${d}<h3>What is MySailingio?</h3><p><strong>MySailingio</strong> is a smart telemetry, autonomous autopilot, and multi-user fleet &amp; regatta platform for RC sailboats with live GPS chartplotting, regatta racing, and VHF audio.</p><h3>How to Join &amp; Respond</h3><ol><li>Open <a href="${url}">${url}</a></li><li>Go to <strong>Fleet &rarr; 1. Skipper Account &rarr; Create Account</strong> and register with <code>${toEmail}</code>.</li><li>Verify your 6-digit e-mail code.</li><li>Open <strong>4. Pending Invites &amp; Join Approvals</strong> to <strong>Accept</strong> or <strong>Decline</strong>.</li></ol></div>`;
  await postMail(`${inviter} invited you to "${evName}" on MySailingio`, toEmail, html, `[DEV MAIL] Referral to <${toEmail}> -> ${url}`);
}

export async function sendRegisteredInviteEmail(toEmail: string, alias: string, inviter: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${evDesc}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>Ahoy ${alias},</h2><p><strong>${inviter}</strong> invited you to <strong>${evName}</strong>.</p>${d}<p><strong>Start:</strong> ${dt}</p><p>Open <a href="${url}">Fleet Hub &rarr; 4. Pending Invites</a> to accept or decline.</p></div>`;
  await postMail(`Event Invitation: ${evName}`, toEmail, html, `[DEV MAIL] Invite to <${toEmail}> for "${evName}"`);
}

export async function sendJoinRequestOwnerEmail(ownerEmail: string, ownerAlias: string, reqAlias: string, reqUser: string, evName: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>New Join Request</h2><p>Hello <strong>${ownerAlias}</strong>, skipper <strong>${reqAlias}</strong> (@${reqUser}) requested to join <strong>${evName}</strong>.</p><p><strong>Event Start:</strong> ${dt}</p><p>Review in <a href="${url}">Fleet Hub &rarr; 4. Pending Invites</a>.</p></div>`;
  await postMail(`Join Request for "${evName}" (${dt}) from ${reqAlias}`, ownerEmail, html, `[DEV MAIL] Join Request from ${reqAlias} to <${ownerEmail}> for "${evName}" (${dt})`);
}

export async function sendEventReminderEmail(toEmail: string, alias: string, evName: string, evDesc: string, startIso: string, url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${evDesc}</p>` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>1-Hour Race Reminder</h2><p>Ahoy <strong>${alias}</strong>, <strong>${evName}</strong> starts in 1 hour (${dt}).</p>${d}<p><a href="${url}">Open Fleet Hub</a> to connect telemetry &amp; VHF.</p></div>`;
  await postMail(`Reminder: "${evName}" starts in 1 hour!`, toEmail, html, `[DEV MAIL] 1h Reminder to <${toEmail}> for "${evName}"`);
}

export async function sendEventUpdatedEmail(toEmail: string, alias: string, editorAlias: string, evName: string, evDesc: string, startIso: string, locationText: string, changes: string[], url: string, tzInfo?: { lat?: number | null; lon?: number | null; hometown?: string | null }): Promise<void> {
  const dt = formatEventTime(startIso, tzInfo?.lat, tzInfo?.lon, tzInfo?.hometown);
  const d = evDesc ? `<p style="background:#f1f5f9;padding:10px;border-radius:6px;">${evDesc}</p>` : '';
  const diffHtml = changes.length
    ? `<h3>What Changed</h3><ul style="background:#fffbeb;border-left:4px solid #f59e0b;padding:10px 10px 10px 26px;border-radius:4px;">${changes.map(c => `<li>${c}</li>`).join('')}</ul>`
    : '';
  const diffText = changes.length ? ` | Changes: ${changes.join('; ')}` : '';
  const html = `<div style="font-family:sans-serif;max-width:520px;margin:auto;padding:20px;"><h2>Event Updated: ${evName}</h2><p>Ahoy <strong>${alias}</strong>, <strong>${editorAlias}</strong> updated <strong>${evName}</strong>.</p>${diffHtml}${d}<p><strong>Start Time:</strong> ${dt}<br/><strong>Venue / Mode:</strong> ${locationText}</p><p><a href="${url}">Open Fleet Hub</a> to view the updated event.</p></div>`;
  await postMail(`Event Updated: ${evName}`, toEmail, html, `[DEV MAIL] Event Updated to <${toEmail}> for "${evName}" by ${editorAlias}${diffText}`);
}
