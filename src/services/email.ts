import { logger } from '../helpers/index.ts'

export interface BookingEmailParams {
  toEmail: string
  toName: string
  requesterName: string
  productName: string
  sku: string
  partMrpInr: number
  urgencyBountyInr: number
  totalEscrowInr: number
  bookedAt: string
  deliveryEta: string
}

/**
 * Sends a booking notification email to the seller org owner via Brevo's transactional API.
 * Gracefully skips if BREVO_API_KEY is not configured.
 */
export async function sendBookingEmailToOwner(params: BookingEmailParams): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY
  const senderEmail = process.env.BREVO_SENDER_EMAIL || 'noreply@uptimerelay.in'
  const senderName = process.env.BREVO_SENDER_NAME || 'UptimeRelay MIDC'

  if (!apiKey) {
    logger.debug(
      { toEmail: params.toEmail, sku: params.sku },
      'Brevo email skipped (no BREVO_API_KEY)'
    )
    return
  }

  const subject = `[UptimeRelay] ${params.requesterName} booked your ${params.productName} (${params.sku})`
  const htmlContent = `
    <h2>New Emergency Part Booking</h2>
    <p><strong>${params.requesterName}</strong> has booked your <strong>${params.productName}</strong> (<code>${params.sku}</code>).</p>
    <ul>
      <li><strong>Part Price (MRP):</strong> ₹${params.partMrpInr}</li>
      <li><strong>15% Urgency Bounty (Your Profit):</strong> ₹${params.urgencyBountyInr}</li>
      <li><strong>Total Escrow Locked:</strong> ₹${params.totalEscrowInr}</li>
      <li><strong>Booked At:</strong> ${params.bookedAt}</li>
      <li><strong>Delivery Needed In:</strong> ${params.deliveryEta}</li>
    </ul>
  `

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: params.toEmail, name: params.toName }],
        subject,
        htmlContent,
      }),
    })

    if (!res.ok) {
      const errText = await res.text()
      logger.warn({ status: res.status, errText }, 'Brevo email send failed')
    }
  } catch (err) {
    logger.warn({ err }, 'Brevo email request errored')
  }
}

async function sendBrevoHtmlEmail(params: {
  toEmail: string
  toName: string
  subject: string
  htmlContent: string
}): Promise<void> {
  const apiKey = process.env.BREVO_API_KEY
  const senderEmail = process.env.BREVO_SENDER_EMAIL || 'noreply@uptimerelay.in'
  const senderName = process.env.BREVO_SENDER_NAME || 'UptimeRelay MIDC'

  if (!apiKey) {
    logger.debug(
      { toEmail: params.toEmail, subject: params.subject },
      'Brevo email skipped (no BREVO_API_KEY)'
    )
    return
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        sender: { name: senderName, email: senderEmail },
        to: [{ email: params.toEmail, name: params.toName }],
        subject: params.subject,
        htmlContent: params.htmlContent,
      }),
    })

    if (!res.ok) {
      const errText = await res.text()
      logger.warn({ status: res.status, errText }, 'Brevo email send failed')
    }
  } catch (err) {
    logger.warn({ err }, 'Brevo email request errored')
  }
}

export async function triggerExotelAlertCall(params: {
  toPhone: string
  script: string
}): Promise<void> {
  const sid = process.env.EXOTEL_SID || process.env.EXOTEL_ACCOUNT_SID
  const apiKey = process.env.EXOTEL_API_KEY
  const apiToken = process.env.EXOTEL_API_TOKEN
  const callerId = process.env.EXOTEL_CALLER_ID
  const subdomain = process.env.EXOTEL_SUBDOMAIN || 'api.exotel.com'
  const flowUrl = process.env.EXOTEL_FLOW_URL

  if (!sid || !apiKey || !apiToken || !callerId || !flowUrl) {
    logger.debug(
      { toPhone: params.toPhone, hasSid: Boolean(sid), hasFlowUrl: Boolean(flowUrl) },
      'Exotel voice alert skipped (credentials missing)'
    )
    return
  }

  try {
    const auth = Buffer.from(`${apiKey}:${apiToken}`).toString('base64')
    const body = new URLSearchParams({
      From: params.toPhone,
      CallerId: callerId,
      CallType: 'trans',
      Url: flowUrl,
      CustomField: params.script,
    })
    const res = await fetch(`https://${subdomain}/v1/Accounts/${sid}/Calls/connect.json`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${auth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
    })
    if (!res.ok) {
      const errText = await res.text()
      logger.warn({ status: res.status, errText }, 'Exotel voice alert failed')
    }
  } catch (err) {
    logger.warn({ err }, 'Exotel voice alert errored')
  }
}

export async function sendEscrowRevertedEmail(params: {
  toEmail: string
  toName: string
  sku: string
  reason: string
  trustPenalty: number
  razorpayRefundId: string | null
  revertMode: string
  misrepresentationPenaltyInr?: number
  usedListingSuspended?: boolean
  damageClaim?: { claimId: string; status: string; claimedAmountInr: number } | null
  backupUnitName?: string | null
}): Promise<void> {
  const subject = `[ESCROW REVERTED] Unsafe Part Rejected — ${params.sku} | UptimeRelay`
  const extraRows = [
    params.misrepresentationPenaltyInr
      ? `<li><strong>Misrepresentation Clawback:</strong> ₹${params.misrepresentationPenaltyInr.toLocaleString('en-IN')}</li>`
      : '',
    params.usedListingSuspended
      ? `<li><strong>Used-Stock Listing Status:</strong> SUSPENDED</li>`
      : '',
    params.damageClaim
      ? `<li><strong>Damage Claim Packet:</strong> ${params.damageClaim.claimId} (${params.damageClaim.status}) — ₹${params.damageClaim.claimedAmountInr.toLocaleString('en-IN')}</li>`
      : '',
  ]
    .filter(Boolean)
    .join('\n      ')
  const htmlContent = `
    <h2>Escrow Payment Reverted — Unsafe Part Alert</h2>
    <p>The used part for <strong><code>${params.sku}</code></strong> failed pre-install safety inspection or 24-hour burn-in.</p>
    <ul>
      <li><strong>Reason:</strong> ${params.reason}</li>
      <li><strong>Trust Penalty Applied:</strong> ${params.trustPenalty}</li>
      <li><strong>Escrow Revert Mode:</strong> ${params.revertMode}</li>
      <li><strong>Razorpay Refund ID:</strong> ${params.razorpayRefundId ?? 'N/A (Auth Voided)'}</li>
      ${extraRows}
      <li><strong>Backup Supplier Escalated:</strong> ${params.backupUnitName ?? 'None'}</li>
    </ul>
    <p>Please hold dispatch or arrange immediate return via the MIDC gate desk.</p>
  `
  await sendBrevoHtmlEmail({
    toEmail: params.toEmail,
    toName: params.toName,
    subject,
    htmlContent,
  })
}

export async function sendProvenanceCertificateEmail(params: {
  toEmail: string
  toName: string
  sku: string
  provenanceCertId: string
  provenanceHash: string
  verdict: string
  visualScore: number
  liabilitySignedBy: string
  inspectedAt: string
  maxLoadPercent: number
  checkTempEveryHrs: number
  mandatorySwapOutHrs: number
  expectedDamageInr: number
  downtimeSavedInr: number
}): Promise<void> {
  const subject = `[PROVENANCE CERT ${params.provenanceCertId}] 48h Limp-Mode Bridge Cleared — ${params.sku} | UptimeRelay`
  const htmlContent = `
    <h2>Digital Provenance &amp; 48h Limp-Mode Certificate</h2>
    <p>Used part <strong><code>${params.sku}</code></strong> passed the Pre-Install Quarantine Gate and is cleared for derated bridge operation.</p>
    <ul>
      <li><strong>Certificate ID:</strong> ${params.provenanceCertId}</li>
      <li><strong>SHA-256 Fingerprint:</strong> <code>${params.provenanceHash}</code></li>
      <li><strong>Verdict:</strong> ${params.verdict} (Visual Score: ${params.visualScore}/100)</li>
      <li><strong>Liability Signed By:</strong> ${params.liabilitySignedBy}</li>
      <li><strong>Inspected At:</strong> ${params.inspectedAt}</li>
      <li><strong>Derating Limits:</strong> Max ${params.maxLoadPercent}% load/RPM · Check temp every ${params.checkTempEveryHrs}h · Mandatory OEM swap-out in ${params.mandatorySwapOutHrs}h</li>
      <li><strong>Blast-Radius Math:</strong> Expected damage ₹${params.expectedDamageInr.toLocaleString('en-IN')} vs. Downtime saved ₹${params.downtimeSavedInr.toLocaleString('en-IN')}</li>
    </ul>
  `
  await sendBrevoHtmlEmail({
    toEmail: params.toEmail,
    toName: params.toName,
    subject,
    htmlContent,
  })
}

export async function sendOrderCancelledBuyerEmail(params: {
  toEmail: string
  toName: string
  swapId: string
  sku: string
  amountInr: number
  razorpayRefundId: string | null
  revertMode: string
  reason: string
}): Promise<void> {
  const subject = `[ORDER CANCELLED] Refund Initiated — ${params.sku} | UptimeRelay`
  const htmlContent = `
    <h2>Order Cancelled — Refund Initiated</h2>
    <p>Your order <code>${params.swapId}</code> for <strong><code>${params.sku}</code></strong> has been cancelled.</p>
    <ul>
      <li><strong>Reason:</strong> ${params.reason}</li>
      <li><strong>Refund Amount:</strong> ₹${params.amountInr.toLocaleString('en-IN')}</li>
      <li><strong>Refund Mode:</strong> ${params.revertMode}</li>
      <li><strong>Razorpay Refund ID:</strong> ${params.razorpayRefundId ?? 'N/A (Auth Hold Voided)'}</li>
    </ul>
    <p>The funds will reflect back in your original payment method shortly.</p>
  `
  await sendBrevoHtmlEmail({
    toEmail: params.toEmail,
    toName: params.toName,
    subject,
    htmlContent,
  })
}

export async function sendOrderCancelledSellerEmail(params: {
  toEmail: string
  toName: string
  swapId: string
  sku: string
  amountInr: number
  razorpayRefundId: string | null
  revertMode: string
  reason: string
}): Promise<void> {
  const subject = `[ORDER CANCELLED BY BUYER] Escrow Voided — ${params.sku} | UptimeRelay`
  const htmlContent = `
    <h2>Order Cancelled / Returned by Buyer</h2>
    <p>Order <code>${params.swapId}</code> for <strong><code>${params.sku}</code></strong> was cancelled or returned by the buyer.</p>
    <ul>
      <li><strong>Reason:</strong> ${params.reason}</li>
      <li><strong>Escrow Amount Reverted:</strong> ₹${params.amountInr.toLocaleString('en-IN')}</li>
      <li><strong>Revert Mode:</strong> ${params.revertMode}</li>
      <li><strong>Razorpay Refund ID:</strong> ${params.razorpayRefundId ?? 'N/A (Auth Hold Voided)'}</li>
    </ul>
    <p>Please hold dispatch or accept return of the part at your MIDC gate.</p>
  `
  await sendBrevoHtmlEmail({
    toEmail: params.toEmail,
    toName: params.toName,
    subject,
    htmlContent,
  })
}
