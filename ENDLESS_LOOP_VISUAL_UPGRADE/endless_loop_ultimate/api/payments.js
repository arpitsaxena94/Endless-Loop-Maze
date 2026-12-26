import crypto from 'node:crypto';

const safeEqual = (a, b) => {
  const left = Buffer.from(String(a || ''), 'hex');
  const right = Buffer.from(String(b || ''), 'hex');
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
};
const hmac = (secret, value) => crypto.createHmac('sha256', secret).update(value).digest('hex');


async function syncVentureOne({ order, payment, paymentId, source }) {
  const base = process.env.VENTURE_ONE_API_URL;
  const key = process.env.VENTURE_ONE_API_KEY;
  if (!base || !key || !payment) return;
  try {
    const response = await fetch(base.replace(/\\/+$/, '') + '/api/integrations/revenue/events', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Venture-Ingest-Key': key },
      body: JSON.stringify({
        source_app: 'Endless Loop Maze V2', provider: 'RAZORPAY',
        provider_event_id: paymentId, event_type: 'payment.captured',
        order_id: order.razorpay_order_id, payment_id: paymentId,
        product_id: order.product_id, amount_minor: payment.amount,
        currency: payment.currency, status: 'captured',
        occurred_at: payment.created_at ? new Date(payment.created_at * 1000).toISOString() : new Date().toISOString(),
        source
      }),
      signal: AbortSignal.timeout(5000)
    });
    if (!response.ok) throw new Error('Venture One ingestion HTTP ' + response.status);
  } catch (error) { console.error('Venture One revenue sync failed:', error.message); }
}

function razorpayConfigured() {
  return process.env.RAZORPAY_MODE === 'test' &&
    Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);
}
async function grantPurchase(pool, orderId, paymentId, source, paymentDetails = null) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT id,player_id,product_id,status,amount_minor,currency FROM maze_payment_orders WHERE razorpay_order_id=$1 FOR UPDATE',
      [orderId]);
    const order = found.rows[0];
    if (!order) { await client.query('ROLLBACK'); return false; }
    if (order.status === 'paid') { await client.query('COMMIT'); return true; }
    if (paymentDetails && (Number(paymentDetails.amount) !== Number(order.amount_minor) ||
        String(paymentDetails.currency) !== String(order.currency) ||
        paymentDetails.order_id !== orderId || !['captured'].includes(paymentDetails.status))) {
      await client.query('ROLLBACK'); return false;
    }
    const receiptExists = await client.query('SELECT razorpay_payment_id FROM maze_payment_receipts WHERE razorpay_payment_id=$1', [paymentId]);
    if (receiptExists.rowCount) { await client.query('ROLLBACK'); return false; }
    await client.query(
      "INSERT INTO maze_payment_receipts(razorpay_payment_id,razorpay_order_id,source) VALUES($1,$2,$3)",
      [paymentId, orderId, source]);
    await client.query(
      "UPDATE maze_payment_orders SET status='paid',razorpay_payment_id=$2,paid_at=NOW() WHERE id=$1",
      [order.id, paymentId]);
    const product = order.product_id;
    await client.query(
      `INSERT INTO maze_player_entitlements(player_id,product_id,quantity,updated_at)
       VALUES($1,$2,CASE WHEN $2='whisper_hints_10' THEN 10 ELSE 1 END,NOW())
       ON CONFLICT(player_id,product_id) DO UPDATE SET
       quantity=maze_player_entitlements.quantity+EXCLUDED.quantity,updated_at=NOW()`,
      [order.player_id, product]);
    await client.query('COMMIT');
    if (paymentDetails) await syncVentureOne({ order, payment: paymentDetails, paymentId, source });
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally { client.release(); }
}

export function registerPaymentRoutes(app, pool, requireAuth, asyncRoute) {
  app.post('/v1/payments/order', requireAuth, asyncRoute(async (req, res) => {
    if (!razorpayConfigured()) return res.status(503).json({ error: 'Razorpay test credentials are not configured.' });
    const productId = String(req.body?.productId || '');
    const productResult = await pool.query(
      'SELECT id,title,price_minor,currency FROM maze_products WHERE id=$1 AND active=TRUE',
      [productId]);
    const product = productResult.rows[0];
    if (!product) return res.status(404).json({ error: 'This product is not available for purchase.' });
    const receipt = `elm_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`;
    const response = await fetch('https://api.razorpay.com/v1/orders', {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET).toString('base64'),
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ amount: product.price_minor, currency: product.currency, receipt,
        notes: { player_id: req.player.id, product_id: product.id, app: 'endless-loop-maze-v2' } })
    });
    const order = await response.json().catch(() => ({}));
    if (!response.ok || !order.id) {
      console.error('Razorpay order creation failed:', response.status);
      return res.status(502).json({ error: 'Payment provider could not create an order.' });
    }
    await pool.query(
      "INSERT INTO maze_payment_orders(player_id,product_id,razorpay_order_id,amount_minor,currency,status) VALUES($1,$2,$3,$4,$5,'created')",
      [req.player.id, product.id, order.id, product.price_minor, product.currency]);
    res.status(201).json({ orderId: order.id, amount: order.amount, currency: order.currency,
      keyId: process.env.RAZORPAY_KEY_ID, productName: product.title, mode: 'test' });
  }));

  app.post('/v1/payments/verify', requireAuth, asyncRoute(async (req, res) => {
    if (!razorpayConfigured()) return res.status(503).json({ error: 'Payment verification is not configured.' });
    const orderId = String(req.body?.razorpay_order_id || '');
    const paymentId = String(req.body?.razorpay_payment_id || '');
    const signature = String(req.body?.razorpay_signature || '');
    if (!orderId || !paymentId || !safeEqual(hmac(process.env.RAZORPAY_KEY_SECRET, orderId + '|' + paymentId), signature))
      return res.status(400).json({ error: 'Payment signature is invalid.' });
    const owned = await pool.query(
      'SELECT id,amount_minor,currency FROM maze_payment_orders WHERE razorpay_order_id=$1 AND player_id=$2',
      [orderId, req.player.id]);
    if (!owned.rowCount) return res.status(404).json({ error: 'Payment order not found for this account.' });
    const paymentResponse = await fetch('https://api.razorpay.com/v1/payments/' + encodeURIComponent(paymentId), {
      headers: { 'Authorization': 'Basic ' + Buffer.from(process.env.RAZORPAY_KEY_ID + ':' + process.env.RAZORPAY_KEY_SECRET).toString('base64') }
    });
    const payment = await paymentResponse.json().catch(() => ({}));
    if (!paymentResponse.ok || payment.order_id !== orderId ||
        Number(payment.amount) !== Number(owned.rows[0].amount_minor) ||
        String(payment.currency) !== String(owned.rows[0].currency) ||
        !['captured'].includes(payment.status)) {
      return res.status(400).json({ error: 'Payment details could not be verified.' });
    }
    const ok = await grantPurchase(pool, orderId, paymentId, 'checkout', payment);
    if (!ok) return res.status(404).json({ error: 'Payment order not found.' });
    res.json({ ok: true, status: 'paid' });
  }));

  app.post('/v1/payments/webhook', asyncRoute(async (req, res) => {
    const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (!secret || !req.rawBody) return res.status(503).json({ error: 'Webhook is not configured.' });
    const signature = req.get('x-razorpay-signature') || '';
    if (!safeEqual(hmac(secret, req.rawBody), signature))
      return res.status(400).json({ error: 'Invalid webhook signature.' });
    const eventId = req.get('x-razorpay-event-id') || '';
    const event = req.body || {};
    if (eventId) {
      const prior = await pool.query('SELECT event_id FROM maze_payment_webhook_events WHERE event_id=$1', [eventId]);
      if (prior.rowCount) return res.json({ ok: true, duplicate: true });
    }
    if (event.event === 'payment.captured') {
      const entity = event.payload?.payment?.entity;
      if (entity?.order_id && entity?.id) {
        const fulfilled = await grantPurchase(pool, entity.order_id, entity.id, 'webhook', entity);
        if (!fulfilled) return res.status(404).json({ error: 'Payment order not found; retry webhook later.' });
      }
    }
    if (eventId) await pool.query(
      'INSERT INTO maze_payment_webhook_events(event_id,event_type) VALUES($1,$2) ON CONFLICT(event_id) DO NOTHING',
      [eventId, String(event.event || 'unknown')]);
    res.json({ ok: true });
  }));

  app.get('/v1/player/entitlements', requireAuth, asyncRoute(async (req, res) => {
    const result = await pool.query(
      'SELECT product_id,quantity,updated_at FROM maze_player_entitlements WHERE player_id=$1 ORDER BY product_id',
      [req.player.id]);
    res.json({ entitlements: result.rows });
  }));

  app.get('/v1/admin/payments', requireAuth, asyncRoute(async (req, res) => {
    if (req.player?.role !== 'admin') return res.status(403).json({ error: 'Admin access required.' });
    const result = await pool.query(
      'SELECT o.id,o.product_id,o.amount_minor,o.currency,o.status,o.created_at,o.paid_at,p.display_name FROM maze_payment_orders o JOIN maze_players p ON p.id=o.player_id ORDER BY o.created_at DESC LIMIT 100');
    res.json({ payments: result.rows });
  }));
}
