import { render } from 'preact';
import './styles.css';
import { App } from './ui/App';
import { loadLocal, seed, runAutomation, today, replaceAll, DEMO } from './store/store';
import { buildDemo } from './lib/demo';
import { startAutoSync, syncNow, getConf } from './store/sync';
import { todayAdelaide } from './lib/dates';

if (DEMO) replaceAll(buildDemo(todayAdelaide()));
else if (!loadLocal()) seed();
// Create anything that has come due since the app was last open (catch-up).
runAutomation();

// Midnight in Adelaide: roll the day over and run automation again.
setInterval(() => {
  if (todayAdelaide() !== today.value) runAutomation();
}, 60_000);

if (!DEMO) {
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
