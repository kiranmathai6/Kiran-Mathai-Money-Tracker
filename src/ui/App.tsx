import { useEffect } from 'preact/hooks';
import { DeletedSheet } from './sheets/DeletedSheet';
import { settings, DEMO, db, today } from '../store/store';
import { Icon } from './icons';
import { Toast, toast } from './components';
import { adoptedNotice } from '../store/sync';
import { locked } from '../store/lock';
import { LockScreen, SecuritySheet } from './Security';
import { route, sheet, openSheet, type Tab } from './state';
import { setBadge } from '../store/push';
import { Home } from './screens/Home';
import { Activity } from './screens/Activity';
import { Plan } from './screens/Plan';
import { Insights } from './screens/Insights';
import { More } from './screens/More';
import { Onboarding } from './Onboarding';
import { TxnSheet } from './sheets/TxnSheet';
import { ScheduleSheet } from './sheets/ScheduleSheet';
import { AccountSheet, BudgetSheet, CategorySheet, GoalAddSheet, GoalSheet, HelpSheet, LoanSheet, ReconcileSheet, SettingsSheet } from './sheets/Forms';
import { CloudSheet, ImportSheet } from './sheets/DataSheets';
import { SettleSheet, SplitBillSheet } from './sheets/SplitSheets';
import { ExtraRepaymentSheet, FixedLoanSheet, JointSetupSheet, PaySheet } from './sheets/MoneySheets';

const NAV: { tab: Tab; label: string; icon: string }[] = [
  { tab: 'home', label: 'Home', icon: 'home' },
  { tab: 'activity', label: 'Activity', icon: 'list' },
  { tab: 'plan', label: 'Plan', icon: 'calendar' },
  { tab: 'insights', label: 'Insights', icon: 'chart' },
  { tab: 'more', label: 'More', icon: 'more' },
];

function useTheme() {
  const pref = settings.value.theme;
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = pref === 'dark' || (pref === 'system' && mq.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#070b14' : '#f5f5f3');
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [pref]);
}

function Sheets() {
  const s = sheet.value;
  if (!s) return null;
  // key forces a fresh form whenever a different item is opened
  const k = JSON.stringify([s.type, (s as any).txn?.id, (s as any).schedule?.id, (s as any).account?.id, (s as any).goal?.id, (s as any).loan?.id, (s as any).budget?.id, (s as any).category?.id]);
  switch (s.type) {
    case 'txn':
      return <TxnSheet key={k} txn={s.txn} defaults={s.defaults} />;
    case 'schedule':
      return <ScheduleSheet key={k} schedule={s.schedule} preset={s.preset} />;
    case 'account':
      return <AccountSheet key={k} account={s.account} />;
    case 'reconcile':
      return <ReconcileSheet key={k} account={s.account} />;
    case 'category':
      return <CategorySheet key={k} category={s.category} kind={s.kind} />;
    case 'budget':
      return <BudgetSheet key={k} budget={s.budget} />;
    case 'goal':
      return <GoalSheet key={k} goal={s.goal} />;
    case 'goal-add':
      return <GoalAddSheet key={k} goal={s.goal} />;
    case 'loan':
      return s.loan?.mode === 'fixed' ? <FixedLoanSheet key={k} loan={s.loan} /> : <LoanSheet key={k} loan={s.loan} />;
    case 'loan-fixed':
      return <FixedLoanSheet key={k} loan={s.loan} flexible={s.flexible} />;
    case 'loan-extra':
      return <ExtraRepaymentSheet key={k} loan={s.loan} />;
    case 'pay':
      return <PaySheet key={k} entry={s.entry} />;
    case 'joint-setup':
      return <JointSetupSheet key={k} />;
    case 'deleted':
      return <DeletedSheet />;
    case 'import':
      return <ImportSheet />;
    case 'cloud':
      return <CloudSheet />;
    case 'settings':
      return <SettingsSheet />;
    case 'help':
      return <HelpSheet />;
    case 'security':
      return <SecuritySheet offer={s.offer} />;
    case 'split':
      return <SplitBillSheet preset={s.preset} whoPaid={s.whoPaid} friend={s.friend} />;
    case 'settle':
      return <SettleSheet friend={s.friend} />;
    default:
      return null;
  }
}

export function App() {
  useTheme();
  const st = settings.value;
  const tab = route.value.tab;
  useEffect(() => {
    document.body.classList.toggle('blur-amounts', st.hide_amounts);
  }, [st.hide_amounts]);
  // app icon badge: pay to enter + automatic entries to confirm
  const waiting = db.value.transactions.filter((x) => !x.deleted && x.status === 'pending' && x.date <= today.value).length;
  const adopted = adoptedNotice.value;
  useEffect(() => {
    if (adopted) {
      toast(adopted);
      adoptedNotice.value = '';
    }
  }, [adopted]);
  useEffect(() => setBadge(waiting), [waiting]);
  useEffect(() => {
    // home-screen shortcut "Add transaction"
    if (route.value.params.get('add') === '1' && st.onboarded) openSheet({ type: 'txn' });
    // from the payday reminder notification
    if (route.value.params.get('pay') === '1' && st.onboarded) openSheet({ type: 'pay' });
  }, [route.value]);

  // the device lock (if turned on) comes first — nothing else shows until it's unlocked
  if (locked.value) {
    return (
      <>
        <LockScreen />
        <Toast />
      </>
    );
  }

  if (!st.onboarded) {
    return (
      <>
        <Onboarding />
        <Sheets />
        <Toast />
      </>
    );
  }

  const Screen = { home: Home, activity: Activity, plan: Plan, insights: Insights, more: More }[tab];
  return (
    <div class="app">
      <nav class="sidenav" aria-label="Main">
        <div class="brand">
          <div class="logo">M</div> Mathai Money
        </div>
        {NAV.map((n) => (
          <a key={n.tab} href={'#/' + n.tab} class={tab === n.tab ? 'on' : ''} aria-current={tab === n.tab ? 'page' : undefined}>
            <Icon name={n.icon} /> {n.label}
          </a>
        ))}
        <button class="btn primary" onClick={() => openSheet({ type: 'txn' })}>
          <Icon name="plus" /> Add transaction
        </button>
        <div class="foot">AUD · Adelaide time</div>
      </nav>
      <main class="main">
        {DEMO && (
          <div class="demo-pill" role="note">
            Preview with made-up sample data · nothing here is real
          </div>
        )}
        <Screen key={tab + route.value.params.toString()} />
      </main>
      <nav class="tabbar" aria-label="Main">
        {NAV.slice(0, 2).map((n) => (
          <a key={n.tab} href={'#/' + n.tab} class={tab === n.tab ? 'on' : ''} aria-current={tab === n.tab ? 'page' : undefined}>
            <Icon name={n.icon} size={22} />
            {n.label}
          </a>
        ))}
        <button class="fab" aria-label="Add transaction" onClick={() => openSheet({ type: 'txn' })}>
          <Icon name="plus" size={26} />
        </button>
        {NAV.slice(2, 4).map((n) => (
          <a key={n.tab} href={'#/' + n.tab} class={tab === n.tab ? 'on' : ''} aria-current={tab === n.tab ? 'page' : undefined}>
            <Icon name={n.icon} size={22} />
            {n.label}
          </a>
        ))}
      </nav>
      <a href="#/more" class="sr">
        More
      </a>
      <Sheets />
      <Toast />
    </div>
  );
}
