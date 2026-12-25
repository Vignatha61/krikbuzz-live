export type EmailOtpPurpose = 'signup_verify' | 'password_reset';

export type EmailDeliveryErrorCode =
  | 'ok'
  | 'unconfigured'
  | 'missing_from'
  | 'invalid_from'
  | 'invalid_key'
  | 'sender_not_verified'
  | 'recipient_restricted'
  | 'rate_limited'
  | 'network_error'
  | 'provider_error';

export interface EmailSendRequest {
  to: string;
  subject: string;
  text: string;
  html: string;
  purpose: EmailOtpPurpose;
  otp: string;
}

export interface EmailSendResult {
  delivered: boolean;
  configured: boolean;
  provider: 'resend' | 'brevo' | 'test' | 'none';
  code?: EmailDeliveryErrorCode;
  httpStatus?: number;
  messageId?: string;
  error?: string;
}

type CustomEmailSender = (req: EmailSendRequest) => Promise<EmailSendResult>;

let testSenderOverride: CustomEmailSender | null = null;

export function setEmailSenderForTests(sender: CustomEmailSender | null): void {
  testSenderOverride = sender;
}

export function isValidFromAddress(rawFrom: string): boolean {
  const trimmed = rawFrom.trim();
  if (!trimmed || trimmed.length > 200) return false;
  return /^([^<>]{1,100}\s*<[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+>|[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+)$/.test(
    trimmed,
  );
}

export function sanitizeProviderError(raw: string, secretsToRedact: string[] = []): string {
  let cleaned = raw
    .replace(/re_[A-Za-z0-9_-]{8,}/g, '[redacted-key]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
    .replace(/xkeysib-[A-Za-z0-9_-]{8,}/g, '[redacted-key]');
  for (const secret of secretsToRedact) {
    if (secret && secret.length >= 4) {
      cleaned = cleaned.split(secret).join('[redacted]');
    }
  }
  return cleaned.trim().slice(0, 280);
}

function classifyResendError(
  status: number,
  name: string,
  message: string,
): { code: EmailDeliveryErrorCode; userMessage: string } {
  const lower = `${name} ${message}`.toLowerCase();

  if (
    status === 401 ||
    (status === 403 && (lower.includes('api key') || lower.includes('invalid') || lower.includes('unauthorized')))
  ) {
    return {
      code: 'invalid_key',
      userMessage: 'Email delivery failed: the Resend API key was rejected. Check RESEND_API_KEY.',
    };
  }

  if (
    lower.includes('only send testing emails') ||
    lower.includes('your own email address') ||
    lower.includes('testing emails to')
  ) {
    return {
      code: 'recipient_restricted',
      userMessage:
        'Resend restricted this recipient because EMAIL_FROM is using a testing sender (onboarding@resend.dev). Verify a custom domain in Resend to email other recipients, or test with your Resend account email.',
    };
  }

  if (
    lower.includes('domain is not verified') ||
    lower.includes('not verified') ||
    (lower.includes('domain') && (status === 403 || status === 422))
  ) {
    return {
      code: 'sender_not_verified',
      userMessage:
        'Email delivery failed: the sender domain in EMAIL_FROM is not verified in Resend.',
    };
  }

  if (status === 422 && lower.includes('from')) {
    return {
      code: 'invalid_from',
      userMessage:
        'Email delivery failed: EMAIL_FROM format is invalid. Use e.g. "Krikbuzz Live <onboarding@resend.dev>" or a verified sender address.',
    };
  }

  if (status === 429) {
    return {
      code: 'rate_limited',
      userMessage: 'Email delivery is temporarily rate-limited by Resend. Please try again shortly.',
    };
  }

  const safeDetail = message ? `: ${message}` : '';
  return {
    code: 'provider_error',
    userMessage: `Email delivery failed (HTTP ${status})${safeDetail}`,
  };
}

export function getEmailProviderConfig(): {
  configured: boolean;
  provider: 'resend' | 'brevo' | 'test' | 'none';
  from: string;
} {
  if (testSenderOverride) {
    return { configured: true, provider: 'test', from: 'test@krikbuzz.local' };
  }
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const from = process.env.EMAIL_FROM?.trim() || '';
  if (resendKey && from) {
    return { configured: true, provider: 'resend', from };
  }
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  if (!resendKey && brevoKey && from) {
    return { configured: true, provider: 'brevo', from };
  }
  return { configured: false, provider: 'none', from };
}

function parseFromAddress(rawFrom: string): { name: string; email: string } {
  const match = /^(.+?)\s*<([^>]+)>$/.exec(rawFrom.trim());
  if (match) {
    return { name: match[1]!.trim(), email: match[2]!.trim() };
  }
  return { name: 'Krikbuzz Live', email: rawFrom.trim() };
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export async function sendOtpEmail(params: {
  to: string;
  purpose: EmailOtpPurpose;
  otp: string;
  expiresMinutes: number;
}): Promise<EmailSendResult> {
  const isSignup = params.purpose === 'signup_verify';
  const subject = isSignup
    ? 'Verify your Krikbuzz Live email'
    : 'Reset your Krikbuzz Live password';
  const heading = isSignup ? 'Verify your email address' : 'Password reset code';
  const intro = isSignup
    ? 'Enter this 6-digit verification code to activate your Krikbuzz Live fan account.'
    : 'Enter this 6-digit code to verify your identity and reset your Krikbuzz Live password.';

  const text = `${heading}\n\n${intro}\n\nCode: ${params.otp}\n\nThis code expires in ${params.expiresMinutes} minutes. If you did not request this, you can safely ignore this email.`;
  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:480px;margin:0 auto;padding:24px;background:#f8fafc;color:#0f172a;border-radius:12px;">
  <h2 style="margin:0 0 12px;font-size:20px;color:#0c1628;">${escapeHtml(heading)}</h2>
  <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#334155;">${escapeHtml(intro)}</p>
  <div style="margin:0 0 16px;padding:14px 20px;background:#0c1628;color:#ffffff;font-family:monospace;font-size:28px;font-weight:700;letter-spacing:8px;text-align:center;border-radius:8px;">${escapeHtml(params.otp)}</div>
  <p style="margin:0;font-size:12px;color:#64748b;">Expires in ${params.expiresMinutes} minutes. Do not share this code with anyone.</p>
</div>`;

  const req: EmailSendRequest = {
    to: params.to,
    subject,
    text,
    html,
    purpose: params.purpose,
    otp: params.otp,
  };

  if (testSenderOverride) {
    return testSenderOverride(req);
  }

  const resendKey = process.env.RESEND_API_KEY?.trim();
  const brevoKey = process.env.BREVO_API_KEY?.trim();
  const rawFrom = process.env.EMAIL_FROM?.trim() || '';

  if (resendKey && !rawFrom) {
    console.error('[email] Resend delivery skipped: EMAIL_FROM is missing.');
    return {
      delivered: false,
      configured: false,
      provider: 'none',
      code: 'missing_from',
      error: 'EMAIL_FROM is required for Resend email delivery.',
    };
  }

  if (resendKey && rawFrom) {
    if (!isValidFromAddress(rawFrom)) {
      console.error('[email] Resend delivery skipped: EMAIL_FROM format is invalid.');
      return {
        delivered: false,
        configured: true,
        provider: 'resend',
        code: 'invalid_from',
        error:
          'EMAIL_FROM format is invalid. Use e.g. "Krikbuzz Live <onboarding@resend.dev>" or a verified sender address.',
      };
    }

    try {
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: rawFrom,
          to: [params.to],
          subject,
          text,
          html,
        }),
      });

      let body: Record<string, unknown> | null = null;
      try {
        body = (await response.json()) as Record<string, unknown>;
      } catch {
        body = null;
      }

      if (!response.ok) {
        const rawName = typeof body?.name === 'string' ? body.name : 'unknown_error';
        const rawMsg = typeof body?.message === 'string' ? body.message : '';
        const safeName = sanitizeProviderError(rawName, [resendKey, params.otp]);
        const safeMsg = sanitizeProviderError(rawMsg, [resendKey, params.otp]);
        const classified = classifyResendError(response.status, safeName, safeMsg);
        console.error(
          `[email] Resend delivery failed (purpose=${params.purpose}, status=${response.status}, code=${classified.code}, name=${safeName}): ${safeMsg || 'No error message returned.'}`,
        );
        return {
          delivered: false,
          configured: true,
          provider: 'resend',
          code: classified.code,
          httpStatus: response.status,
          error: classified.userMessage,
        };
      }

      const messageId = typeof body?.id === 'string' ? body.id : undefined;
      console.info(
        `[email] Resend accepted email (purpose=${params.purpose}, status=${response.status}, id=${messageId ?? 'unknown'}).`,
      );
      return {
        delivered: true,
        configured: true,
        provider: 'resend',
        code: 'ok',
        httpStatus: response.status,
        messageId,
      };
    } catch (err) {
      const safeErr = sanitizeProviderError(err instanceof Error ? err.message : 'Network error', [
        resendKey,
        params.otp,
      ]);
      console.error(`[email] Resend request failed (purpose=${params.purpose}): ${safeErr}`);
      return {
        delivered: false,
        configured: true,
        provider: 'resend',
        code: 'network_error',
        error: 'Unable to reach Resend email service right now.',
      };
    }
  }

  if (brevoKey && rawFrom) {
    try {
      const sender = parseFromAddress(rawFrom);
      const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': brevoKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender,
          to: [{ email: params.to }],
          subject,
          textContent: text,
          htmlContent: html,
        }),
      });
      if (!response.ok) {
        console.error(`[email] Brevo delivery failed (purpose=${params.purpose}, status=${response.status}).`);
        return {
          delivered: false,
          configured: true,
          provider: 'brevo',
          code: 'provider_error',
          httpStatus: response.status,
          error: `Email provider returned HTTP ${response.status}.`,
        };
      }
      return { delivered: true, configured: true, provider: 'brevo', code: 'ok' };
    } catch (err) {
      const safeErr = sanitizeProviderError(err instanceof Error ? err.message : 'Network error', [
        brevoKey,
        params.otp,
      ]);
      console.error(`[email] Brevo request failed (purpose=${params.purpose}): ${safeErr}`);
      return {
        delivered: false,
        configured: true,
        provider: 'brevo',
        code: 'network_error',
        error: 'Unable to reach email delivery service.',
      };
    }
  }

  // Never log OTPs or claim delivery succeeded when no email provider is configured
  console.warn(`[email] Email delivery skipped (purpose=${params.purpose}): RESEND_API_KEY and EMAIL_FROM are not configured.`);
  return {
    delivered: false,
    configured: false,
    provider: 'none',
    code: 'unconfigured',
    error: 'Email delivery service is not configured yet. Set RESEND_API_KEY and EMAIL_FROM.',
  };
}
