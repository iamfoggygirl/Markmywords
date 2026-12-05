// Tiny Upstash Redis REST client. Vercel's Upstash integration sets these env vars.
const URL_ = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
const TOKEN = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
export const kvReady = Boolean(URL_ && TOKEN);
export async function kv(...cmd) {
  if (!kvReady) throw new Error('Storage is not configured');
  const r = await fetch(URL_, { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'content-type': 'application/json' }, body: JSON.stringify(cmd) });
  const j = await r.json();
  if (j.error) throw new Error(j.error);
  return j.result;
}
export const getJSON = async (k, d) => { const v = await kv('GET', k); return v ? JSON.parse(v) : d; };
export const setJSON = (k, v) => kv('SET', k, JSON.stringify(v));
export const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
});
