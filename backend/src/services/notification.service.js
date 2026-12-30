const { Notification, User } = require('../models');
const env = require('../config/env');
const outboxService = require('./outbox.service');
const { escapeHtml, resolveAppUrl } = require('./email.service');

/**
 * Base Notification Channel Interface
 */
class NotificationChannel {
  async send({ recipient, title, message, link, metadata }) {
    throw new Error('send() must be implemented by concrete NotificationChannel');
  }
}

/**
 * Email Notification Channel (enqueueing via transactional outbox)
 */
class EmailNotificationChannel extends NotificationChannel {
  async send({ recipient, title, message, link, emailSubject, emailHtml }) {
    const user = await User.findOne({ id: recipient.id || recipient.userId }).select('email fullName').lean();
    if (!user || !user.email) return;

    const resolvedLink = resolveAppUrl(link);
    const clinicName = escapeHtml(env.clinicName || 'Phòng khám Đa khoa Quốc tế Nano Clinic');
    const clinicAddress = escapeHtml(
      env.clinicAddress || '123 Đường Nguyễn Trãi, Quận 1, TP. Hồ Chí Minh',
    );
    const clinicHotline = escapeHtml(env.clinicHotline || '1900 6868');
    const safeName = escapeHtml(user.fullName || 'Quý khách');
    const safeTitle = escapeHtml(title || 'Thông báo từ Nano Clinic');
    const safeMessage = escapeHtml(message || '');

    const defaultHtml = `<!DOCTYPE html>
<html lang="vi">
<head><meta charset="utf-8"></head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; background: #f4f7fb; margin: 0; padding: 20px; color: #1e293b;">
  <div style="max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 14px; overflow: hidden; box-shadow: 0 4px 16px rgba(0,0,0,0.06);">
    <div style="background: linear-gradient(135deg, #1c7ed6 0%, #0b5ed7 100%); color: #ffffff; padding: 22px 24px; text-align: center;">
      <div style="font-size: 18px; font-weight: 700;">${clinicName.toUpperCase()}</div>
      <div style="font-size: 13px; opacity: 0.9; margin-top: 4px;">${safeTitle}</div>
    </div>
    <div style="padding: 24px;">
      <p style="margin: 0 0 12px; font-size: 15px; font-weight: 600;">Xin chào ${safeName},</p>
      <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.6; color: #334155;">${safeMessage}</p>
      ${
        resolvedLink
          ? `<p style="text-align: center; margin: 22px 0 8px;"><a href="${escapeHtml(resolvedLink)}" style="background-color: #1c7ed6; color: #ffffff; padding: 11px 22px; text-decoration: none; border-radius: 8px; display: inline-block; font-weight: 600; font-size: 14px;" target="_blank">Xem chi tiết</a></p>`
          : ''
      }
    </div>
    <div style="padding: 16px 24px; background: #f8fafc; border-top: 1px solid #e2e8f0; text-align: center; font-size: 12px; color: #64748b;">
      <div><strong>${clinicName}</strong></div>
      <div>${clinicAddress} • Hotline: ${clinicHotline}</div>
    </div>
  </div>
</body>
</html>`;

    await outboxService.recordEvent({
      eventType: 'NOTIFICATION_EMAIL',
      channel: 'EMAIL',
      payload: {
        to: user.email,
        subject: emailSubject || `[Nano Clinic] ${title}`,
        html: emailHtml || defaultHtml,
        text: message || title,
      },
    });
  }
}

/**
 * In-App Notification Service (Stores notifications in DB & dispatches to external channels)
 */
class NotificationService {
  constructor() {
    this.channels = {
      email: new EmailNotificationChannel(),
    };
  }

  async notifyUser({
    userId,
    title,
    message,
    type = 'SYSTEM',
    link = null,
    metadata = {},
    sendEmail = false,
    emailSubject = null,
    emailHtml = null,
  }) {
    if (!userId) return null;

    // 1. Create In-App Notification in DB
    const notif = await Notification.create({
      userId: Number(userId),
      title,
      message,
      type,
      link,
      metadata,
    });

    // 2. Dispatch to external channel (e.g. Email outbox)
    if (sendEmail && this.channels.email) {
      await this.channels.email.send({
        recipient: { id: userId },
        title,
        message,
        link,
        metadata,
        emailSubject,
        emailHtml,
      }).catch((err) => console.warn('[NotificationService] Email delivery warning:', err.message));
    }

    return notif;
  }

  async broadcastToRole({ role, title, message, type = 'SYSTEM', link = null, metadata = {} }) {
    try {
      const { User } = require('../models');
      let query = {};
      if (role) {
        const r = String(role).trim();
        const roleNormalized = r.charAt(0).toUpperCase() + r.slice(1).toLowerCase(); // 'Admin', 'Receptionist', 'Doctor', 'Patient'
        query = {
          $or: [
            { userType: roleNormalized },
            { userType: r.toUpperCase() },
            { userType: r },
            { role: roleNormalized },
            { role: r.toUpperCase() },
            { role: r },
          ],
        };
      }
      const users = await User.find(query).select('id').lean();
      if (!users || users.length === 0) return 0;

      const notifs = users.map((u) => ({
        userId: Number(u.id),
        title,
        message,
        type,
        link,
        metadata,
      }));

      await Notification.insertMany(notifs, { ordered: false });
      return notifs.length;
    } catch (err) {
      console.warn('[NotificationService] Broadcast error:', err.message);
      return 0;
    }
  }
}

const notificationService = new NotificationService();

module.exports = {
  NotificationChannel,
  EmailNotificationChannel,
  notificationService,
};
