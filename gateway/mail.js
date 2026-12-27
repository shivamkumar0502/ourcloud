import nodemailer from 'nodemailer';

// SMTP_URL, e.g. smtps://user:password@smtp.example.com:465
export const mailEnabled = () => Boolean(process.env.SMTP_URL);
let transport;

async function send(to, subject, text, link) {
  if (!mailEnabled()) {
    // On your own computer: show the link here. Never in production, where logs are kept and shared.
    if (process.env.NODE_ENV === 'production') return console.log('EMAIL NOT SENT: SMTP_URL is not set');
    return console.log(`EMAIL to ${to} (not sent, SMTP_URL is not set): ${subject}\n${link}`);
  }
  transport ??= nodemailer.createTransport(process.env.SMTP_URL);
  await transport.sendMail({ from: process.env.MAIL_FROM, to, subject, text: `${text}\n\n${link}\n` });
}

// Don't wait for the mail server, and never fail the request because of it
const inBackground = (promise) => { promise.catch((error) => console.log(`Email failed: ${error.message}`)); };

// The address comes from our settings, never from the request (an attacker could fake it).
// The token stands after #, so browsers don't send it to any server or log.
const page = (path, token) => `${process.env.APP_URL || 'http://localhost:5173'}/${path}#${token}`;

export const sendVerifyEmail = (to, token) => inBackground(send(to, 'Confirm your email for ourcloud',
  'Open this link to confirm your email address. It works for 24 hours. If you did not create an ourcloud account, ignore this email.',
  page('verify-email', token)));

export const sendResetEmail = (to, token) => inBackground(send(to, 'Choose a new ourcloud password',
  'Open this link to choose a new password. It works once, for 1 hour. If you did not ask for this, ignore this email: your password stays the same.',
  page('reset-password', token)));

export const sendInviteEmail = (to, token, { cloudName, from }) => inBackground(send(to, `Join ${cloudName} on ourcloud`,
  `${from} invites you to work on the videos of "${cloudName}". Open this link to choose a password. It works for 7 days. If you don't know this person, ignore this email.`,
  page('join', token)));
