import { render } from 'preact';
import './styles.css';
import { App } from './ui/App';
import { loadLocal, seed, runAutomation, today, replaceAll, purgeLocalOldRecords, DEMO } from './store/store';
import { purgeOldRecords } from './lib/purge';
import { buildDemo } from './lib/demo';
import { startAutoSync, syncNow, getConf } from './store/sync';
import { startLockWatch } from './store/lock';
import { todayAdelaide } from './lib/dates';

// The previous app's copy of the old records (fresh start chosen): remove it from this device for good.
for (const k of ['mathai_v2', 'mathai_supabase_conn', 'mathai_cat_names_v2_migrated', 'mathai_cat_names_v3_migrated', 'mathai_salary_only_migrated', 'mm_legacy_imported']) localStorage.removeItem(k);

if (DEMO) replaceAll(buildDemo(todayAdelaide()));
else if (!loadLocal()) seed();
else purgeLocalOldRecords(); // the old records were erased for good (owner's choice): remove any hidden copies here too
// …including from the private copy kept when this device switched to the cloud copy
try {
  const raw = localStorage.getItem('mm_device_copy_before_signin');
  if (raw) {
    const c = JSON.parse(raw);
    if (c?.data) localStorage.setItem('mm_device_copy_before_signin', JSON.stringify({ ...c, data: purgeOldRecords(c.data).db }));
  }
} catch {
  /* unreadable copy: leave it */
}
// Create anything that has come due since the app was last open (catch-up).
runAutomation();

// Midnight in Adelaide: roll the day over and run automation again.
setInterval(() => {
  if (todayAdelaide() !== today.value) runAutomation();
}, 60_000);

if (!DEMO) {
  startLockWatch();
  startAutoSync();
  if (getConf()) void syncNow();
}

render(<App />, document.getElementById('app')!);

// Installable app + offline support (production builds only).
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => {
      /* offline support unavailable — the app still works */
    });
  });
}
