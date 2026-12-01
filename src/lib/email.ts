import { Resend } from 'resend'
import { COIN_TO_NAIRA_RATE } from '@/lib/coinPackages'
import { escapeHtml, sanitizeHttpUrl, sanitizeRelativePath } from '@/lib/security'

// Sender email - use verified domain or Resend's test domain
const SENDER_EMAIL = process.env.SENDER_EMAIL || 'Nego <onboarding@resend.dev>'
const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://negoempire.live'

if (process.env.RESEND_API_KEY && !process.env.SENDER_EMAIL) {
    console.warn('[Email] SENDER_EMAIL is not set — falling back to onboarding@resend.dev, which has low sending limits and hurts deliverability. Set SENDER_EMAIL to a verified domain address.')
}

let resendClient: Resend | null = null
function getResendClient(): Resend | null {
    if (!process.env.RESEND_API_KEY || process.env.RESEND_API_KEY === 'your_resend_api_key') {
        return null
    }
    if (!resendClient) {
        resendClient = new Resend(process.env.RESEND_API_KEY)
    }
    return resendClient
}

const styles = {
    container: `
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
    max-width: 600px;
    margin: 0 auto;
    background: linear-gradient(180deg, #0a0a0a 0%, #111111 100%);
    color: #ffffff;
  `,
    header: `
    text-align: center;
    padding: 40px 40px 20px;
    border-bottom: 1px solid rgba(255,255,255,0.05);
  `,
    logo: `
    font-size: 28px;
    font-weight: 700;
    letter-spacing: -0.5px;
  `,
    content: `
    padding: 40px;
  `,
    heading: `
    font-size: 24px;
    font-weight: 700;
    margin-bottom: 16px;
    color: #ffffff;
  `,
    text: `
    font-size: 15px;
    line-height: 1.6;
    color: rgba(255,255,255,0.7);
    margin-bottom: 24px;
  `,
    button: `
    display: inline-block;
    background: #df2531;
    color: #ffffff !important;
    padding: 14px 32px;
    text-decoration: none;
    border-radius: 12px;
    font-weight: 600;
    font-size: 15px;
  `,
    card: `
    background: rgba(255,255,255,0.03);
    border: 1px solid rgba(255,255,255,0.08);
    border-radius: 16px;
    padding: 24px;
    margin: 24px 0;
  `,
    footer: `
    text-align: center;
    padding: 32px 40px;
    border-top: 1px solid rgba(255,255,255,0.05);
  `,
    footerText: `
    font-size: 12px;
    color: rgba(255,255,255,0.4);
    margin: 0;
  `,
    highlight: `
    color: #df2531;
    font-weight: 600;
  `,
    amount: `
    font-size: 32px;
    font-weight: 700;
    color: #df2531;
    margin: 8px 0;
  `,
}

const emailWrapper = (content: string) => `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Nego</title>
</head>
<body style="margin: 0; padding: 0; background-color: #000000;">
  <div style="${styles.container}">
    <!-- Header -->
    <div style="${styles.header}">
      <div style="${styles.logo}">
        <span style="color: #ffffff;">NEGO</span><span style="color: #df2531;">.</span>
      </div>
    </div>

    <!-- Content -->
    <div style="${styles.content}">
      ${content}
    </div>

    <!-- Footer -->
    <div style="${styles.footer}">
      <p style="${styles.footerText}">
        © ${new Date().getFullYear()} Nego. All rights reserved.
      </p>
      <p style="${styles.footerText}; margin-top: 8px;">
        Excellence with discretion.
      </p>
    </div>
  </div>
</body>
</html>
`

export const emailTemplates = {
    notification: (name: string, title: string, message: string, url?: string) => {
        const safeName = escapeHtml(name || 'there')
        const safeTitle = escapeHtml(title)
        const safeMessage = escapeHtml(message)
        const safePath = sanitizeRelativePath(url, '/dashboard/notifications')
        return {
            subject: `Nego: ${title}`,
            html: emailWrapper(`
      <h1 style="${styles.heading}">${safeTitle}</h1>

      <p style="${styles.text}">
        Hi ${safeName},
      </p>

      <div style="${styles.card}">
        <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6;">
          ${safeMessage}
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}${escapeHtml(safePath)}" style="${styles.button}">
          View Notification →
        </a>
      </div>
    `),
        }
    },

    welcome: (name: string, role: string) => {
        const safeName = escapeHtml(name)
        const safeRole = escapeHtml(role)
        return {
            subject: 'Welcome to Nego! 🎉',
            html: emailWrapper(`
      <h1 style="${styles.heading}">Welcome, ${safeName}!</h1>

      <p style="${styles.text}">
        Thank you for joining Nego as a <span style="${styles.highlight}">${safeRole}</span>.
      </p>

      <div style="${styles.card}">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
          ${role === 'talent' ? 'NEXT STEPS' : 'GET STARTED'}
        </p>
        <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6;">
          ${role === 'talent'
                ? '1. Complete your profile<br>2. Add your services<br>3. Start accepting bookings'
                : '1. Browse our elite talent<br>2. Add coins to your wallet<br>3. Book your experience'}
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard" style="${styles.button}">
          Go to Dashboard →
        </a>
      </div>

      <p style="${styles.text}">
        If you have any questions, our support team is here to help.
      </p>
    `),
        }
    },

    newBooking: (talentName: string, clientName: string, bookingAmount: number, bookingId: string) => {
        const safeTalentName = escapeHtml(talentName)
        const safeClientName = escapeHtml(clientName)
        const safeBookingPath = sanitizeRelativePath(`/dashboard/bookings/${encodeURIComponent(bookingId)}`, '/dashboard/bookings')
        return {
            subject: '🔔 New Booking Request!',
            html: emailWrapper(`
      <h1 style="${styles.heading}">New Booking Request!</h1>

      <p style="${styles.text}">
        Hi ${safeTalentName}, you have a new booking request from <span style="${styles.highlight}">${safeClientName}</span>.
      </p>

      <div style="${styles.card}">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
          BOOKING AMOUNT
        </p>
        <p style="${styles.amount}">
          ${Number(bookingAmount).toLocaleString()} coins
        </p>
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0;">
          ≈ ₦${(Number(bookingAmount) * COIN_TO_NAIRA_RATE).toLocaleString()}
        </p>
      </div>

      <p style="${styles.text}">
        Please review and respond to this booking request as soon as possible.
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}${escapeHtml(safeBookingPath)}" style="${styles.button}">
          View Booking →
        </a>
      </div>
    `),
        }
    },

    bookingUpdate: (clientName: string, talentName: string, status: string, bookingId: string) => {
        const statusConfig: Record<string, { color: string; emoji: string; message: string; cta: string }> = {
            confirmed: {
                color: '#22c55e',
                emoji: '✅',
                message: 'Great news! Your booking has been accepted.',
                cta: 'View Booking Details',
            },
            cancelled: {
                color: '#ef4444',
                emoji: '❌',
                message: 'Unfortunately, your booking has been declined.',
                cta: 'Browse Other Talent',
            },
            completed: {
                color: '#3b82f6',
                emoji: '🎉',
                message: 'Your booking has been completed. We hope you had a great experience!',
                cta: 'Leave a Review',
            },
        }

        const config = statusConfig[status] || {
            color: '#999',
            emoji: '📋',
            message: 'Your booking status has been updated.',
            cta: 'View Booking',
        }
        const statusLabel = escapeHtml(status.charAt(0).toUpperCase() + status.slice(1))
        const safeClientName = escapeHtml(clientName)
        const safeTalentName = escapeHtml(talentName)
        const safeBookingPath = sanitizeRelativePath(`/dashboard/bookings/${encodeURIComponent(bookingId)}`, '/dashboard/bookings')

        return {
            subject: `${config.emoji} Booking ${status.charAt(0).toUpperCase() + status.slice(1)} - ${talentName}`,
            html: emailWrapper(`
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="font-size: 48px;">${config.emoji}</span>
        </div>

        <h1 style="${styles.heading}; text-align: center; color: ${config.color};">
          Booking ${statusLabel}
        </h1>

        <p style="${styles.text}; text-align: center;">
          Hi ${safeClientName}, ${config.message}
        </p>

        <div style="${styles.card}; text-align: center;">
          <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
            TALENT
          </p>
          <p style="color: #ffffff; font-size: 18px; font-weight: 600; margin: 0;">
            ${safeTalentName}
          </p>
        </div>

        <div style="text-align: center; margin: 32px 0;">
          <a href="${APP_URL}${escapeHtml(safeBookingPath)}" style="${styles.button}">
            ${config.cta} →
          </a>
        </div>
      `),
        }
    },

    withdrawalApproved: (talentName: string, amount: number) => {
        const safeTalentName = escapeHtml(talentName)
        const numericAmount = Number(amount)
        return {
            subject: '💰 Withdrawal Approved!',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">💰</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #22c55e;">
        Withdrawal Approved!
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeTalentName}, your withdrawal request has been approved.
      </p>

      <div style="${styles.card}; text-align: center;">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
          AMOUNT
        </p>
        <p style="${styles.amount}">
          ${numericAmount.toLocaleString()} coins
        </p>
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0;">
          ≈ ₦${(numericAmount * COIN_TO_NAIRA_RATE).toLocaleString()}
        </p>
        <p style="color: rgba(255,255,255,0.4); font-size: 11px; margin: 4px 0 0 0;">
          Processing within 24-48 hours
        </p>
      </div>

      <p style="${styles.text}; text-align: center;">
        The funds will be transferred to your registered bank account shortly.
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard/talent?tab=withdrawals" style="${styles.button}">
          View Status →
        </a>
      </div>
    `),
        }
    },

    withdrawalRejected: (talentName: string, amount: number, reason?: string) => {
        const safeTalentName = escapeHtml(talentName)
        const numericAmount = Number(amount)
        const safeReason = reason ? escapeHtml(reason) : ''
        return {
            subject: '⚠️ Withdrawal Request Update',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">⚠️</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #f59e0b;">
        Withdrawal Not Processed
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeTalentName}, unfortunately your withdrawal request for <span style="${styles.highlight}">${numericAmount.toLocaleString()} coins (₦${(numericAmount * COIN_TO_NAIRA_RATE).toLocaleString()})</span> could not be processed.
      </p>

      ${safeReason ? `
        <div style="${styles.card}">
          <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
            REASON
          </p>
          <p style="color: #ffffff; font-size: 15px; margin: 0;">
            ${safeReason}
          </p>
        </div>
      ` : ''}

      <p style="${styles.text}; text-align: center;">
        Please contact support if you have any questions.
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="mailto:support@negoempire.live" style="${styles.button}">
          Contact Support →
        </a>
      </div>
    `),
        }
    },

    reviewReceived: (talentName: string, clientName: string, rating: number, comment: string) => {
        const clampedRating = Math.max(0, Math.min(5, Math.round(Number(rating) || 0)))
        const stars = '★'.repeat(clampedRating) + '☆'.repeat(5 - clampedRating)
        const ratingColor = clampedRating >= 4 ? '#22c55e' : clampedRating >= 3 ? '#f59e0b' : '#ef4444'
        const safeTalentName = escapeHtml(talentName)
        const safeClientName = escapeHtml(clientName)
        const safeComment = escapeHtml(comment)

        return {
            subject: `⭐ New ${clampedRating}-Star Review on Nego!`,
            html: emailWrapper(`
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="font-size: 48px;">⭐</span>
        </div>

        <h1 style="${styles.heading}; text-align: center;">
          New Review Received!
        </h1>

        <p style="${styles.text}; text-align: center;">
          Hi ${safeTalentName}, <span style="${styles.highlight}">${safeClientName}</span> just left you a review.
        </p>

        <div style="${styles.card}; text-align: center;">
          <p style="font-size: 28px; margin: 0 0 8px 0; color: ${ratingColor}; letter-spacing: 4px;">
            ${stars}
          </p>
          <p style="font-size: 32px; font-weight: 700; color: ${ratingColor}; margin: 0;">
            ${clampedRating}/5
          </p>
        </div>

        ${comment && comment !== 'No comment provided' ? `
          <div style="${styles.card}">
            <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
              THEIR FEEDBACK
            </p>
            <p style="color: #ffffff; font-size: 15px; margin: 0; font-style: italic; line-height: 1.6;">
              "${safeComment}"
            </p>
          </div>
        ` : ''}

        <p style="${styles.text}; text-align: center;">
          You can respond to this review from your dashboard.
        </p>

        <div style="text-align: center; margin: 32px 0;">
          <a href="${APP_URL}/dashboard/talent" style="${styles.button}">
            View & Respond →
          </a>
        </div>
      `),
        }
    },

    adminDigest: (data: {
        totalUsers: number
        newUsersThisWeek: number
        totalBookings: number
        newBookingsThisWeek: number
        pendingVerifications: number
        pendingWithdrawals: number
        totalRevenue: number
        revenueThisWeek: number
    }) => ({
        subject: '📊 Nego Weekly Digest',
        html: emailWrapper(`
      <h1 style="${styles.heading}; text-align: center;">
        Weekly Platform Digest
      </h1>

      <p style="${styles.text}; text-align: center;">
        Here's what happened on Nego this week.
      </p>

      <div style="display: flex; gap: 16px; margin: 24px 0;">
        <div style="${styles.card}; flex: 1; text-align: center;">
          <p style="color: rgba(255,255,255,0.5); font-size: 12px; margin: 0 0 8px 0;">
            NEW USERS
          </p>
          <p style="font-size: 28px; font-weight: 700; color: #3b82f6; margin: 0;">
            +${Number(data.newUsersThisWeek)}
          </p>
          <p style="color: rgba(255,255,255,0.4); font-size: 12px; margin: 4px 0 0 0;">
            Total: ${Number(data.totalUsers)}
          </p>
        </div>
        <div style="${styles.card}; flex: 1; text-align: center;">
          <p style="color: rgba(255,255,255,0.5); font-size: 12px; margin: 0 0 8px 0;">
            NEW BOOKINGS
          </p>
          <p style="font-size: 28px; font-weight: 700; color: #a855f7; margin: 0;">
            +${Number(data.newBookingsThisWeek)}
          </p>
          <p style="color: rgba(255,255,255,0.4); font-size: 12px; margin: 4px 0 0 0;">
            Total: ${Number(data.totalBookings)}
          </p>
        </div>
      </div>

      <div style="${styles.card}; text-align: center;">
        <p style="color: rgba(255,255,255,0.5); font-size: 12px; margin: 0 0 8px 0;">
          WEEKLY REVENUE
        </p>
        <p style="${styles.amount}">
          ₦${Number(data.revenueThisWeek).toLocaleString()}
        </p>
        <p style="color: rgba(255,255,255,0.4); font-size: 12px; margin: 0;">
          All-time: ₦${Number(data.totalRevenue).toLocaleString()}
        </p>
      </div>

      ${(data.pendingVerifications > 0 || data.pendingWithdrawals > 0) ? `
        <div style="${styles.card}; background: rgba(239, 68, 68, 0.1); border-color: rgba(239, 68, 68, 0.2);">
          <p style="color: #ef4444; font-size: 13px; font-weight: 600; margin: 0 0 12px 0;">
            ⚠️ ACTION REQUIRED
          </p>
          ${data.pendingVerifications > 0 ? `
            <p style="color: rgba(255,255,255,0.7); font-size: 14px; margin: 0 0 8px 0;">
              • ${Number(data.pendingVerifications)} verification${data.pendingVerifications > 1 ? 's' : ''} pending review
            </p>
          ` : ''}
          ${data.pendingWithdrawals > 0 ? `
            <p style="color: rgba(255,255,255,0.7); font-size: 14px; margin: 0;">
              • ${Number(data.pendingWithdrawals)} withdrawal${data.pendingWithdrawals > 1 ? 's' : ''} pending approval
            </p>
          ` : ''}
        </div>
      ` : ''}

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/admin" style="${styles.button}">
          Go to Admin Panel →
        </a>
      </div>
    `),
    }),

    verifyEmail: (clientName: string, verificationUrl: string) => {
        const safeName = escapeHtml(clientName)
        const safeVerificationUrl = escapeHtml(sanitizeHttpUrl(verificationUrl) ?? APP_URL)
        return {
            subject: 'Verify Your Email - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">✉️</span>
      </div>

      <h1 style="${styles.heading}; text-align: center;">
        Verify Your Email Address
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, thank you for joining Nego! Please verify your email address to complete your registration and unlock all features.
      </p>

      <div style="${styles.card}; text-align: center;">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
          WHY VERIFY?
        </p>
        <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6;">
          • Secure your account<br>
          • Access all platform features<br>
          • Receive important updates<br>
          • Complete bookings seamlessly
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${safeVerificationUrl}" style="${styles.button}">
          Verify Email Address →
        </a>
      </div>

      <p style="${styles.text}; text-align: center; font-size: 13px; color: rgba(255,255,255,0.5);">
        If the button doesn't work, copy and paste this link into your browser:<br>
        <span style="color: #df2531; word-break: break-all;">${safeVerificationUrl}</span>
      </p>

      <p style="${styles.text}; text-align: center; font-size: 13px; color: rgba(255,255,255,0.4);">
        This link will expire in 24 hours. If you didn't create an account, please ignore this email.
      </p>
    `),
        }
    },

    emailVerified: (clientName: string) => {
        const safeName = escapeHtml(clientName)
        return {
            subject: '✅ Email Verified - Welcome to Nego!',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">✅</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #22c55e;">
        Email Verified Successfully!
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, your email has been verified. Your account is now fully activated!
      </p>

      <div style="${styles.card}; text-align: center;">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
          YOU CAN NOW
        </p>
        <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6;">
          • Browse our elite talent<br>
          • Book services<br>
          • Send gifts<br>
          • Access all features
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard" style="${styles.button}">
          Go to Dashboard →
        </a>
      </div>
    `),
        }
    },

    bookingStatus: (name: string, type: string, message: string, bookingId?: string) => {
        const config: Record<string, { color: string; emoji: string; heading: string; cta: string }> = {
            booking_accepted: { color: '#22c55e', emoji: '✅', heading: 'Booking Confirmed', cta: 'View Booking' },
            booking_rejected: { color: '#ef4444', emoji: '❌', heading: 'Booking Declined', cta: 'Browse Talent' },
            booking_completed: { color: '#3b82f6', emoji: '🎉', heading: 'Booking Completed', cta: 'Leave a Review' },
            booking_cancelled: { color: '#f59e0b', emoji: '🚫', heading: 'Booking Cancelled', cta: 'View Bookings' },
            booking_expired: { color: '#6b7280', emoji: '⏰', heading: 'Booking Expired', cta: 'View Bookings' },
        }
        const c = config[type] || { color: '#999', emoji: '📋', heading: 'Booking Update', cta: 'View Booking' }
        const safeName = escapeHtml(name)
        const safeMessage = escapeHtml(message)
        const safePath = bookingId
            ? sanitizeRelativePath(`/dashboard/bookings/${encodeURIComponent(bookingId)}`, '/dashboard/bookings')
            : '/dashboard/bookings'

        return {
            subject: `${c.emoji} ${c.heading} - Nego`,
            html: emailWrapper(`
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="font-size: 48px;">${c.emoji}</span>
        </div>

        <h1 style="${styles.heading}; text-align: center; color: ${c.color};">
          ${c.heading}
        </h1>

        <p style="${styles.text}; text-align: center;">
          Hi ${safeName}, ${safeMessage}
        </p>

        <div style="text-align: center; margin: 32px 0;">
          <a href="${APP_URL}${escapeHtml(safePath)}" style="${styles.button}">
            ${c.cta} →
          </a>
        </div>
      `),
        }
    },

    financial: (name: string, type: string, message: string, data?: Record<string, unknown>) => {
        const config: Record<string, { color: string; emoji: string; heading: string; url: string; cta: string }> = {
            purchase_success: { color: '#22c55e', emoji: '💳', heading: 'Deposit Approved', url: '/dashboard', cta: 'View Wallet' },
            purchase_failed: { color: '#ef4444', emoji: '❌', heading: 'Deposit Rejected', url: '/dashboard', cta: 'Try Again' },
            withdrawal_approved: { color: '#22c55e', emoji: '💰', heading: 'Withdrawal Approved', url: '/dashboard/talent?tab=withdrawals', cta: 'View Status' },
            withdrawal_rejected: { color: '#f59e0b', emoji: '⚠️', heading: 'Withdrawal Not Processed', url: '/dashboard/talent?tab=withdrawals', cta: 'Contact Support' },
        }
        const c = config[type] || { color: '#999', emoji: '💰', heading: 'Payment Update', url: '/dashboard', cta: 'View Wallet' }

        const amount = data?.amount ? Number(data.amount).toLocaleString() : null
        const safeName = escapeHtml(name)
        const safeMessage = escapeHtml(message)

        return {
            subject: `${c.emoji} ${c.heading} - Nego`,
            html: emailWrapper(`
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="font-size: 48px;">${c.emoji}</span>
        </div>

        <h1 style="${styles.heading}; text-align: center; color: ${c.color};">
          ${c.heading}
        </h1>

        <p style="${styles.text}; text-align: center;">
          Hi ${safeName}, ${safeMessage}
        </p>

        ${amount ? `
          <div style="${styles.card}; text-align: center;">
            <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
              AMOUNT
            </p>
            <p style="${styles.amount}">
              ${escapeHtml(amount)} coins
            </p>
          </div>
        ` : ''}

        <div style="text-align: center; margin: 32px 0;">
          <a href="${APP_URL}${c.url}" style="${styles.button}">
            ${c.cta} →
          </a>
        </div>
      `),
        }
    },

    messageReceived: (name: string, senderName: string, messageContent: string, conversationId?: string) => {
        const safeName = escapeHtml(name)
        const safeSenderName = escapeHtml(senderName)
        const safeMessageContent = escapeHtml(messageContent)
        const safeConvQuery = conversationId ? `?conversation=${encodeURIComponent(conversationId)}` : ''
        return {
            subject: `💬 New message from ${senderName} - Nego`,
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">💬</span>
      </div>

      <h1 style="${styles.heading}; text-align: center;">
        New Message
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, <span style="${styles.highlight}">${safeSenderName}</span> sent you a message.
      </p>

      <div style="${styles.card}">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
          MESSAGE
        </p>
        <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6; font-style: italic;">
          "${safeMessageContent}"
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard/messages${escapeHtml(safeConvQuery)}" style="${styles.button}">
          Reply →
        </a>
      </div>
    `),
        }
    },

    disputeFiled: (name: string, title: string, message: string, url?: string) => {
        const safeName = escapeHtml(name)
        const safeTitle = escapeHtml(title)
        const safeMessage = escapeHtml(message)
        const safePath = sanitizeRelativePath(url, '/dashboard/disputes')
        return {
            subject: '⚖️ New Dispute Filed - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">⚖️</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #f59e0b;">
        Dispute Filed
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, a dispute has been filed that involves you.
      </p>

      <div style="${styles.card}">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
          DISPUTE TITLE
        </p>
        <p style="color: #ffffff; font-size: 16px; font-weight: 600; margin: 0 0 12px 0;">
          ${safeTitle}
        </p>
        <p style="color: rgba(255,255,255,0.7); font-size: 14px; margin: 0; line-height: 1.6;">
          ${safeMessage}
        </p>
      </div>

      <p style="${styles.text}; text-align: center;">
        Please review the dispute details and respond promptly. Our team will mediate the resolution.
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}${escapeHtml(safePath)}" style="${styles.button}">
          View Dispute →
        </a>
      </div>
    `),
        }
    },

    disputeResolved: (name: string, title: string, message: string, url?: string) => {
        const safeName = escapeHtml(name)
        const safeTitle = escapeHtml(title)
        const safeMessage = escapeHtml(message)
        const safePath = sanitizeRelativePath(url, '/dashboard/disputes')
        return {
            subject: '✅ Dispute Resolved - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">✅</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #22c55e;">
        ${safeTitle}
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, a dispute involving your booking has been resolved.
      </p>

      <div style="${styles.card}">
        <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 8px 0;">
          RESOLUTION
        </p>
        <p style="color: rgba(255,255,255,0.85); font-size: 14px; margin: 0; line-height: 1.6;">
          ${safeMessage}
        </p>
      </div>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}${escapeHtml(safePath)}" style="${styles.button}">
          View Dispute →
        </a>
      </div>
    `),
        }
    },

    gift: (name: string, type: string, message: string) => {
        const isSent = type === 'gift_sent'
        const safeName = escapeHtml(name)
        const safeMessage = escapeHtml(message)
        return {
            subject: isSent ? '🎁 Gift Sent - Nego' : '🎁 You Received a Gift! - Nego',
            html: emailWrapper(`
        <div style="text-align: center; margin-bottom: 24px;">
          <span style="font-size: 48px;">🎁</span>
        </div>

        <h1 style="${styles.heading}; text-align: center; color: ${isSent ? '#3b82f6' : '#a855f7'};">
          ${isSent ? 'Gift Sent!' : 'You Received a Gift!'}
        </h1>

        <p style="${styles.text}; text-align: center;">
          Hi ${safeName}, ${safeMessage}
        </p>

        <div style="text-align: center; margin: 32px 0;">
          <a href="${APP_URL}/dashboard" style="${styles.button}">
            View Dashboard →
          </a>
        </div>
      `),
        }
    },

    mediaUnlocked: (name: string, message: string) => {
        const safeName = escapeHtml(name)
        const safeMessage = escapeHtml(message)
        return {
            subject: '🔓 Content Unlocked - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">🔓</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #22c55e;">
        Content Unlocked!
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, ${safeMessage}
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard" style="${styles.button}">
          View Content →
        </a>
      </div>
    `),
        }
    },

    verificationApproved: (name: string, message: string, bookingId?: string) => {
        const safeName = escapeHtml(name)
        const safeMessage = escapeHtml(message)
        const safePath = bookingId
            ? sanitizeRelativePath(`/dashboard/bookings/${encodeURIComponent(bookingId)}`, '/dashboard')
            : '/dashboard'
        return {
            subject: '✅ Verification Approved - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">✅</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: #22c55e;">
        Verification Approved
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, ${safeMessage}
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}${escapeHtml(safePath)}" style="${styles.button}">
          Continue →
        </a>
      </div>
    `),
        }
    },

    talentVerification: (name: string, verified: boolean) => {
        const safeName = escapeHtml(name)
        return {
            subject: verified ? '✅ You\'re Verified on Nego!' : '⚠️ Verification Status Update - Nego',
            html: emailWrapper(`
      <div style="text-align: center; margin-bottom: 24px;">
        <span style="font-size: 48px;">${verified ? '✅' : '⚠️'}</span>
      </div>

      <h1 style="${styles.heading}; text-align: center; color: ${verified ? '#22c55e' : '#f59e0b'};">
        ${verified ? 'You\'re Verified!' : 'Verification Status Updated'}
      </h1>

      <p style="${styles.text}; text-align: center;">
        Hi ${safeName}, ${verified
                ? 'Congratulations! Your profile has been verified by the Nego team. Clients can now see your verified badge, boosting your visibility and trust.'
                : 'Your verified status has been updated. Please contact support if you believe this was a mistake.'}
      </p>

      ${verified ? `
        <div style="${styles.card}; text-align: center;">
          <p style="color: rgba(255,255,255,0.5); font-size: 13px; margin: 0 0 12px 0;">
            BENEFITS
          </p>
          <p style="color: #ffffff; font-size: 15px; margin: 0; line-height: 1.6;">
            • Verified badge on your profile<br>
            • Higher visibility in search results<br>
            • Increased client trust and bookings
          </p>
        </div>
      ` : ''}

      <div style="text-align: center; margin: 32px 0;">
        <a href="${APP_URL}/dashboard/talent" style="${styles.button}">
          View Profile →
        </a>
      </div>
    `),
        }
    },
}

const EMAIL_SKIPPED_TYPES = new Set([
    'media_deleted',
    'low_balance',
    'general',
])

export function getTemplateForNotification(
    name: string,
    payload: {
        type: string
        title: string
        message: string
        data?: Record<string, unknown>
        url?: string
    }
): { subject: string; html: string } | null {
    if (EMAIL_SKIPPED_TYPES.has(payload.type)) {
        return null
    }

    const { type, title, message, data, url } = payload

    switch (type) {
        case 'booking_request':
            return emailTemplates.newBooking(
                name,
                (data?.client_name as string) || 'A client',
                Number(data?.amount ?? data?.total_price ?? 0),
                (data?.booking_id as string) || ''
            )

        case 'booking_accepted':
        case 'booking_rejected':
        case 'booking_completed':
        case 'booking_cancelled':
        case 'booking_expired':
            return emailTemplates.bookingStatus(
                name, type, message,
                (data?.booking_id as string) || undefined
            )

        case 'purchase_success':
        case 'purchase_failed':
        case 'withdrawal_approved':
        case 'withdrawal_rejected':
            return emailTemplates.financial(name, type, message, data)

        case 'message_received': {
            const senderMatch = title.match(/from (.+)/)
            const senderName = senderMatch?.[1] ?? 'Someone'
            return emailTemplates.messageReceived(
                name, senderName, message,
                (data?.conversation_id as string) || undefined
            )
        }

        case 'dispute_filed':
            return emailTemplates.disputeFiled(name, title, message, url)

        case 'dispute_resolved':
            return emailTemplates.disputeResolved(name, title, message, url)

        case 'gift_sent':
        case 'gift_received':
            return emailTemplates.gift(name, type, message)

        case 'media_unlocked':
            return emailTemplates.mediaUnlocked(name, message)

        case 'review_received': {
            const rating = (data?.rating as number) || 5
            const clientName = (data?.client_name as string) || 'A client'
            const comment = typeof data?.comment === 'string' ? data.comment : ''
            return emailTemplates.reviewReceived(name, clientName, rating, comment)
        }

        case 'verification_approved':
            return emailTemplates.verificationApproved(
                name, message,
                (data?.booking_id as string) || undefined
            )

        case 'talent_verified':
            return emailTemplates.talentVerification(name, true)

        case 'talent_unverified':
            return emailTemplates.talentVerification(name, false)

        default:
            return emailTemplates.notification(name, title, message, url)
    }
}

export async function sendEmail(to: string, template: { subject: string; html: string }) {
    const resend = getResendClient()
    if (!resend) {
        console.log('Resend API key not configured. Skipping email send.')
        return { success: false, error: 'Email not configured' }
    }

    try {
        const { data, error } = await resend.emails.send({
            from: SENDER_EMAIL,
            to: [to],
            subject: template.subject,
            html: template.html,
        })

        if (error) {
            console.error('Failed to send email:', error)
            return { success: false, error }
        }

        console.log('Email sent successfully:', data)
        return { success: true, data }
    } catch (error) {
        console.error('Failed to send email:', error)
        return { success: false, error }
    }
}

export async function sendBatchEmails(
    messages: Array<{ to: string; template: { subject: string; html: string } }>
): Promise<{ success: boolean; sent: number; failed: number; error?: unknown }> {
    if (messages.length === 0) {
        return { success: true, sent: 0, failed: 0 }
    }

    const resend = getResendClient()
    if (!resend) {
        console.log('Resend API key not configured. Skipping batch email send.')
        return { success: false, sent: 0, failed: messages.length, error: 'Email not configured' }
    }

    try {
        const { data, error } = await resend.batch.send(
            messages.map((m) => ({
                from: SENDER_EMAIL,
                to: [m.to],
                subject: m.template.subject,
                html: m.template.html,
            }))
        )

        if (error) {
            console.error('Failed to send batch emails:', error)
            return { success: false, sent: 0, failed: messages.length, error }
        }

        const sent = data?.data?.length ?? 0
        return { success: true, sent, failed: messages.length - sent }
    } catch (error) {
        console.error('Failed to send batch emails:', error)
        return { success: false, sent: 0, failed: messages.length, error }
    }
}
