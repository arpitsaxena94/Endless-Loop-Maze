import crypto from 'node:crypto';

const PRODUCTS = new Set(['premium_lifetime', 'whisper_hints_10']);
const configured = () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

export function safeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !/^[a-f0-9]{64}$/i.test(a) || !/^[a-f0-9]{64}$/i.test(b)) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}
export function checkoutSignature(orderId, paymentId, secret) { return crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex'); }
export function webhookSignature(rawBody, secret) { return crypto.createHmac('sha256', secret).update(rawBody).digest('hex'); }

async function syncVentureOne({ eventId, eventType, orderId, payment, productId }) {
  const base = process.env.VENTURE_ONE_API_URL;
  const key = process.env.VENTURE_ONE_API_KEY;
  if (!base || !key) return;
  try {
    const response = await fetch(base.replace(/\\/+$/, '') + '/api/integrations/revenue/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Venture-Ingest-Key': key },
      body: JSON.stringify({
        source_app: 'Endless Loop Maze V2',
        provider: 'RAZORPAY',
        provider_event_id: eventId,
        event_type: eventType,
        order_id: orderId,
        payment_id: payment.id,
        product_id: productId,
        amount_minor: payment.amount,
        currency: payment.currency,
        status: eventType === 'payment.refunded' ? 'refunded' : 'captured',
        occurred_at: payment.created_at ? new Date(payment.created_at * 1000).toISOString() : new Date().toISOString()
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Venture One ingestion HTTP ' + response.status);
  } catch (error) {
    console.error('Venture One revenue sync failed:', error.message);
  }
}

function basicAuth() {
  return 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET).toString('base64');
}
async function razorpayRequest(url, options = {}) {
  const response = await fetch(url, { ...options, headers: { Authorization: basicAuth(), 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error?.description || 'Razorpay request failed.');
  return data;
}

export function registerRazorpayRoutes(app, { pool, requireAuth, asyncRoute }) {
  app.get('/v1/payments/razorpay/status', asyncRoute(async (_req, res) => {
    const active = await pool.query('SELECT id FROM maze_products WHERE active=TRUE AND price_minor>0 AND id = ANY($1::text[]) ORDER BY id', [[...PRODUCTS]]);
    const activeProductIds = active.rows.map(row => row.id);
    const liveBlocked = process.env.RAZORPAY_LIVE_ENABLED === 'true';
    res.json({ configured: configured(), mode: liveBlocked ? 'live-blocked' : 'test', paymentsEnabled: configured() && !liveBlocked && activeProductIds.length > 0, activeProductCount: activeProductIds.length, activeProductIds });
  }));

  app.post('/v1/payments/razorpay/orders', requireAuth, asyncRoute(async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'Payments are not configured yet.' });
    if (process.env.RAZORPAY_LIVE_ENABLED === 'true') return res.status(503).json({ error: 'Live payments are deliberately disabled pending launch approval.' });
    const productId = String(req.body?.productId || '');
    if (!PRODUCTS.has(productId)) return res.status(400).json({ error: 'Unknown product.' });
    const found = await pool.query('SELECT id,title,price_minor,currency,active FROM maze_products WHERE id=$1', [productId]);
    const product = found.rows[0];
    if (!product || !product.active || product.price_minor <= 0) return res.status(409).json({ error: 'This product is not available for purchase yet.' });
    const order = await razorpayRequest('https://api.razorpay.com/v1/orders', {
      method: 'POST', body: JSON.stringify({ amount: product.price_minor, currency: product.currency, receipt: 'maze_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24), notes: { player_id: req.player.id, product_id: productId } })
    });
    await pool.query('INSERT INTO maze_payment_orders(player_id,product_id,razorpay_order_id,amount_minor,currency) VALUES($1,$2,$3,$4,$5)',
      [req.player.id, productId, order.id, product.price_minor, product.currency]);
    res.status(201).json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID, product: { id: product.id, title: product.title } });
  }));

  app.post('/v1/payments/razorpay/verify', requireAuth, asyncRoute(async (req, res) => {
    if (!configured()) return res.status(503).json({ error: 'Payments are not configured yet.' });
    const orderId = String(req.body?.razorpay_order_id || '');
    const paymentId = String(req.body?.razorpay_payment_id || '');
    const signature = String(req.body?.razorpay_signature || '');
    if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId)) return res.status(400).json({ error: 'Invalid payment details.' });
    const expected = checkoutSignature(orderId, paymentId, process.env.RAZORPAY_KEY_SECRET);
    if (!safeEqualHex(signature, expected)) return res.status(400).json({ error: 'Payment signature verification failed.' });
    const orderResult = await pool.query('SELECT * FROM maze_payment_orders WHERE razorpay_order_id=$1 AND player_id=$2', [orderId, req.player.id]);
    const order = orderResult.rows[0];
    if (!order) return res.status(404).json({ error: 'Order not found for this account.' });
    if (order.status === 'paid') return res.json({ ok: true, alreadyProcessed: true, productId: order.product_id });
    const payment = await razorpayRequest('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId));
    if (payment.order_id !== orderId || payment.amount !== order.amount_minor || payment.currency !== order.currency || payment.status !== 'captured')
      return res.status(409).json({ error: 'Payment is not captured for the expected amount and order.' });
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const locked = await client.query('SELECT * FROM maze_payment_orders WHERE id=$1 FOR UPDATE', [order.id]);
      if (locked.rows[0].status !== 'paid') {
        const recorded = await client.query('INSERT INTO maze_payments(order_id,razorpay_payment_id,amount_minor,currency,status) VALUES($1,$2,$3,$4,$5) ON CONFLICT(razorpay_payment_id) DO NOTHING RETURNING id',
          [order.id, paymentId, payment.amount, payment.currency, payment.status]);
        if (!recorded.rowCount) throw new Error('Payment ID has already been processed.');
        const quantity = order.product_id === 'whisper_hints_10' ? 10 : 1;
        await client.query('INSERT INTO maze_player_entitlements(player_id,product_id,quantity) VALUES($1,$2,$3) ON CONFLICT(player_id,product_id) DO UPDATE SET quantity=maze_player_entitlements.quantity+EXCLUDED.quantity,updated_at=NOW()',
          [req.player.id, order.product_id, quantity]);
        await client.query("UPDATE maze_payment_orders SET status='paid',paid_at=NOW() WHERE id=$1", [order.id]);
      }
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
    await syncVentureOne({ eventId: paymentId, eventType: 'payment.captured', orderId, payment, productId: order.product_id });
    res.json({ ok: true, productId: order.product_id });
  }));

  app.get('/v1/player/entitlements', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query('SELECT product_id AS "productId",quantity FROM maze_player_entitlements WHERE player_id=$1 AND quantity>0 ORDER BY product_id', [req.player.id]);
    res.json({ entitlements: result.rows });
  }));

  app.post('/v1/player/entitlements/consume', requireAuth, asyncRoute(async (req, res) => {
    const productId = String(req.body?.productId || '');
    if (productId !== 'whisper_hints_10') return res.status(400).json({ error: 'This entitlement cannot be consumed.' });
    const result = await pool.query(
      'UPDATE maze_player_entitlements SET quantity=quantity-1,updated_at=NOW() WHERE player_id=$1 AND product_id=$2 AND quantity>0 RETURNING quantity',
      [req.player.id, productId]
    );
    if (!result.rowCount) return res.status(409).json({ error: 'No Whisper Hint credits are available.' });
    res.json({ ok: true, remaining: result.rows[0].quantity });
  }));

  app.post('/v1/payments/razorpay/webhook', asyncRoute(async (req, res) => {
    if (!configured() || !req.rawBody) return res.status(503).json({ error: 'Webhook is not configured.' });
    const signature = String(req.get('x-razorpay-signature') || '');
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret) return res.status(503).json({ error: 'Webhook secret is not configured.' });
    const expected = webhookSignature(req.rawBody, secret);
    if (!safeEqualHex(signature, expected)) return res.status(400).json({ error: 'Invalid webhook signature.' });
    const event = req.body;
    if (event?.event === 'payment.captured') {
      const payment = event.payload?.payment?.entity;
      if (payment?.id && payment?.order_id) {
        const found = await pool.query('SELECT id,player_id,product_id,amount_minor,currency,status FROM maze_payment_orders WHERE razorpay_order_id=$1', [payment.order_id]);
        const order = found.rows[0];
        if (order && order.status !== 'paid' && payment.amount === order.amount_minor && payment.currency === order.currency) {
          const client = await pool.connect();
          try {
            await client.query('BEGIN');
            const lock = await client.query('SELECT * FROM maze_payment_orders WHERE id=$1 FOR UPDATE', [order.id]);
            if (lock.rows[0].status !== 'paid') {
              const recorded = await client.query('INSERT INTO maze_payments(order_id,razorpay_payment_id,amount_minor,currency,status) VALUES($1,$2,$3,$4,$5) ON CONFLICT(razorpay_payment_id) DO NOTHING RETURNING id', [order.id,payment.id,payment.amount,payment.currency,'captured']);
              if (recorded.rowCount) {
                await client.query('INSERT INTO maze_player_entitlements(player_id,product_id,quantity) VALUES($1,$2,$3) ON CONFLICT(player_id,product_id) DO UPDATE SET quantity=maze_player_entitlements.quantity+EXCLUDED.quantity,updated_at=NOW()', [order.player_id,order.product_id,order.product_id==='whisper_hints_10'?10:1]);
                await client.query("UPDATE maze_payment_orders SET status='paid',paid_at=NOW() WHERE id=$1", [order.id]);
              }
            }
            await client.query('COMMIT');
            await syncVentureOne({ eventId: payment.id, eventType: 'payment.captured', orderId: payment.order_id, payment, productId: order.product_id });
          } catch (error) { await client.query('ROLLBACK'); throw error; } finally { client.release(); }
        }
      }
    }
    res.json({ received: true });
  }));
}
