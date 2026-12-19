/* SpeedTAS robot starter: a tiny Cloudflare Worker that starts the GitHub data robot (update-data.yml) on time.
   GitHub's own schedule runs late or not at all on busy days, so this Worker's cron triggers start it instead,
   with GitHub's schedule kept as a backup (the workflow's concurrency group stops two runs at once).

   Setup (Cloudflare dashboard, free plan):
   1. Workers & Pages → Create → Worker → name it "speedtas-robot" → Deploy, then Edit code: paste this file → Deploy.
   2. Settings → Variables and secrets → Add → type Secret, name GH_DISPATCH_TOKEN, value: a GitHub fine-grained token
      (github.com → Settings → Developer settings → Fine-grained tokens) with Repository access "Only select
      repositories: Kristiano55/SpeedTAS" and Permissions → Actions: Read and write. Nothing else.
   3. Settings → Trigger events → Add → Cron triggers (times are UTC; editions start 18:00 UK time = 18:00 UTC in
      winter, 17:00 UTC in summer, so 17:17–21:47 covers both):
        17,47 17-21 * * SAT,SUN     Saturday TMNF and Sunday TM2020 evenings
        17 12 * * SUN               Sunday midday: last try and the "results still missing?" check
   4. Test: open the Worker's URL; it answers with the last start result. */
const REPO = 'Kristiano55/SpeedTAS', WORKFLOW = 'update-data.yml';

async function startRobot(env) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}/dispatches`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'speedtas-robot-starter',
    },
    body: JSON.stringify({ ref: 'main' }),
  });
  return r.status === 204 ? 'started' : `GitHub said ${r.status}: ${(await r.text()).slice(0, 200)}`;
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(startRobot(env).then((msg) => console.log(event.cron, msg)));
  },
  // A visit only reports whether the token works (a dispatch would start a real run, so it doesn't).
  async fetch(request, env) {
    if (!env.GH_DISPATCH_TOKEN) return new Response('GH_DISPATCH_TOKEN is not set', { status: 500 });
    const r = await fetch(`https://api.github.com/repos/${REPO}/actions/workflows/${WORKFLOW}`, {
      headers: { Authorization: `Bearer ${env.GH_DISPATCH_TOKEN}`, 'User-Agent': 'speedtas-robot-starter', Accept: 'application/vnd.github+json' },
    });
    return new Response(r.ok ? 'Token works: the robot will start on the cron schedule.' : `Token problem: GitHub said ${r.status}`);
  },
};
