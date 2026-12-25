import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import rateLimit from 'express-rate-limit';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import crypto from 'node:crypto';
import { verifyPlayPurchase } from './google-play.js';
import { createRazorpayOrder, verifyRazorpaySignature, fetchRazorpayPayment } from './razorpay.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const { Pool } = pg;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REFRESH_DAYS = 30;
const MAX_SAVE_BYTES = 64 * 1024;

export const normalizeEmail = value => String(value || '').trim().toLowerCase();
export const hashRefreshToken = token => crypto.createHash('sha256').update(token).digest('hex');
export const validPassword = value => typeof value === 'string' && value.length >= 10 && value.length <= 128;

function makeRefreshToken() { return crypto.randomBytes(48).toString('base64url'); }
function signAccessToken(player) {
  return jwt.sign({ sub: player.id, email: player.email, role: player.role }, process.env.JWT_SECRET,
    { expiresIn: '15m', issuer: 'endless-loop-maze-api', audience: 'endless-loop-maze' });
}
function publicPlayer(row) {
  return { id: row.id, email: row.email, displayName: row.display_name, role: row.role };
}
function asyncRoute(fn) { return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next); }

export function createApp(pool) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  const allowedOrigins = new Set([
    'capacitor://localhost', 'http://localhost', 'https://localhost',
    ...(process.env.CLIENT_ORIGINS || '').split(',').map(v => v.trim()).filter(Boolean)
  ]);
  app.use(cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.has(origin)) return callback(null, true);
      return callback(new Error('Origin not allowed'));
    },
    methods: ['GET', 'POST', 'PUT', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization']
  }));
  app.use(express.json({ limit: '80kb', strict: true }));
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-7',
    legacyHeaders: false, message: { error: 'Too many attempts. Try again later.' }
  });

  app.get('/health', asyncRoute(async (_req, res) => {
    await pool.query('SELECT 1');
    res.json({ ok: true, service: 'endless-loop-maze-api', version: '2.1.0' });
  }));

  const requireAuth = asyncRoute(async (req, res, next) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'Authentication required.' });
    try {
      const claims = jwt.verify(token, process.env.JWT_SECRET,
        { issuer: 'endless-loop-maze-api', audience: 'endless-loop-maze' });
      const result = await pool.query('SELECT id,email,display_name,role FROM maze_players WHERE id=$1', [claims.sub]);
      if (!result.rowCount) return res.status(401).json({ error: 'Account not found.' });
      req.player = result.rows[0];
      return next();
    } catch {
      return res.status(401).json({ error: 'Session expired. Sign in again.' });
    }
  });

  const requireAdmin = (req, res, next) => {
    if (req.player?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
    return next();
  };


  // Razorpay web checkout: server-created orders, provider-side capture check, and idempotent grants.
  app.post('/v1/billing/razorpay/order', requireAuth, asyncRoute(async (req, res) => {
    const productId = String(req.body?.productId || '');
    const products = {
      premium_lifetime: { amount: 14900, kind: 'premium' },
      whisper_hints_10: { amount: 3900, kind: 'hints', credits: 10 }
    };
    const product = products[productId];
    if (!product) return res.status(400).json({ error: 'Unknown store product.' });
    const receipt = 'elm_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
    const order = await createRazorpayOrder({
      amount: product.amount, receipt,
      notes: { player_id: req.player.id, product_id: productId }
    });
    await pool.query(
      "INSERT INTO maze_razorpay_orders(player_id,product_id,razorpay_order_id,amount_minor,currency) VALUES($1,$2,$3,$4,'INR')",
      [req.player.id, productId, order.id, order.amount]);
    res.status(201).json({ keyId: order.keyId, orderId: order.id, amount: order.amount, currency: order.currency, productId });
  }));

  app.post('/v1/billing/razorpay/verify', requireAuth, asyncRoute(async (req, res) => {
    const orderId = String(req.body?.razorpay_order_id || '');
    const paymentId = String(req.body?.razorpay_payment_id || '');
    const signature = String(req.body?.razorpay_signature || '');
    if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) ||
        !verifyRazorpaySignature({ orderId, paymentId, signature })) {
      return res.status(400).json({ error: 'Payment signature is invalid.' });
    }
    const orderResult = await pool.query(
      "SELECT player_id,product_id,amount_minor,currency,status FROM maze_razorpay_orders WHERE razorpay_order_id=$1",
      [orderId]);
    const order = orderResult.rows[0];
    if (!order || order.player_id !== req.player.id) return res.status(404).json({ error: 'Payment order not found for this account.' });
    if (order.status === 'paid') {
      const ent = await pool.query('SELECT premium_entitled,hint_credits FROM maze_players WHERE id=$1',[req.player.id]);
      return res.json({ ok: true, alreadyRecorded: true, premium: ent.rows[0].premium_entitled, hintCredits: ent.rows[0].hint_credits });
    }
    const payment = await fetchRazorpayPayment(paymentId);
    if (payment.order_id !== orderId || payment.status !== 'captured' ||
        Number(payment.amount) !== Number(order.amount_minor) || payment.currency !== order.currency) {
      return res.status(409).json({ error: 'Razorpay has not confirmed the captured payment for this order.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query(
        'SELECT player_id,product_id,amount_minor,currency,status FROM maze_razorpay_orders WHERE razorpay_order_id=$1 FOR UPDATE',
        [orderId]);
      const current = locked.rows[0];
      if (!current || current.player_id !== req.player.id) throw new Error('Payment order ownership changed.');
      if (current.status !== 'paid') {
        await client.query(
          'INSERT INTO maze_razorpay_payments(player_id,product_id,razorpay_order_id,razorpay_payment_id,amount_minor,currency) VALUES($1,$2,$3,$4,$5,$6)',
          [req.player.id,current.product_id,orderId,paymentId,current.amount_minor,current.currency]);
        if (current.product_id === 'premium_lifetime') {
          await client.query('UPDATE maze_players SET premium_entitled=TRUE,updated_at=NOW() WHERE id=$1',[req.player.id]);
        } else {
          await client.query('UPDATE maze_players SET hint_credits=hint_credits+10,updated_at=NOW() WHERE id=$1',[req.player.id]);
        }
        await client.query("UPDATE maze_razorpay_orders SET status='paid',paid_at=NOW() WHERE razorpay_order_id=$1",[orderId]);
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') return res.status(409).json({ error: 'This payment has already been processed.' });
      throw error;
    } finally { client.release(); }
    const ent = await pool.query('SELECT premium_entitled,hint_credits FROM maze_players WHERE id=$1',[req.player.id]);
    res.json({ ok: true, premium: ent.rows[0].premium_entitled, hintCredits: ent.rows[0].hint_credits });
  }));

  app.get('/v1/admin/revenue', requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const [razorpay, play] = await Promise.all([
      pool.query("SELECT COUNT(*)::int AS transactions, COALESCE(SUM(amount_minor),0)::bigint AS amount_minor FROM maze_razorpay_payments"),
      pool.query("SELECT COUNT(*)::int AS transactions, COUNT(*) FILTER (WHERE product_id='premium_lifetime')::int AS premium_sales, COUNT(*) FILTER (WHERE product_id='whisper_hints_10')::int AS hint_sales FROM maze_play_purchases")
    ]);
    res.json({ currency: 'INR', razorpay: razorpay.rows[0], googlePlay: play.rows[0] });
  }));

  app.post('/v1/auth/register', authLimiter, asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const displayName = String(req.body?.displayName || '').trim().slice(0, 48);
    const isConfiguredOwner = Boolean(process.env.V2_OWNER_EMAIL) && email === normalizeEmail(process.env.V2_OWNER_EMAIL);
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
      return res.status(400).json({ error: 'Enter a valid email address.' });
    if (!validPassword(password))
      return res.status(400).json({ error: 'Password must be 10–128 characters.' });
    const passwordHash = await bcrypt.hash(password, 12);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const inserted = await client.query(
        'INSERT INTO maze_players(email,display_name,password_hash,role) VALUES($1,$2,$3,$4) RETURNING id,email,display_name,role',
        [email, displayName, passwordHash, isConfiguredOwner ? 'admin' : 'player']);
      const player = inserted.rows[0];
      const refresh = makeRefreshToken();
      await client.query(
        "INSERT INTO maze_refresh_sessions(player_id,token_hash,expires_at) VALUES($1,$2,NOW()+($3 || ' days')::interval)",
        [player.id, hashRefreshToken(refresh), String(REFRESH_DAYS)]);
      await client.query('COMMIT');
      res.status(201).json({ player: publicPlayer(player), accessToken: signAccessToken(player), refreshToken: refresh });
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') return res.status(409).json({ error: 'An account with this email already exists.' });
      throw error;
    } finally { client.release(); }
  }));

  app.post('/v1/auth/login', authLimiter, asyncRoute(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const result = await pool.query(
      'SELECT id,email,display_name,role,password_hash FROM maze_players WHERE email=$1', [email]);
    let player = result.rows[0];
    if (!player || typeof password !== 'string' || !(await bcrypt.compare(password, player.password_hash)))
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    if (process.env.V2_OWNER_EMAIL && email === normalizeEmail(process.env.V2_OWNER_EMAIL) && player.role !== 'admin') {
      const promoted = await pool.query("UPDATE maze_players SET role='admin' WHERE id=$1 RETURNING id,email,display_name,role,password_hash", [player.id]);
      player = promoted.rows[0];
    }
    const refresh = makeRefreshToken();
    await pool.query(
      "INSERT INTO maze_refresh_sessions(player_id,token_hash,expires_at) VALUES($1,$2,NOW()+($3 || ' days')::interval)",
      [player.id, hashRefreshToken(refresh), String(REFRESH_DAYS)]);
    await pool.query('UPDATE maze_players SET last_login_at=NOW() WHERE id=$1', [player.id]);
    res.json({ player: publicPlayer(player), accessToken: signAccessToken(player), refreshToken: refresh });
  }));

  app.post('/v1/auth/refresh', authLimiter, asyncRoute(async (req, res) => {
    const oldToken = String(req.body?.refreshToken || '');
    if (oldToken.length < 40) return res.status(401).json({ error: 'Refresh session is invalid.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const found = await client.query(
        'SELECT s.id,s.player_id,s.expires_at,s.revoked_at,p.email,p.display_name,p.role FROM maze_refresh_sessions s JOIN maze_players p ON p.id=s.player_id WHERE s.token_hash=$1 FOR UPDATE OF s',
        [hashRefreshToken(oldToken)]);
      const session = found.rows[0];
      if (!session || session.revoked_at || new Date(session.expires_at) <= new Date()) {
        await client.query('ROLLBACK');
        return res.status(401).json({ error: 'Refresh session expired. Sign in again.' });
      }
      const nextToken = makeRefreshToken();
      const next = await client.query(
        "INSERT INTO maze_refresh_sessions(player_id,token_hash,expires_at) VALUES($1,$2,NOW()+($3 || ' days')::interval) RETURNING id",
        [session.player_id, hashRefreshToken(nextToken), String(REFRESH_DAYS)]);
      await client.query('UPDATE maze_refresh_sessions SET revoked_at=NOW(),replaced_by=$2 WHERE id=$1',
        [session.id, next.rows[0].id]);
      await client.query('COMMIT');
      const player = { id: session.player_id, email: session.email, display_name: session.display_name, role: session.role };
      res.json({ player: publicPlayer(player), accessToken: signAccessToken(player), refreshToken: nextToken });
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally { client.release(); }
  }));

  app.post('/v1/auth/logout', asyncRoute(async (req, res) => {
    const token = String(req.body?.refreshToken || '');
    if (token.length >= 40) await pool.query(
      'UPDATE maze_refresh_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',
      [hashRefreshToken(token)]);
    res.json({ ok: true });
  }));

  app.get('/v1/auth/me', requireAuth, (req, res) => res.json({ player: publicPlayer(req.player) }));

  app.get('/v1/player/save', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      'SELECT save_data,revision,updated_at FROM maze_player_saves WHERE player_id=$1', [req.player.id]);
    if (!result.rowCount) return res.json({ save: null, revision: 0 });
    res.json({ save: result.rows[0].save_data, revision: Number(result.rows[0].revision), updatedAt: result.rows[0].updated_at });
  }));

  app.put('/v1/player/save', requireAuth, asyncRoute(async (req, res) => {
    const save = req.body?.save;
    if (!save || typeof save !== 'object' || Array.isArray(save))
      return res.status(400).json({ error: 'Save must be a JSON object.' });
    if (Buffer.byteLength(JSON.stringify(save), 'utf8') > MAX_SAVE_BYTES)
      return res.status(413).json({ error: 'Save is too large.' });
    const result = await pool.query(
      'INSERT INTO maze_player_saves(player_id,save_data,revision,updated_at) VALUES($1,$2::jsonb,1,NOW()) ON CONFLICT(player_id) DO UPDATE SET save_data=EXCLUDED.save_data,revision=maze_player_saves.revision+1,updated_at=NOW() RETURNING revision,updated_at',
      [req.player.id, JSON.stringify(save)]);
    res.json({ ok: true, revision: Number(result.rows[0].revision), updatedAt: result.rows[0].updated_at });
  }));

  // Owner/admin endpoints. All routes require a database-assigned admin role.
  app.get('/v1/admin/overview', requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const [players, saves, products, announcements] = await Promise.all([
      pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE created_at >= NOW()-INTERVAL \'7 days\')::int AS new_7d FROM maze_players'),
      pool.query('SELECT COUNT(*)::int AS total FROM maze_player_saves'),
      pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active=TRUE)::int AS active FROM maze_products'),
      pool.query('SELECT COUNT(*)::int AS total, COUNT(*) FILTER (WHERE active=TRUE)::int AS active FROM maze_announcements')
    ]);
    res.json({ players: players.rows[0], cloudSaves: saves.rows[0].total, products: products.rows[0], announcements: announcements.rows[0] });
  }));

  app.get('/v1/admin/players', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const result = await pool.query(
      'SELECT id,email,display_name,role,created_at,last_login_at FROM maze_players ORDER BY created_at DESC LIMIT $1', [limit]);
    res.json({ players: result.rows });
  }));

  app.get('/v1/admin/products', requireAuth, requireAdmin, asyncRoute(async (_req, res) => {
    const result = await pool.query('SELECT id,title,price_minor,currency,active,updated_at FROM maze_products ORDER BY id');
    res.json({ products: result.rows });
  }));

  app.put('/v1/admin/products/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const { title, priceMinor, currency, active } = req.body || {};
    if (typeof title !== 'string' || !title.trim() || title.length > 100 ||
        !Number.isInteger(priceMinor) || priceMinor < 0 || priceMinor > 100000000 ||
        !/^[A-Z]{3}$/.test(String(currency || '')) || typeof active !== 'boolean') {
      return res.status(400).json({ error: 'Invalid product details.' });
    }
    const result = await pool.query(
      'UPDATE maze_products SET title=$2,price_minor=$3,currency=$4,active=$5,updated_at=NOW() WHERE id=$1 RETURNING id,title,price_minor,currency,active,updated_at',
      [req.params.id, title.trim(), priceMinor, currency, active]);
    if (!result.rowCount) return res.status(404).json({ error: 'Product not found.' });
    res.json({ product: result.rows[0] });
  }));

  app.post('/v1/admin/announcements', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!title || title.length > 120 || !body || body.length > 2000)
      return res.status(400).json({ error: 'Title and body are required.' });
    const result = await pool.query(
      'INSERT INTO maze_announcements(title,body) VALUES($1,$2) RETURNING id,title,body,active,created_at',
      [title, body]);
    res.status(201).json({ announcement: result.rows[0] });
  }));

  app.patch('/v1/admin/announcements/:id', requireAuth, requireAdmin, asyncRoute(async (req, res) => {
    if (typeof req.body?.active !== 'boolean') return res.status(400).json({ error: 'active must be a boolean.' });
    const result = await pool.query(
      'UPDATE maze_announcements SET active=$2,updated_at=NOW() WHERE id=$1 RETURNING id,title,body,active,updated_at',
      [req.params.id, req.body.active]);
    if (!result.rowCount) return res.status(404).json({ error: 'Announcement not found.' });
    res.json({ announcement: result.rows[0] });
  }));


  // Google Play one-time product verification. The client never grants entitlements locally.
  app.post('/v1/billing/google-play/verify', requireAuth, asyncRoute(async (req, res) => {
    const productId = String(req.body?.productId || '');
    const purchaseToken = String(req.body?.purchaseToken || '');
    const productConfig = {
      premium_lifetime: { kind: 'premium' },
      whisper_hints_10: { kind: 'hints', credits: 10 }
    }[productId];
    if (!productConfig || purchaseToken.length < 20 || purchaseToken.length > 4096) {
      return res.status(400).json({ error: 'Invalid product or purchase token.' });
    }
    const verified = await verifyPlayPurchase({ productId, purchaseToken });
    if (Number(verified.purchaseState) !== 0) {
      return res.status(409).json({ error: 'Google Play has not confirmed a completed purchase.' });
    }
    const client = await pool.connect();
    let alreadyRecorded = false;
    try {
      await client.query('BEGIN');
      const prior = await client.query(
        'SELECT id,player_id,product_id FROM maze_play_purchases WHERE purchase_token=$1 FOR UPDATE',
        [purchaseToken]);
      if (prior.rowCount) {
        if (prior.rows[0].player_id !== req.player.id || prior.rows[0].product_id !== productId) {
          await client.query('ROLLBACK');
          return res.status(409).json({ error: 'This purchase is already associated with another account.' });
        }
        alreadyRecorded = true;
      } else {
        await client.query(
          'INSERT INTO maze_play_purchases(player_id,product_id,purchase_token,order_id,purchase_time_millis) VALUES($1,$2,$3,$4,$5)',
          [req.player.id, productId, purchaseToken, verified.orderId || null, verified.purchaseTimeMillis || null]);
        if (productConfig.kind === 'premium') {
          await client.query('UPDATE maze_players SET premium_entitled=TRUE,updated_at=NOW() WHERE id=$1', [req.player.id]);
        } else {
          await client.query('UPDATE maze_players SET hint_credits=hint_credits+$2,updated_at=NOW() WHERE id=$1',
            [req.player.id, productConfig.credits]);
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      if (error.code === '23505') {
        return res.status(409).json({ error: 'This purchase token has already been processed.' });
      }
      throw error;
    } finally { client.release(); }

    const entitlement = await pool.query(
      'SELECT premium_entitled,hint_credits FROM maze_players WHERE id=$1', [req.player.id]);
    res.json({
      ok: true, alreadyRecorded,
      entitlements: {
        premium: entitlement.rows[0].premium_entitled,
        hintCredits: entitlement.rows[0].hint_credits
      }
    });
  }));

  app.get('/v1/billing/entitlements', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      'SELECT premium_entitled,hint_credits FROM maze_players WHERE id=$1', [req.player.id]);
    res.json({ premium: result.rows[0].premium_entitled, hintCredits: result.rows[0].hint_credits });
  }));

  app.get('/v1/announcements', asyncRoute(async (_req, res) => {
    const result = await pool.query(
      'SELECT id,title,body,created_at FROM maze_announcements WHERE active=TRUE ORDER BY created_at DESC LIMIT 10');
    res.json({ announcements: result.rows });
  }));

  app.use((err, _req, res, _next) => {
    if (res.headersSent) return;
    if (err.message === 'Origin not allowed') return res.status(403).json({ error: 'Origin not allowed.' });
    console.error('API error:', err.message);
    res.status(500).json({ error: 'Unexpected server error.' });
  });
  return app;
}

async function main() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32)
    throw new Error('JWT_SECRET must contain at least 32 characters.');
  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : undefined,
    max: 5, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000
  });
  const schema = await fs.readFile(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(schema);
  const app = createApp(pool);
  const port = Number(process.env.PORT || 10000);
  const server = app.listen(port, '0.0.0.0', () => console.log('Endless Loop Maze API listening on', port));
  const shutdown = async () => { server.close(); await pool.end(); process.exit(0); };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error); process.exit(1); });
}