// Netlify scheduled function: calls the daily store chores route at 03:30 UTC (09:00 IST), the same time as the
// Vercel cron in vercel.json. URL is the site's main address, set by Netlify.
export default async () => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return new Response("CRON_SECRET is not set.", { status: 500 });
  const res = await fetch(`${process.env.URL}/api/cron/daily`, { headers: { authorization: `Bearer ${secret}` } });
  console.log("[daily-cron]", res.status, await res.text());
  return new Response(null, { status: res.ok ? 200 : 502 });
};

export const config = { schedule: "30 3 * * *" };
