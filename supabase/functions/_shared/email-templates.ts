/**
 * SARVAM 2027 — Reusable Branded Transactional Email Templates (Phase 14)
 * Government Polytechnic College, Ezhukone
 *
 * - Burgundy (#8D2948 / #651D34) and Porcelain/White (#FCF8F5 / #FFFFFF) palette.
 * - Mobile-friendly table layout compatible with Gmail, Outlook, and mobile mail apps.
 * - Escapes 100% of dynamic content (`escapeHtml`); zero scripts or unsafe HTML.
 * - Links strictly to authenticated portal pages (never attaches private certificate PDFs
 *   or exposes long-lived signed download URLs).
 */

import { escapeHtml } from './brevo.ts';

export interface RenderedFestivalEmail {
  subject: string;
  textContent: string;
  htmlContent: string;
}

const DEFAULT_BASE_URL = 'https://sarvam2027.vercel.app';

function safeBaseUrl(raw?: string): string {
  const clean = String(raw || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\//i.test(clean)) return clean;
  return DEFAULT_BASE_URL;
}

export function interpolateSafeTemplate(template: string, vars: Record<string, string>): string {
  return String(template || '').replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_m, key) => {
    const val = vars[key];
    return val !== undefined && val !== null ? String(val) : '';
  });
}

function buildBrandedHtmlEnvelope(params: {
  eyebrow: string;
  heading: string;
  bodyParagraphs: string[];
  ctaLabel: string;
  ctaUrl: string;
  footerNote: string;
}): string {
  const parasHtml = params.bodyParagraphs
    .map(
      (p) =>
        `<p style="margin:0 0 14px;font-family:Poppins,Arial,sans-serif;font-size:15px;line-height:1.65;color:#291F25;">${escapeHtml(p)}</p>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"></head>
<body style="margin:0;padding:0;background-color:#FCF8F5;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#FCF8F5;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background-color:#FFFFFF;border-radius:18px;overflow:hidden;border:1px solid #F0E4E5;">
          <tr>
            <td style="background-color:#8D2948;padding:26px 28px;text-align:left;">
              <p style="margin:0 0 6px;font-family:Poppins,Arial,sans-serif;font-size:11px;letter-spacing:1.4px;text-transform:uppercase;color:#F0E4E5;">Government Polytechnic College, Ezhukone</p>
              <h1 style="margin:0;font-family:Georgia,'Times New Roman',serif;font-size:26px;font-weight:700;color:#FFFFFF;">SARVAM 2027</h1>
              <p style="margin:6px 0 0;font-family:Poppins,Arial,sans-serif;font-size:12px;color:#F0E4E5;">${escapeHtml(params.eyebrow)}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:28px;">
              <h2 style="margin:0 0 16px;font-family:Georgia,'Times New Roman',serif;font-size:21px;color:#651D34;">${escapeHtml(params.heading)}</h2>
              ${parasHtml}
              <table role="presentation" cellspacing="0" cellpadding="0" style="margin:22px 0 10px;">
                <tr>
                  <td style="background-color:#8D2948;border-radius:999px;">
                    <a href="${escapeHtml(params.ctaUrl)}" style="display:inline-block;padding:12px 24px;font-family:Poppins,Arial,sans-serif;font-size:14px;font-weight:600;color:#FFFFFF;text-decoration:none;">${escapeHtml(params.ctaLabel)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="background-color:#FCF8F5;padding:18px 28px;border-top:1px solid #F0E4E5;">
              <p style="margin:0;font-family:Poppins,Arial,sans-serif;font-size:12px;line-height:1.5;color:#651D34;">${escapeHtml(params.footerNote)}</p>
              <p style="margin:6px 0 0;font-family:Poppins,Arial,sans-serif;font-size:11px;color:#6B5B63;">SARVAM 2027 — GPC Ezhukone • Official Automated Festival Notification (Do not reply with passwords or OTPs)</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderFestivalEmail(
  category: string,
  variables: Record<string, unknown>,
  customTemplate?: { subject_template?: string; body_text_template?: string } | null,
  appBaseUrl?: string
): RenderedFestivalEmail {
  const baseUrl = safeBaseUrl(appBaseUrl);
  const vars: Record<string, string> = {};
  for (const [k, v] of Object.entries(variables || {})) {
    if (!/password|otp|token|secret|key/i.test(k)) {
      vars[k] = String(v ?? '').slice(0, 200);
    }
  }
  const studentName = vars.student_name || 'Student';
  const programmeName = vars.programme_name || 'SARVAM 2027 Programme';
  const positionLabel = vars.position_label || 'Official Placement';
  const certType = vars.certificate_type || 'Official';

  let subject = `SARVAM 2027 — Official Festival Notification`;
  let eyebrow = 'Arts Festival Update';
  let heading = 'SARVAM 2027 Notification';
  let ctaLabel = 'Open Student Portal';
  let ctaUrl = `${baseUrl}/student/dashboard.html`;
  let paragraphs: string[] = [];
  let footerNote = 'This message reflects verified official festival records from Government Polytechnic College, Ezhukone.';

  if (category === 'results_publication') {
    subject = `SARVAM 2027 Official Result Published — ${programmeName}`;
    eyebrow = 'Official Competition Result';
    heading = `Congratulations, ${studentName}!`;
    ctaLabel = 'View My Scores & Official Results';
    ctaUrl = `${baseUrl}/student/scores.html`;
    paragraphs = [
      `Dear ${studentName},`,
      `Official faculty-approved results have been published for ${programmeName}.`,
      `Recorded Official Position: ${positionLabel}.`,
      'Sign in to your authenticated SARVAM 2027 student portal to view your verified personal points and department standings.',
    ];
  } else if (category === 'certificate_publication') {
    subject = `SARVAM 2027 Certificate Ready — ${programmeName}`;
    eyebrow = 'Official Digital Certificate';
    heading = 'Your Official Certificate Is Available';
    ctaLabel = 'Open My Certificates';
    ctaUrl = `${baseUrl}/student/certificates.html`;
    paragraphs = [
      `Dear ${studentName},`,
      `Your official ${certType} certificate for ${programmeName} has been approved and published by faculty.`,
      'For student privacy, certificates are never attached to emails. Sign in to the SARVAM 2027 student portal to preview and download your official PDF.',
    ];
    footerNote = 'Protected student portal login is required to access your private certificate PDF.';
  } else if (category === 'registration_confirmation') {
    subject = `SARVAM 2027 Registration Update — ${programmeName}`;
    eyebrow = 'Programme Registration';
    heading = 'Programme Registration Status';
    ctaLabel = 'View My Participation';
    ctaUrl = `${baseUrl}/student/participation.html`;
    paragraphs = [
      `Dear ${studentName},`,
      `Your registration status for ${programmeName} has been updated${vars.registration_status ? ` to: ${vars.registration_status}` : ''}.`,
      'Visit My Participation in your student portal to verify team members, venue, and schedule details.',
    ];
  } else if (category === 'schedule_update' || category === 'programme_cancellation') {
    subject =
      category === 'programme_cancellation'
        ? `SARVAM 2027 Programme Cancelled — ${programmeName}`
        : `SARVAM 2027 Schedule Update — ${programmeName}`;
    eyebrow = 'Festival Schedule Alert';
    heading = category === 'programme_cancellation' ? 'Programme Cancellation Notice' : 'Updated Competition Schedule';
    ctaLabel = 'View My Schedule';
    ctaUrl = `${baseUrl}/student/schedule.html`;
    paragraphs = [
      `Dear ${studentName},`,
      `An official schedule update was published for ${programmeName}${vars.venue ? ` (Venue: ${vars.venue})` : ''}.`,
      'Check My Schedule in your student portal for the latest verified IST timing and venue.',
    ];
  } else {
    subject = `SARVAM 2027 — Official Announcement`;
    eyebrow = 'Official Circular';
    heading = vars.announcement_title || 'Official Festival Announcement';
    ctaLabel = 'Read Announcements';
    ctaUrl = `${baseUrl}/announcements.html`;
    paragraphs = [
      `Dear ${studentName},`,
      vars.announcement_summary || 'A new official SARVAM 2027 announcement has been published.',
    ];
  }

  if (customTemplate?.subject_template) {
    const customSubj = interpolateSafeTemplate(customTemplate.subject_template, vars).trim();
    if (customSubj) subject = customSubj.slice(0, 180);
  }
  if (customTemplate?.body_text_template) {
    const customBody = interpolateSafeTemplate(customTemplate.body_text_template, vars).trim();
    if (customBody) {
      paragraphs = customBody.split(/\n+/).map((p) => p.trim()).filter(Boolean);
    }
  }

  const textContent = `${heading}\n\n${paragraphs.join('\n\n')}\n\n${ctaLabel}: ${ctaUrl}\n\n${footerNote}`;
  const htmlContent = buildBrandedHtmlEnvelope({
    eyebrow,
    heading,
    bodyParagraphs: paragraphs,
    ctaLabel,
    ctaUrl,
    footerNote,
  });

  return { subject, textContent, htmlContent };
}
