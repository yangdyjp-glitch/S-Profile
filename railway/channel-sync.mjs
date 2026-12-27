// PostgreSQL is shared with CRM. Re-read the small linked-channel projection every
// ten seconds and force a full reconciliation on each new Tokyo business day.
export function startChannelSync(db, reconcile, apply) {
  let fingerprint = "", day = "", pending, stopped = false, failures = 0, verifying = false;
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
      if (++failures===1 || failures%30===0)
        console.error("channel-sync failed",error.code || error.name,failures);
    }
  }
  function tick() {
    if (!stopped && !pending) pending=run().finally(()=>{pending=undefined;});
  }
  const timer = setInterval(tick,apply?10000:60000);
  timer.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await pending; };
}
