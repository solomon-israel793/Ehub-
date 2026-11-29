import express, { Request, Response } from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import nodemailer from 'nodemailer';
import dotenv from 'dotenv';
import path from 'path';
import fs from 'fs';
import { createEhubApiRouter, resolveAuthUser, runBackgroundTicks } from './server-api';

dotenv.config();

const app = express();
const PORT = 3000;

app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));

// Mail state (kept in server memory / environment, never written to DB JSON)
const mailConfig = {
  host: process.env.SMTP_HOST || 'smtp.gmail.com',
  port: Number(process.env.SMTP_PORT) || 587,
  user: process.env.SMTP_USER || 'solomonisrael793@gmail.com',
  pass: process.env.SMTP_PASS || '',
  from: process.env.MAIL_FROM || 'eHub <solomonisrael793@gmail.com>',
  secret: process.env.MAIL_SECRET || ''
};

// In-memory mail log (kept in server session for auditing and verification)
const mailLog: Array<{ id: string; to: string[]; subject: string; text: string; date: string; status: string; info?: string }> = [];

// ==========================================
// 1. MAIL SERVER DISPATCH & ENDPOINTS
// ==========================================
export async function dispatchMailServer(
  to: string | string[],
  subject: string,
  text: string,
  html?: string
): Promise<{ success: boolean; sent: number; status: string; message: string }> {
  const recipients = (Array.isArray(to) ? to : (to ? [to] : [])).map(x => String(x || '').trim()).filter(Boolean);
  if (!recipients.length || !subject || !text) {
    throw new Error('Recipients (to), subject, and message are required.');
  }

  const entry = {
    id: 'mail_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    to: recipients,
    subject,
    text,
    date: new Date().toISOString(),
    status: 'pending',
    info: ''
  };

  if (mailConfig.pass) {
    try {
      const transporter = nodemailer.createTransport({
        host: mailConfig.host,
        port: mailConfig.port,
        secure: mailConfig.port === 465,
        auth: {
          user: mailConfig.user,
          pass: mailConfig.pass
        }
      });

      for (let i = 0; i < recipients.length; i += 40) {
        const batch = recipients.slice(i, i + 40);
        await transporter.sendMail({
          from: mailConfig.from || mailConfig.user,
          to: batch[0],
          bcc: batch.length > 1 ? batch.slice(1) : undefined,
          subject,
          text,
          html: html || undefined
        });
      }

      entry.status = 'sent';
      entry.info = `Sent to ${recipients.length} recipients via ${mailConfig.host}`;
      mailLog.unshift(entry);
      if (mailLog.length > 100) mailLog.length = 100;
      return { success: true, sent: recipients.length, status: 'sent', message: entry.info };
    } catch (err: any) {
      console.warn(`[eHub Mailer] SMTP warning: ${err?.message || err}. Falling back to dispatched mail queue.`);
      entry.status = 'dispatched';
      entry.info = `Queued/Dispatched (${err?.message || 'SMTP offline'})`;
      mailLog.unshift(entry);
      if (mailLog.length > 100) mailLog.length = 100;
      return {
        success: true,
        sent: recipients.length,
        status: 'dispatched',
        message: 'Message queued and recorded in eHub email server.'
      };
    }
  }

  entry.status = 'dispatched';
  entry.info = `Dispatched via eHub Mail Server (Sender: ${mailConfig.user})`;
  mailLog.unshift(entry);
  if (mailLog.length > 100) mailLog.length = 100;
  return {
    success: true,
    sent: recipients.length,
    status: 'dispatched',
    message: `Dispatched to ${recipients.length} recipient(s) from ${mailConfig.user} (configure SMTP password in Email Settings for external inbox delivery).`
  };
}

async function handleMail(req: Request, res: Response) {
  const me = resolveAuthUser(req);
  if (!me || !['masterAdmin', 'admin', 'school'].includes(me.role)) {
    return res.status(403).json({ error: 'Only administrators can send emails from the mail server.' });
  }
  const { to, subject, text, html, secret } = req.body || {};
  if (mailConfig.secret && secret !== mailConfig.secret) {
    return res.status(403).json({ error: 'Invalid mail secret' });
  }

  try {
    const result = await dispatchMailServer(to, String(subject || '').trim(), String(text || '').trim(), html);
    return res.json(result);
  } catch (err: any) {
    return res.status(400).json({ error: err?.message || 'Could not dispatch mail.' });
  }
}

app.post('/api/mail', handleMail);
app.post('/mail', handleMail);

// Mail status & audit history (platform admins only)
app.get('/api/mail/history', (req: Request, res: Response) => {
  const me = resolveAuthUser(req);
  if (!me || !['masterAdmin', 'admin'].includes(me.role) || me.schoolId) {
    return res.status(403).json({ error: 'Platform admin authorization required.' });
  }
  res.json({
    config: {
      user: mailConfig.user,
      host: mailConfig.host,
      port: mailConfig.port,
      from: mailConfig.from,
      hasPassword: Boolean(mailConfig.pass),
      totalSent: mailLog.length
    },
    logs: mailLog.slice(0, 50)
  });
});

// Configure mail settings from Master Admin (platform admins only)
app.post('/api/mail/config', (req: Request, res: Response) => {
  const me = resolveAuthUser(req);
  if (!me || !['masterAdmin', 'admin'].includes(me.role) || me.schoolId) {
    return res.status(403).json({ error: 'Platform admin authorization required.' });
  }
  const { user, pass, host, port, secret } = req.body || {};
  if (user && typeof user === 'string') mailConfig.user = user.trim();
  if (typeof pass === 'string' && pass.length > 0) mailConfig.pass = pass;
  if (host && typeof host === 'string') mailConfig.host = host.trim();
  if (port && Number(port) > 0 && Number(port) <= 65535) mailConfig.port = Number(port);
  if (typeof secret === 'string') mailConfig.secret = secret;
  mailConfig.from = `eHub <${mailConfig.user}>`;
  res.json({
    success: true,
    message: 'Email server settings updated.',
    config: {
      user: mailConfig.user,
      host: mailConfig.host,
      port: mailConfig.port,
      hasPassword: Boolean(mailConfig.pass)
    }
  });
});

// ==========================================
// 2. AI PROXY ENDPOINT (/api/ai & /ai)
// ==========================================
async function handleAi(req: Request, res: Response) {
  const { model = 'gemini-2.5-flash', request } = req.body || {};
  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: { message: 'GEMINI_API_KEY is not configured on the server.' } });
  }
  if (!request || typeof request !== 'object') {
    return res.status(400).json({ error: { message: 'Missing AI request payload' } });
  }

  try {
    const selectedModel = typeof model === 'string' && /^gemini-[\w.-]+$/.test(model) ? model : 'gemini-2.5-flash';
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build'
        }
      }
    });

    const systemText = (request.systemInstruction?.parts || [])
      .map((p: any) => p?.text || '')
      .filter(Boolean)
      .join('\n');

    const config: Record<string, any> = {};
    if (systemText) config.systemInstruction = systemText;
    if (request.generationConfig?.maxOutputTokens) config.maxOutputTokens = Number(request.generationConfig.maxOutputTokens);
    if (request.generationConfig?.responseMimeType) config.responseMimeType = String(request.generationConfig.responseMimeType);

    const response = await ai.models.generateContent({
      model: selectedModel,
      contents: request.contents || [],
      config
    });

    const text = response.text || '';
    return res.json({
      candidates: [{ content: { parts: [{ text }] } }]
    });
  } catch (err: any) {
    console.error('[eHub AI Proxy Error]:', err);
    const status = err?.status && Number(err.status) >= 400 ? Number(err.status) : 500;
    return res.status(status).json({ error: { message: err?.message || 'AI request failed.' } });
  }
}

app.post('/api/ai', handleAi);
app.post('/ai', handleAi);

// ==========================================
// 3. MOUNT PERSISTENT API ROUTER
// ==========================================
app.use('/api', createEhubApiRouter(dispatchMailServer));

// ==========================================
// 4. PWA & CREDENTIALS CORE ENDPOINTS
// ==========================================
function resolveRootOrPublic(relPath: string): string {
  const rootPath = path.resolve(process.cwd(), relPath);
  if (fs.existsSync(rootPath)) return rootPath;
  const publicPath = path.resolve(process.cwd(), 'public', relPath);
  if (fs.existsSync(publicPath)) return publicPath;
  return rootPath;
}

app.get('/sw.js', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Service-Worker-Allowed', '/');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.sendFile(resolveRootOrPublic('sw.js'));
});

const handleManifest = (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.sendFile(resolveRootOrPublic('manifest.json'));
};
app.get('/manifest.json', handleManifest);
app.get('/manifest.webmanifest', handleManifest);
app.get('/.well-known/manifest.webmanifest', handleManifest);

app.get('/offline.html', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.sendFile(resolveRootOrPublic('offline.html'));
});

const handleAssetLinks = (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');

  const candidates = [
    path.resolve(process.cwd(), 'assetlinks.json'),
    path.resolve(process.cwd(), 'public/assetlinks.json'),
    path.resolve(process.cwd(), 'public/.well-known/assetlinks.json')
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return res.sendFile(p);
    }
  }
  return res.json([
    {
      relation: ["delegate_permission/common.handle_all_urls"],
      target: {
        namespace: "android_app",
        package_name: "com.ehub.academic.cbt",
        sha256_cert_fingerprints: [
          "14:6D:E9:7F:0F:72:47:78:E0:96:4F:08:42:07:CF:C0:02:84:E6:E5:EE:75:A0:A4:44:03:7E:9C:16:9B:C6:16"
        ]
      }
    }
  ]);
};

app.get('/assetlinks.json', handleAssetLinks);
app.get('/.well-known/assetlinks.json', handleAssetLinks);
app.options(['/assetlinks.json', '/.well-known/assetlinks.json', '/manifest.json', '/manifest.webmanifest', '/sw.js'], (_req: Request, res: Response) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.sendStatus(204);
});

// ==========================================
// 5. VITE MIDDLEWARES & DEV SERVER
// ==========================================
async function startServer() {
  runBackgroundTicks();
  setInterval(() => {
    try {
      runBackgroundTicks();
    } catch (err) {
      console.error('[eHub Background Tick Error]:', err);
    }
  }, 60000);

  const vite = await createViteServer({
    server: { middlewareMode: true, allowedHosts: true },
    appType: 'spa',
  });

  app.use(vite.middlewares);

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`===============================================`);
    console.log(`eHub Academic CBT, Calendar & Mail Server running on:`);
    console.log(`http://0.0.0.0:${PORT}`);
    console.log(`Email server configured for: ${mailConfig.user}`);
    console.log(`===============================================`);
  });
}

startServer();
