import type { ComponentChildren, JSX } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { Icon } from './icons';
import { money, moneyCompact } from '../lib/money';

/* ---------------- toast ---------------- */
export const toastMsg = signal<{ text: string; action?: { label: string; run: () => void }; id: number } | null>(null);
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(text: string, action?: { label: string; run: () => void }) {
  toastMsg.value = { text, action, id: Date.now() };
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (toastMsg.value = null), action ? 5000 : 2600);
}
export function Toast() {
  const t = toastMsg.value;
  if (!t) return null;
  return (
    <div class="toast" role="status" key={t.id}>
      <span>{t.text}</span>
      {t.action && (
        <button
          onClick={() => {
            t.action!.run();
            toastMsg.value = null;
          }}
        >
          {t.action.label}
        </button>
      )}
    </div>
  );
}

/* ---------------- sheet ---------------- */
export function Sheet(props: { title: string; onClose: () => void; children: ComponentChildren; footer?: ComponentChildren; headerRight?: ComponentChildren }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, []);
  return (
    <>
      <div class="scrim" onClick={props.onClose} />
      <div class="sheet" role="dialog" aria-modal="true" aria-label={props.title} ref={ref}>
        <div class="sheet-grab" />
        <div class="sheet-h">
          <h3>{props.title}</h3>
          {props.headerRight}
          <button class="icon-btn ghost" aria-label="Close" onClick={props.onClose}>
            <Icon name="x" />
          </button>
        </div>
        <div class="sheet-b">{props.children}</div>
        {props.footer && <div class="sheet-f">{props.footer}</div>}
      </div>
    </>
  );
}

/* ---------------- bits ---------------- */
export function Amount({ cents, kind, sign = false, class: cls }: { cents: number; kind?: 'income' | 'expense' | 'transfer' | 'neutral'; sign?: boolean; class?: string }) {
  const prefix = sign ? (kind === 'income' ? '+' : kind === 'expense' ? '−' : '') : '';
  const color = kind === 'income' ? 'in' : '';
  return <span class={`amt ${color} ${cls ?? ''}`}>{prefix + money(Math.abs(cents)).replace('-', '−')}</span>;
}

export function Avatar({ icon, color, size = 'md' }: { icon: string; color: string; size?: 'md' | 'sm' }) {
  return (
    <div class={'avatar ' + (size === 'sm' ? 'sm' : '')} style={{ background: color + '22', color }}>
      <Icon name={icon} size={size === 'sm' ? 17 : 20} />
    </div>
  );
}

export function Switch({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label class="switch">
      <input type="checkbox" checked={checked} aria-label={label} onChange={(e) => onChange((e.target as HTMLInputElement).checked)} />
      <span />
    </label>
  );
}

export function ToggleRow({ title, sub, checked, onChange }: { title: string; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div class="toggle-row">
      <div>
        <div class="t1">{title}</div>
        {sub && <div class="t2">{sub}</div>}
      </div>
      <Switch checked={checked} onChange={onChange} label={title} />
    </div>
  );
}

export function Seg<T extends string>({ options, value, onChange, scroll }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void; scroll?: boolean }) {
  return (
    <div
      class={'seg' + (scroll ? ' scroll' : '')}
      role="tablist"
      ref={(el) => {
        // keep the chosen tab visible when the bar scrolls sideways
        if (scroll && el) requestAnimationFrame(() => (el.querySelector('.on') as HTMLElement | null)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
      }}
    >
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} class={o.value === value ? 'on' : ''} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ComponentChildren }) {
  return (
    <div class="field">
      <label>{label}</label>
      {children}
      {hint && <div class="hint">{hint}</div>}
    </div>
  );
}

export function MoneyInput({ value, onInput, autoFocus, big, placeholder = '0.00', id }: { value: string; onInput: (v: string) => void; autoFocus?: boolean; big?: boolean; placeholder?: string; id?: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) setTimeout(() => ref.current?.focus(), 250);
  }, []);
  const handle = (e: JSX.TargetedEvent<HTMLInputElement>) => onInput(e.currentTarget.value.replace(/[^0-9.]/g, ''));
  if (big)
    return (
      <div class="amount-input">
        <span class="cur">$</span>
        <input id={id} ref={ref} inputMode="decimal" placeholder="0" value={value} onInput={handle} aria-label="Amount" style={{ width: `${Math.max(1.2, (value || '0').length * 0.62 + 0.4)}em` }} />
      </div>
    );
  return <input id={id} ref={ref} class="input num" inputMode="decimal" placeholder={placeholder} value={value} onInput={handle} />;
}

export function Empty({ icon, text, children }: { icon: string; text: string; children?: ComponentChildren }) {
  return (
    <div class="empty">
      <Icon name={icon} size={30} />
      <div>{text}</div>
      {children && <div style={{ marginTop: 14 }}>{children}</div>}
    </div>
  );
}

export function Bar({ pct, color, thin }: { pct: number; color?: string; thin?: boolean }) {
  return (
    <div class={'bar' + (thin ? ' thin' : '')}>
      <i style={{ width: Math.max(0, Math.min(100, pct)) + '%', background: color }} />
    </div>
  );
}

/* ---------------- charts (dependency-free SVG) ---------------- */
export function Ring({ pct, size = 76, stroke = 7, color = '#fff', track = 'rgba(255,255,255,0.15)', children }: { pct: number; size?: number; stroke?: number; color?: string; track?: string; children?: ComponentChildren }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <div style={{ position: 'relative', width: size, height: size }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }}>
        <circle cx={size / 2} cy={size / 2} r={r} stroke={track} stroke-width={stroke} fill="none" />
        <circle cx={size / 2} cy={size / 2} r={r} stroke={color} stroke-width={stroke} fill="none" stroke-linecap="round" stroke-dasharray={c} stroke-dashoffset={c * (1 - Math.max(0, Math.min(1, pct / 100)))} style={{ transition: 'stroke-dashoffset .6s ease' }} />
      </svg>
      <div class="ring-label" style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center' }}>
        {children}
      </div>
    </div>
  );
}

export function Donut({ data, size = 168, thickness = 22, center }: { data: { value: number; color: string; label: string }[]; size?: number; thickness?: number; center?: ComponentChildren }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let acc = 0;
  const gap = data.length > 1 ? 2 : 0;
  return (
    <div style={{ position: 'relative', width: size, height: size, flexShrink: 0 }}>
      <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} role="img" aria-label="Spending by category">
        <circle cx={size / 2} cy={size / 2} r={r} stroke="var(--surface-3)" stroke-width={thickness} fill="none" />
        {total > 0 &&
          data.map((d) => {
            const len = (d.value / total) * c;
            const el = <circle key={d.label} cx={size / 2} cy={size / 2} r={r} stroke={d.color} stroke-width={thickness} fill="none" stroke-dasharray={`${Math.max(0, len - gap)} ${c}`} stroke-dashoffset={-acc} />;
            acc += len;
            return el;
          })}
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center' }}>{center}</div>
    </div>
  );
}

/** Grouped/paired bars: e.g. income vs spending per bucket. */
export function Bars({ series, labels, height = 160, colors }: { series: number[][]; labels: string[]; height?: number; colors: string[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const n = labels.length;
  const max = Math.max(1, ...series.flat());
  const W = 100;
  const bw = W / Math.max(1, n);
  const inner = bw * (n > 20 ? 0.8 : 0.66);
  const each = inner / series.length;
  const showLabel = (i: number) => n <= 14 || i % Math.ceil(n / 10) === 0;
  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" style={{ width: '100%', height }} onMouseLeave={() => setHover(null)} role="img" aria-label="Chart">
        {[0.25, 0.5, 0.75].map((g) => (
          <line key={g} x1="0" x2={W} y1={(height - 18) * (1 - g)} y2={(height - 18) * (1 - g)} stroke="var(--line)" stroke-width="0.3" vector-effect="non-scaling-stroke" />
        ))}
        {labels.map((_, i) =>
          series.map((s, j) => {
            const h = ((s[i] ?? 0) / max) * (height - 22);
            return (
              <rect
                key={i + '-' + j}
                x={i * bw + (bw - inner) / 2 + j * each}
                y={height - 18 - h}
                width={Math.max(0.4, each - (series.length > 1 ? 0.3 : 0))}
                height={Math.max(h, s[i] ? 1 : 0)}
                rx={Math.min(1.2, each / 3)}
                fill={colors[j]}
                opacity={hover === null || hover === i ? 1 : 0.45}
                onMouseEnter={() => setHover(i)}
                onClick={() => setHover(i)}
              />
            );
          }),
        )}
      </svg>
      <div style={{ display: 'flex', position: 'relative', marginTop: -16 }}>
        {labels.map((l, i) => (
          <div key={i} style={{ flex: 1, textAlign: 'center', fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 650 }}>
            {showLabel(i) ? l : ''}
          </div>
        ))}
      </div>
      {hover !== null && (
        <div style={{ position: 'absolute', top: 0, right: 0, background: 'var(--surface)', border: '1px solid var(--line)', borderRadius: 10, padding: '6px 10px', fontSize: 12, fontWeight: 700, boxShadow: 'var(--shadow-2)' }}>
          <div class="muted">{labels[hover]}</div>
          {series.map((s, j) => (
            <div key={j} style={{ color: colors[j] }} class="num">
              {money(s[hover] ?? 0)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Area/line chart for balance forecast. */
export function Line({ points, labels, height = 170, threshold, color = 'var(--accent)' }: { points: number[]; labels: string[]; height?: number; threshold?: number; color?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  if (!points.length) return null;
  const W = 300;
  const H = height;
  const pad = 14;
  const lo = Math.min(...points, threshold ?? Infinity, 0);
  const hi = Math.max(...points, 1);
  const y = (v: number) => pad + (1 - (v - lo) / (hi - lo || 1)) * (H - pad * 2 - 14);
  const x = (i: number) => (i / Math.max(1, points.length - 1)) * W;
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(2)},${y(p).toFixed(2)}`).join(' ');
  const area = `${d} L${W},${H - 14} L0,${H - 14} Z`;
  const onMove = (e: MouseEvent | TouchEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const cx = 'touches' in e ? e.touches[0].clientX : (e as MouseEvent).clientX;
    setHover(Math.max(0, Math.min(points.length - 1, Math.round(((cx - r.left) / r.width) * (points.length - 1)))));
  };
  const zeroY = y(0);
  return (
    <div style={{ position: 'relative' }}>
      <svg ref={ref} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: H, touchAction: 'pan-y' }} onMouseMove={onMove as any} onTouchMove={onMove as any} onMouseLeave={() => setHover(null)} role="img" aria-label="Balance forecast">
        <defs>
          <linearGradient id="lg" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stop-color={color} stop-opacity="0.28" />
            <stop offset="1" stop-color={color} stop-opacity="0" />
          </linearGradient>
        </defs>
        {lo < 0 && <line x1="0" x2={W} y1={zeroY} y2={zeroY} stroke="var(--out)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke" />}
        {threshold !== undefined && threshold > 0 && <line x1="0" x2={W} y1={y(threshold)} y2={y(threshold)} stroke="var(--warn)" stroke-width="1" stroke-dasharray="2 4" vector-effect="non-scaling-stroke" />}
        <path d={area} fill="url(#lg)" />
        <path d={d} fill="none" stroke={color} stroke-width="2.2" vector-effect="non-scaling-stroke" stroke-linejoin="round" />
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={H - 14} stroke="var(--ink-3)" stroke-width="1" vector-effect="non-scaling-stroke" />}
        {hover !== null && <circle cx={x(hover)} cy={y(points[hover])} r="3.5" fill={color} vector-effect="non-scaling-stroke" />}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: 'var(--ink-3)', fontWeight: 650, marginTop: -12 }}>
        <span>{labels[0]}</span>
        <span>{labels[Math.floor(labels.length / 2)]}</span>
        <span>{labels[labels.length - 1]}</span>
      </div>
      <div style={{ position: 'absolute', top: 0, left: 0, fontSize: 12, fontWeight: 750, background: 'var(--surface)', borderRadius: 8, padding: '2px 6px' }} class="num">
        {hover !== null ? `${labels[hover]} · ${money(points[hover])}` : `Now ${moneyCompact(points[0])}`}
      </div>
    </div>
  );
}
