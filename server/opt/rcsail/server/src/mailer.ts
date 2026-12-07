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
