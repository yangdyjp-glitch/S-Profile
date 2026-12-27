// Run at startup and at the top of each hour so Tokyo midnight stays a full reconciliation.
const hourMs = 60 * 60 * 1000;
export function startChannelSync(db, reconcile, apply) {
  let fingerprint = "", day = "", pending, timer, stopped = false, failures = 0, verifying = false;
  async function run() {
    const today = new Intl.DateTimeFormat("sv-SE",{timeZone:"Asia/Tokyo"}).format(new Date());
    try {
      const result = await reconcile(db,apply,day === today ? fingerprint : "");
      if (result.summary && (day !== today || failures || verifying || result.summary.correctable || result.summary.catalogChanges)) {
        console.info("channel-sync",JSON.stringify({mode:apply?"apply":"audit",day:today,verifying,...result.summary}));
        verifying=apply && !!(result.summary.correctable || result.summary.catalogChanges);
      }
      failures = 0;
      fingerprint = result.fingerprint;
      day = today;
    } catch (error) {
      fingerprint = "";
      if (++failures===1 || apply || failures%30===0)
        console.error("channel-sync failed",error.code || error.name,failures);
    }
  }
  function tick() {
    if (stopped) return;
    // Keep the separate read-only rollout audit on its one-minute cadence.
    timer = setTimeout(tick, apply ? hourMs - Date.now() % hourMs : 60000);
    timer.unref();
    if (!pending) pending=run().finally(()=>{pending=undefined;});
  }
  console.info("channel-sync schedule", apply ? "hourly on the hour (Asia/Tokyo)" : "audit every minute");
  tick();
  return async () => { stopped = true; clearTimeout(timer); await pending; };
}
