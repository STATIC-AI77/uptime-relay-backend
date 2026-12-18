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
